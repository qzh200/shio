//! 本地 whisper.cpp 语音识别（whisper-rs）。
use crate::audio::pcm;
use crate::domain::error::AppResult;
use crate::domain::language;
use crate::providers::{provider_error, AsrInput, AsrOutput, AsrProvider};
use async_trait::async_trait;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperVadContext, WhisperVadContextParams, WhisperVadParams,
};
const PROVIDER_NAME: &str = "whisper_local";
const MAX_AUDIO_CTX: usize = 1500;
const VAD_MODEL_FILE: &str = "ggml-silero-v5.1.2.bin";
const VAD_MODEL_BYTES: &[u8] = include_bytes!("../../assets/ggml-silero-v5.1.2.bin");
enum VadState { Uninit, Ready(WhisperVadContext), Disabled }
/// 用 Silero VAD 剔除纯音乐/噪声并裁剪语音边界；返回 None 表示整段无语音。
fn vad_speech(vad: &mut WhisperVadContext, samples: &[f32]) -> Option<Vec<f32>> {
    let mut params = WhisperVadParams::default();
    params.set_threshold(0.5);
    params.set_min_speech_duration(200);
    params.set_min_silence_duration(200);
    params.set_speech_pad(150);
    params.set_samples_overlap(0.0);
    params.set_max_speech_duration(30.0);
    let Ok(segments) = vad.segments_from_samples(params, samples) else { return Some(samples.to_vec()); };
    // VAD 时间戳单位为厘秒（1/100 秒），16 kHz 下每厘秒 160 个采样。
    let ranges: Vec<(usize, usize)> = segments
        .filter_map(|seg| {
            let (start, end) = (((seg.start * 160.0) as usize).min(samples.len()), ((seg.end * 160.0) as usize).min(samples.len()));
            (end > start).then_some((start, end))
        })
        .collect();
    if ranges.is_empty() { return None; }
    let speech: usize = ranges.iter().map(|(start, end)| end - start).sum();
    if speech * 10 >= samples.len() * 9 { return Some(samples.to_vec()); }
    let mut out = Vec::with_capacity(speech);
    for (start, end) in ranges { out.extend_from_slice(&samples[start..end]); }
    Some(out)
}
fn init_vad(model_dir: &Path) -> Option<WhisperVadContext> {
    let path = model_dir.join(VAD_MODEL_FILE);
    let needs_write = std::fs::metadata(&path).map(|meta| meta.len() != VAD_MODEL_BYTES.len() as u64).unwrap_or(true);
    if needs_write {
        if let Err(err) = std::fs::create_dir_all(model_dir).and_then(|_| std::fs::write(&path, VAD_MODEL_BYTES)) {
            log::warn!("写入 VAD 模型失败，跳过语音活动检测：{err}");
            return None;
        }
    }
    match WhisperVadContext::new(path.to_string_lossy().as_ref(), WhisperVadContextParams::default()) {
        Ok(ctx) => Some(ctx),
        Err(err) => { log::warn!("加载 VAD 模型失败，跳过语音活动检测：{err}"); None }
    }
}
/// 16 kHz 输入下每 320 个采样对应 1 个编码器位置（50 位置/秒），预留 320ms 余量并按模型上限截断。
/// 下限 512（约 10 秒）：窗口过短时 Whisper 缺少上下文，容易重复输出或退回繁体；medium/large 始终使用完整窗口。
fn audio_ctx_for(sample_count: usize, full_context: bool) -> i32 {
    if full_context { MAX_AUDIO_CTX as i32 } else { (sample_count.div_ceil(320) + 128).clamp(512, MAX_AUDIO_CTX) as i32 }
}
/// 配置了线程数时限制在 1–32；否则使用约一半逻辑核心，限制在 4–16 线程，避免占满整机并取得较好的吞吐。
fn thread_count(configured: u32) -> i32 {
    if configured > 0 { configured.clamp(1, 32) as i32 } else { std::thread::available_parallelism().map(|n| (n.get() / 2).clamp(4, 16)).unwrap_or(4) as i32 }
}
fn ensure_vad<'a>(vad: &'a Mutex<VadState>, model_dir: Option<&Path>) -> AppResult<MutexGuard<'a, VadState>> {
    let mut guard = vad.lock().map_err(|_| provider_error(PROVIDER_NAME, "VAD 模型缓存锁已失效"))?;
    if matches!(&*guard, VadState::Uninit) {
        *guard = match model_dir.and_then(init_vad) { Some(ctx) => VadState::Ready(ctx), None => VadState::Disabled };
    }
    Ok(guard)
}
/// medium/large（含 large-v3-turbo）需要完整 30s 编码器上下文，缩减窗口会导致重复与退繁体。
fn is_full_context(ctx: &WhisperContext) -> bool {
    ctx.model_type_readable_str_lossy().is_ok_and(|name| name.starts_with("medium") || name.starts_with("large"))
}
pub struct WhisperLocalAsr { model_path: PathBuf, use_gpu: bool, num_threads: u32, context: Mutex<Option<Arc<WhisperContext>>>, vad: Arc<Mutex<VadState>> }
impl WhisperLocalAsr {
    pub fn new(model_path: PathBuf, use_gpu: bool, num_threads: u32) -> Self {
        Self { model_path, use_gpu, num_threads, context: Mutex::new(None), vad: Arc::new(Mutex::new(VadState::Uninit)) }
    }
    fn context(&self) -> AppResult<Arc<WhisperContext>> {
        let mut guard = self.context.lock().map_err(|_| provider_error(PROVIDER_NAME, "Whisper 模型缓存锁已失效"))?;
        if let Some(ctx) = guard.as_ref() { return Ok(Arc::clone(ctx)); }
        if !self.model_path.is_file() {
            return Err(provider_error(PROVIDER_NAME, format!("未找到 Whisper 模型：{}，请先在设置中下载或选择模型", self.model_path.display())));
        }
        let mut params = WhisperContextParameters::default();
        params.use_gpu(self.use_gpu);
        let ctx = Arc::new(WhisperContext::new_with_params(&self.model_path, params).map_err(|e| {
            provider_error(PROVIDER_NAME, format!("加载 Whisper 模型失败（{}）：{e}", self.model_path.display()))
        })?);
        *guard = Some(Arc::clone(&ctx));
        Ok(ctx)
    }
}
#[async_trait]
impl AsrProvider for WhisperLocalAsr {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    fn prepare(&self) -> AppResult<()> {
        let ctx = self.context()?;
        drop(ensure_vad(&self.vad, self.model_path.parent())?);
        if self.use_gpu {
            // 预热 Vulkan 计算管线：首次图构建可能耗时数秒，放在会话启动而不是首段识别。
            let mut state = ctx.create_state().map_err(|e| provider_error(PROVIDER_NAME, format!("创建 Whisper 识别状态失败：{e}")))?;
            let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
            params.set_n_threads(thread_count(self.num_threads)); params.set_language(Some("en"));
            params.set_translate(false); params.set_no_context(true);
            params.set_suppress_blank(true); params.set_suppress_nst(true);
            params.set_audio_ctx(audio_ctx_for(pcm::TARGET_SAMPLE_RATE as usize, is_full_context(&ctx)));
            params.set_print_special(false); params.set_print_progress(false);
            params.set_print_realtime(false); params.set_print_timestamps(false);
            state.full(params, &vec![0.0f32; pcm::TARGET_SAMPLE_RATE as usize]).map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 预热失败：{e}")))?;
        }
        Ok(())
    }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let ctx = self.context()?;
        let full_context = is_full_context(&ctx);
        let AsrInput { wav, language, prompt } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let mut samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
        let (n_threads, vad, model_dir) = (thread_count(self.num_threads), Arc::clone(&self.vad), self.model_path.parent().map(Path::to_path_buf));
        let (text, detected_language) = tokio::task::spawn_blocking(move || -> AppResult<(String, Option<String>)> {
            let mut guard = ensure_vad(&vad, model_dir.as_deref())?;
            if let VadState::Ready(vad_ctx) = &mut *guard {
                match vad_speech(vad_ctx, &samples) { Some(kept) => samples = kept, None => return Ok((String::new(), None)) }
            }
            drop(guard);
            let mut state = ctx.create_state().map_err(|e| provider_error(PROVIDER_NAME, format!("创建 Whisper 识别状态失败：{e}")))?;
            let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
            params.set_n_threads(n_threads); params.set_language(language.as_deref());
            params.set_translate(false); params.set_no_context(true);
            params.set_suppress_blank(true); params.set_suppress_nst(true);
            params.set_audio_ctx(audio_ctx_for(samples.len(), full_context));
            if let Some(prompt) = prompt.as_deref().map(str::trim).filter(|p| !p.is_empty()) { params.set_initial_prompt(prompt); }
            params.set_print_special(false); params.set_print_progress(false);
            params.set_print_realtime(false); params.set_print_timestamps(false);
            state.full(params, &samples).map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 识别失败：{e}")))?;
            let mut text = String::new();
            for segment in state.as_iter() {
                text.push_str(&segment.to_str_lossy().map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 结果解码失败：{e}")))?);
            }
            let detected = whisper_rs::get_lang_str(state.full_lang_id_from_state()).and_then(language::from_iso639_1).map(str::to_string).or_else(|| language.clone());
            Ok((text.trim().to_string(), detected))
        })
        .await
        .map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 识别任务异常终止：{e}")))??;
        Ok(AsrOutput { text, detected_language })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn audio_ctx_and_thread_count_bounds() {
        assert_eq!((audio_ctx_for(0, false), audio_ctx_for(1, false), audio_ctx_for(16_000 * 5, false), audio_ctx_for(16_000 * 10, false), audio_ctx_for(16_000 * 60, false)), (512, 512, 512, 628, 1500));
        assert_eq!((audio_ctx_for(0, true), audio_ctx_for(16_000 * 10, true), audio_ctx_for(16_000 * 60, true)), (1500, 1500, 1500));
        let auto = thread_count(0);
        assert!((4..=16).contains(&auto));
        assert_eq!((thread_count(1), thread_count(6), thread_count(64)), (1, 6, 32));
    }
    #[test]
    fn vad_initialization_and_speech_detection() {
        let dir = tempfile::tempdir().unwrap();
        // 首次写入内置 VAD 模型并成功加载
        let mut vad = init_vad(dir.path()).expect("内置 Silero VAD 模型应能加载");
        let written = dir.path().join(VAD_MODEL_FILE);
        assert_eq!(std::fs::metadata(&written).unwrap().len(), VAD_MODEL_BYTES.len() as u64);
        // 再次初始化复用已有文件
        assert!(init_vad(dir.path()).is_some());
        // 纯静音被 VAD 过滤
        let silence = vec![0.0f32; 16_000];
        assert!(vad_speech(&mut vad, &silence).is_none());
        // 真实语音被保留；纯音调可能被 VAD 过滤
        let (speech, _) = pcm::decode_wav_mono(crate::providers::TEST_SPEECH_WAV).unwrap();
        let kept = vad_speech(&mut vad, &speech).expect("应保留语音");
        assert!(!kept.is_empty() && kept.len() <= speech.len());
        let tone: Vec<f32> = (0..16_000).map(|i| ((i as f32) * 0.2).sin() * 0.4).collect();
        if let Some(kept_tone) = vad_speech(&mut vad, &tone) { assert!(!kept_tone.is_empty()); }
        // 极短输入
        let short = vec![0.1f32; 100];
        let _ = vad_speech(&mut vad, &short);
        // 写入失败（目录被文件占用）返回 None
        let block_dir = tempfile::tempdir().unwrap();
        let blocker = block_dir.path().join("blocker");
        std::fs::write(&blocker, b"x").unwrap();
        assert!(init_vad(&blocker).is_none());
        // 模型文件大小一致但内容无效 -> 加载失败返回 None
        let bad_dir = tempfile::tempdir().unwrap();
        std::fs::write(bad_dir.path().join(VAD_MODEL_FILE), vec![0u8; VAD_MODEL_BYTES.len()]).unwrap();
        assert!(init_vad(bad_dir.path()).is_none());
    }
    #[tokio::test]
    async fn whisper_provider_context_errors() {
        let provider = WhisperLocalAsr::new(std::path::PathBuf::from("definitely-missing-model.bin"), false, 0);
        assert_eq!(provider.name(), PROVIDER_NAME);
        let err = provider.context().unwrap_err();
        assert!(err.to_string().contains("未找到 Whisper 模型"));
        assert!(provider.prepare().unwrap_err().to_string().contains("未找到 Whisper 模型"));
        let input = AsrInput { wav: pcm::encode_wav_16k_mono(&[0.0f32; 1600]), language: None, prompt: None };
        assert!(provider.transcribe(input).await.is_err());
        // 模型文件存在但内容无效 -> 加载失败错误
        let dir = tempfile::tempdir().unwrap();
        let bad = dir.path().join("ggml-bad.bin");
        std::fs::write(&bad, b"not a model").unwrap();
        let provider = WhisperLocalAsr::new(bad, true, 4);
        let err = provider.context().unwrap_err();
        assert!(err.to_string().contains("加载 Whisper 模型失败"));
    }
}
