//! 本地 whisper.cpp 语音识别（whisper-rs）。
use crate::audio::pcm;
use crate::domain::error::AppResult;
use crate::domain::language;
use crate::providers::{provider_error, AsrInput, AsrOutput, AsrProvider};
use async_trait::async_trait;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use whisper_rs::{
    FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters, WhisperVadContext,
    WhisperVadContextParams, WhisperVadParams,
};
const PROVIDER_NAME: &str = "whisper_local";
const MAX_AUDIO_CTX: usize = 1500;
const VAD_MODEL_FILE: &str = "ggml-silero-v5.1.2.bin";
const VAD_MODEL_BYTES: &[u8] = include_bytes!("../../assets/ggml-silero-v5.1.2.bin");
enum VadState {
    Uninit,
    Ready(WhisperVadContext),
    Disabled,
}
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
            let start = ((seg.start * 160.0) as usize).min(samples.len());
            let end = ((seg.end * 160.0) as usize).min(samples.len());
            (end > start).then_some((start, end))
        })
        .collect();
    if ranges.is_empty() {
        return None;
    }
    let speech: usize = ranges.iter().map(|(start, end)| end - start).sum();
    if speech * 10 >= samples.len() * 9 {
        return Some(samples.to_vec());
    }
    let mut out = Vec::with_capacity(speech);
    for (start, end) in ranges {
        out.extend_from_slice(&samples[start..end]);
    }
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
        Err(err) => {
            log::warn!("加载 VAD 模型失败，跳过语音活动检测：{err}");
            None
        }
    }
}
/// 16 kHz 输入下每 320 个采样对应 1 个编码器位置（50 位置/秒），预留 320ms 余量并按模型上限截断。
/// whisper.cpp 默认固定编码 30 秒窗口，短语音段也付出整段编码成本；按实际时长收缩可提速 5–6 倍。
/// 下限 256（约 5.1 秒）：窗口过短时 Whisper 缺少上下文，容易重复输出或退回繁体。
fn audio_ctx_for(sample_count: usize) -> i32 {
    (sample_count.div_ceil(320) + 16).clamp(256, MAX_AUDIO_CTX) as i32
}
/// 使用约一半逻辑核心，限制在 4–8 线程，避免占满整机并取得较好的吞吐。
fn thread_count() -> i32 {
    std::thread::available_parallelism().map(|n| (n.get() / 2).clamp(4, 8)).unwrap_or(4) as i32
}
pub struct WhisperLocalAsr {
    model_path: PathBuf,
    use_gpu: bool,
    context: Mutex<Option<Arc<WhisperContext>>>,
    vad: Arc<Mutex<VadState>>,
}
impl WhisperLocalAsr {
    pub fn new(model_path: PathBuf, use_gpu: bool) -> Self {
        Self { model_path, use_gpu, context: Mutex::new(None), vad: Arc::new(Mutex::new(VadState::Uninit)) }
    }
    fn context(&self) -> AppResult<Arc<WhisperContext>> {
        let guard = self.context.lock();
        let mut guard = guard.map_err(|_| provider_error(PROVIDER_NAME, "Whisper 模型缓存锁已失效"))?;
        if let Some(ctx) = guard.as_ref() {
            return Ok(Arc::clone(ctx));
        }
        if !self.model_path.is_file() {
            let path = self.model_path.display();
            let msg = format!("未找到 Whisper 模型：{path}，请先在设置中下载或选择模型");
            return Err(provider_error(PROVIDER_NAME, msg));
        }
        let path = &self.model_path;
        let mut params = WhisperContextParameters::default();
        params.use_gpu(self.use_gpu);
        let ctx = WhisperContext::new_with_params(path, params).map_err(|e| {
            let msg = format!("加载 Whisper 模型失败（{}）：{e}", path.display());
            provider_error(PROVIDER_NAME, msg)
        })?;
        let ctx = Arc::new(ctx);
        *guard = Some(Arc::clone(&ctx));
        Ok(ctx)
    }
}
#[async_trait]
impl AsrProvider for WhisperLocalAsr {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let ctx = self.context()?;
        let AsrInput { wav, language, prompt } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let mut samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
        let n_threads = thread_count();
        let vad = Arc::clone(&self.vad);
        let model_dir = self.model_path.parent().map(Path::to_path_buf);
        let (text, detected_language) = tokio::task::spawn_blocking(move || -> AppResult<(String, Option<String>)> {
            let mut guard = vad.lock().map_err(|_| provider_error(PROVIDER_NAME, "VAD 模型缓存锁已失效"))?;
            if matches!(&*guard, VadState::Uninit) {
                *guard = match model_dir.as_deref().and_then(init_vad) {
                    Some(ctx) => VadState::Ready(ctx),
                    None => VadState::Disabled,
                };
            }
            if let VadState::Ready(vad_ctx) = &mut *guard {
                match vad_speech(vad_ctx, &samples) {
                    Some(kept) => samples = kept,
                    None => return Ok((String::new(), None)),
                }
            }
            drop(guard);
            let audio_ctx = audio_ctx_for(samples.len());
            let mut state = ctx.create_state().map_err(|e| provider_error(PROVIDER_NAME, format!("创建 Whisper 识别状态失败：{e}")))?;
            let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
            params.set_n_threads(n_threads);
            params.set_language(language.as_deref());
            params.set_translate(false);
            params.set_no_context(true);
            params.set_suppress_blank(true);
            params.set_suppress_nst(true);
            params.set_audio_ctx(audio_ctx);
            if let Some(prompt) = prompt.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
                params.set_initial_prompt(prompt);
            }
            params.set_print_special(false);
            params.set_print_progress(false);
            params.set_print_realtime(false);
            params.set_print_timestamps(false);
            state.full(params, &samples).map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 识别失败：{e}")))?;
            let mut text = String::new();
            for segment in state.as_iter() {
                let piece = segment.to_str_lossy().map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 结果解码失败：{e}")))?;
                text.push_str(&piece);
            }
            let detected = whisper_rs::get_lang_str(state.full_lang_id_from_state())
                .and_then(language::from_iso639_1)
                .map(str::to_string)
                .or_else(|| language.clone());
            Ok((text.trim().to_string(), detected))
        })
        .await
        .map_err(|e| provider_error(PROVIDER_NAME, format!("Whisper 识别任务异常终止：{e}")))??;
        Ok(AsrOutput { text, detected_language })
    }
}
