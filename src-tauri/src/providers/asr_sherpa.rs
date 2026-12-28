//! sherpa-onnx 本地语音识别：X-ASR-zh-en 离线 Zipformer transducer（伪流式增量解码）与 Qwen3-ASR 0.6B/1.7B 高精度离线模型（16 kHz 单声道）。
use crate::audio::pcm;
use crate::audio::segmenter::{Segmenter, SegmenterConfig};
use crate::domain::error::AppResult;
use crate::domain::settings::SherpaConfig;
use crate::providers::{provider_error, AsrInput, AsrOutput, AsrProvider, FinishedSegment, StreamConfig, StreamingRecognizer, StreamingStream};
use async_trait::async_trait;
use sherpa_onnx::{OfflineQwen3ASRModelConfig, OfflineRecognizer, OfflineRecognizerConfig, OfflineTransducerModelConfig};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
const PROVIDER_NAME: &str = "sherpa";
const SAMPLE_RATE: i32 = 16_000;
fn is_cjk(ch: char) -> bool { matches!(ch as u32, 0x3000..=0x303F | 0x3400..=0x9FFF | 0xF900..=0xFAFF | 0xFF00..=0xFFEF) }
/// 压缩空白并去掉中日韩字符之间的空格（sherpa 的 BPE 结果常带分隔空格）。
pub(crate) fn tidy_text(text: &str) -> String {
    let (mut out, mut prev_cjk, mut pending_space) = (String::with_capacity(text.len()), false, false);
    for ch in text.chars() {
        if ch.is_whitespace() { pending_space = true; continue; }
        let cjk = is_cjk(ch);
        if pending_space && !out.is_empty() && !(prev_cjk && cjk) { out.push(' '); }
        pending_space = false;
        out.push(ch);
        prev_cjk = cjk;
    }
    out
}
/// 离线模型单次解码的音频上限：超长输入按 15 秒切片顺序解码；实测 Qwen3-ASR 30 秒输入会漏掉大段语音。
const OFFLINE_CHUNK_SAMPLES: usize = SAMPLE_RATE as usize * 15;
/// X-ASR-zh-en 伪流式 partial 的最短重解码间隔（0.5 秒音频）。
const PSEUDO_PARTIAL_MIN_SAMPLES: usize = SAMPLE_RATE as usize / 2;
/// 伪流式长段在达到最长时长时按标点切分：在最近 7 秒内找句末标点，其次找逗号等分句标点。
const SMART_SPLIT_LOOKBACK_MS: usize = 7000;
const SMART_SPLIT_MIN_PREFIX_MS: usize = 2000;
const SMART_SPLIT_MIN_TAIL_MS: usize = 200;
/// 自动分段模式：识别出逗号、句号后立即切分，前缀下限与尾段下限一致（200 ms），避免过短碎片。
const AUTO_SPLIT_MIN_PREFIX_MS: usize = 200;
/// 切点留在下一个词开始前 240 ms，给尾段解码保留左侧上下文，避免首字被吞。
const SMART_SPLIT_LEAD_IN_MS: usize = 240;
/// 流内分段器在 `max_segment_ms` 之上预留的缓冲：流自行按标点切分，来不及切分时由分段器按能量兜底。
const SMART_SPLIT_SLACK_MS: u32 = 1000;
/// 可安全送入离线模型的音频下限（0.1 秒）：X-ASR-zh-en 编码器卷积栈至少需要 7 帧 fbank（25 ms 窗 + 6×10 ms 帧移 = 85 ms，实测 1360 采样），更短输入会让 onnxruntime 抛异常并中止进程。
const MIN_DECODE_SAMPLES: usize = SAMPLE_RATE as usize / 10;
fn can_decode(samples: &[f32]) -> bool { samples.len() >= MIN_DECODE_SAMPLES }
/// GPU 加速需要的 CUDA 12 / cuDNN 9 运行库（onnxruntime CUDA EP 依赖）。
pub(crate) const CUDA_RUNTIME_DLLS: &[&str] = &[
    "cudart64_12.dll", "cublasLt64_12.dll", "cublas64_12.dll", "cufft64_11.dll", "nvrtc64_120_0.dll",
    "cudnn_ops64_9.dll", "cudnn_cnn64_9.dll", "cudnn_adv64_9.dll", "cudnn_graph64_9.dll",
    "cudnn_heuristic64_9.dll", "cudnn_engines_precompiled64_9.dll", "cudnn_engines_runtime_compiled64_9.dll", "cudnn64_9.dll",
];
#[cfg(windows)]
pub(crate) fn cuda_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(exe) = std::env::current_exe() { if let Some(parent) = exe.parent() { dirs.push(parent.to_path_buf()); } }
    dirs.push(crate::paths::data_dir().join("runtime").join("cuda"));
    if let Ok(sysroot) = std::env::var("SystemRoot") { dirs.push(PathBuf::from(sysroot).join("System32")); }
    if let Ok(path) = std::env::var("PATH") { dirs.extend(std::env::split_paths(&path).filter(|p| !p.as_os_str().is_empty())); }
    dirs
}
pub(crate) fn cuda_runtime_missing_in(dirs: &[PathBuf]) -> Vec<&'static str> {
    CUDA_RUNTIME_DLLS.iter().copied().filter(|dll| !dirs.iter().any(|dir| dir.join(dll).is_file())).collect()
}
/// 把放在数据目录 runtime/cuda 下的 CUDA 运行库预加载进进程，避免依赖系统 PATH / 管理员权限安装。
#[cfg(windows)]
fn preload_cuda_runtime() {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::System::LibraryLoader::{LoadLibraryW, SetDllDirectoryW};
    let runtime_dir = crate::paths::data_dir().join("runtime").join("cuda");
    if !runtime_dir.is_dir() { return; }
    // 让 onnxruntime_providers_cuda.dll 的依赖库也从 runtime/cuda 解析。
    let wide_dir: Vec<u16> = runtime_dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let _ = unsafe { SetDllDirectoryW(PCWSTR(wide_dir.as_ptr())) };
    for dll in CUDA_RUNTIME_DLLS {
        let path = runtime_dir.join(dll);
        if !path.is_file() { continue; }
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let _ = unsafe { LoadLibraryW(PCWSTR(wide.as_ptr())) };
    }
}
#[cfg(windows)]
fn prepare_cuda_runtime() -> AppResult<()> {
    let missing = cuda_runtime_missing_in(&cuda_search_dirs());
    if !missing.is_empty() {
        let runtime_dir = crate::paths::data_dir().join("runtime").join("cuda");
        return Err(provider_error(PROVIDER_NAME, format!("GPU 加速需要 NVIDIA CUDA 12 与 cuDNN 9 运行库，未找到：{}。请安装 CUDA 12 / cuDNN 9，或把运行库 DLL 放到 {}，或在设置中关闭 GPU 加速", missing.join("、"), runtime_dir.display())));
    }
    preload_cuda_runtime();
    Ok(())
}
#[cfg(not(windows))]
fn prepare_cuda_runtime() -> AppResult<()> {
    Err(provider_error(PROVIDER_NAME, "GPU 加速目前仅支持 Windows（NVIDIA CUDA 12 / cuDNN 9）；请在设置中关闭 GPU 加速"))
}
/// 判断模型目录是否为 Qwen3-ASR 0.6B 离线模型（conv_frontend/encoder/decoder + tokenizer/）。
pub(crate) fn looks_like_qwen3(dir: &Path) -> bool {
    dir.join("conv_frontend.onnx").is_file()
        && dir.join("encoder.int8.onnx").is_file()
        && dir.join("decoder.int8.onnx").is_file()
        && dir.join("tokenizer").join("vocab.json").is_file()
        && dir.join("tokenizer").join("merges.txt").is_file()
}
/// 模型目录是否为当前支持的本地识别模型（X-ASR-zh-en 离线或 Qwen3-ASR 高精度离线）。
pub(crate) fn is_usable_model_dir(dir: &Path) -> bool { looks_like_offline_x_asr(dir) || looks_like_qwen3(dir) }
/// 发现 X-ASR-zh-en 离线 transducer 文件：k2-fsa 离线导出文件名带 `epoch`（encoder/joiner 优先 int8，decoder 优先非 int8）。
fn discover_offline_x_asr_files(dir: &Path) -> Option<(PathBuf, PathBuf, PathBuf, PathBuf)> {
    if !dir.join("tokens.txt").is_file() { return None; }
    let entries = std::fs::read_dir(dir).ok()?;
    let mut onnx: Vec<String> = entries.filter_map(|e| e.ok()).filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| name.to_ascii_lowercase().ends_with(".onnx")).collect();
    onnx.sort();
    let pick = |prefix: &str, prefer_int8: bool| -> Option<PathBuf> {
        let candidates: Vec<&String> = onnx.iter().filter(|name| {
            let lower = name.to_ascii_lowercase();
            lower.starts_with(prefix) && lower.contains("epoch")
        }).collect();
        let is_int8 = |name: &str| name.to_ascii_lowercase().contains("int8");
        let chosen = if prefer_int8 { candidates.iter().find(|n| is_int8(n)).or_else(|| candidates.first()) }
            else { candidates.iter().find(|n| !is_int8(n)).or_else(|| candidates.first()) }?;
        Some(dir.join(chosen))
    };
    Some((pick("encoder", true)?, pick("decoder", false)?, pick("joiner", true)?, dir.join("tokens.txt")))
}
/// 判断模型目录是否为 X-ASR-zh-en 离线 transducer（encoder/decoder/joiner + tokens.txt，文件名带 epoch）。
pub(crate) fn looks_like_offline_x_asr(dir: &Path) -> bool { discover_offline_x_asr_files(dir).is_some() }
fn detect_language(text: &str) -> Option<String> {
    let (mut cjk, mut ascii_letters) = (0usize, 0usize);
    for ch in text.chars() {
        if matches!(ch as u32, 0x3400..=0x9FFF | 0xF900..=0xFAFF) { cjk += 1; } else if ch.is_ascii_alphabetic() { ascii_letters += 1; }
    }
    if cjk > 0 && cjk * 2 >= ascii_letters { Some("zh-CN".into()) }
    else if ascii_letters > 0 { Some("en".into()) }
    else { None }
}
/// sherpa 接口需要 f32 波形：先量化到 i16 再还原，保证与 16bit 训练输入一致。
fn quantize_into(samples: &[f32], out: &mut Vec<f32>) {
    out.clear();
    out.extend(samples.iter().map(|&s| ((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16) as f32 / 32_768.0));
}
/// 解码一段 16 kHz 单声道音频并返回识别结果与耗时（毫秒）。过短音频不解码，避免触发 onnxruntime 的 C++ 异常中止进程。
fn decode_result(recognizer: &OfflineRecognizer, samples: &[f32], pcm: &mut Vec<f32>) -> (Option<sherpa_onnx::OfflineRecognizerResult>, u32) {
    if !can_decode(samples) { return (None, 0); }
    let started = Instant::now();
    let stream = recognizer.create_stream();
    quantize_into(samples, pcm);
    stream.accept_waveform(SAMPLE_RATE, pcm.as_slice());
    recognizer.decode(&stream);
    let elapsed = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
    (stream.get_result(), elapsed)
}
/// 解码一段 16 kHz 单声道音频并返回整理后的文本与耗时（毫秒）。
fn decode_samples(recognizer: &OfflineRecognizer, samples: &[f32], pcm: &mut Vec<f32>) -> (String, u32) {
    let (result, elapsed) = decode_result(recognizer, samples, pcm);
    (result.map(|result| tidy_text(&result.text)).unwrap_or_default(), elapsed)
}
fn decode_offline_chunks(recognizer: &OfflineRecognizer, samples: &[f32]) -> String {
    let mut out = String::new();
    let mut pcm = Vec::new();
    for chunk in samples.chunks(OFFLINE_CHUNK_SAMPLES) {
        let (text, _) = decode_samples(recognizer, chunk, &mut pcm);
        out.push_str(&text);
    }
    out
}
enum SherpaBackend { OfflineXAsr(Arc<OfflineRecognizer>), Qwen3(Arc<OfflineRecognizer>) }
pub struct SherpaProvider { backend: SherpaBackend }
impl SherpaProvider {
    /// 加载本地模型：Qwen3-ASR 与 X-ASR-zh-en 都是离线模型，均支持 CPU / CUDA GPU；X-ASR-zh-en 额外提供伪流式增量解码。
    pub fn load(cfg: &SherpaConfig) -> AppResult<Self> {
        let dir = crate::providers::expand_tilde(&cfg.model_dir);
        let provider = if cfg.use_gpu { prepare_cuda_runtime()?; "cuda" } else { "cpu" };
        if looks_like_qwen3(&dir) {
            let mut config = OfflineRecognizerConfig::default();
            config.model_config.qwen3_asr = OfflineQwen3ASRModelConfig {
                conv_frontend: Some(dir.join("conv_frontend.onnx").to_string_lossy().into_owned()),
                encoder: Some(dir.join("encoder.int8.onnx").to_string_lossy().into_owned()),
                decoder: Some(dir.join("decoder.int8.onnx").to_string_lossy().into_owned()),
                tokenizer: Some(dir.join("tokenizer").to_string_lossy().into_owned()),
                ..Default::default()
            };
            config.model_config.tokens = Some(String::new());
            config.model_config.num_threads = cfg.num_threads.clamp(1, 16) as i32;
            config.model_config.provider = Some(provider.into());
            let recognizer = OfflineRecognizer::create(&config).ok_or_else(|| provider_error(PROVIDER_NAME, format!("加载 Qwen3-ASR 模型失败：{}", dir.display())))?;
            return Ok(Self { backend: SherpaBackend::Qwen3(Arc::new(recognizer)) });
        }
        let Some((encoder, decoder, joiner, tokens)) = discover_offline_x_asr_files(&dir) else {
            return Err(provider_error(PROVIDER_NAME, format!("未找到可用的本地识别模型：{}（需要 Qwen3-ASR 或 X-ASR-zh-en 模型文件），请重新下载模型", dir.display())));
        };
        let mut config = OfflineRecognizerConfig::default();
        config.model_config.transducer = OfflineTransducerModelConfig {
            encoder: Some(encoder.to_string_lossy().into_owned()),
            decoder: Some(decoder.to_string_lossy().into_owned()),
            joiner: Some(joiner.to_string_lossy().into_owned()),
        };
        config.model_config.tokens = Some(tokens.to_string_lossy().into_owned());
        config.model_config.num_threads = cfg.num_threads.clamp(1, 16) as i32;
        config.model_config.provider = Some(provider.into());
        config.decoding_method = Some("greedy_search".into());
        let recognizer = OfflineRecognizer::create(&config).ok_or_else(|| provider_error(PROVIDER_NAME, format!("加载 X-ASR-zh-en 模型失败：{}", dir.display())))?;
        Ok(Self { backend: SherpaBackend::OfflineXAsr(Arc::new(recognizer)) })
    }
}
#[async_trait]
impl AsrProvider for SherpaProvider {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let AsrInput { wav, .. } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
        let recognizer = match &self.backend {
            SherpaBackend::OfflineXAsr(recognizer) | SherpaBackend::Qwen3(recognizer) => Arc::clone(recognizer),
        };
        let text = tokio::task::spawn_blocking(move || decode_offline_chunks(&recognizer, &samples))
            .await
            .map_err(|err| provider_error(PROVIDER_NAME, format!("Sherpa 识别任务异常终止：{err}")))?;
        let detected_language = detect_language(&text);
        Ok(AsrOutput { text, detected_language })
    }
    fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> {
        match &self.backend {
            SherpaBackend::OfflineXAsr(recognizer) => Some(Arc::new(OfflineXAsrStreamingRecognizer { recognizer: Arc::clone(recognizer) })),
            SherpaBackend::Qwen3(_) => None,
        }
    }
}
/// X-ASR-zh-en 离线模型的伪流式适配：按分段配置做能量 VAD，语音段内按 0.5 s 起步增量重解码当前缓冲；
/// 停顿收束；开启自动分段时识别出逗号、句号即切分（切点留在下一个词之前，保留左侧上下文）；
/// 连续语音达到最长时长时优先在最近标点处切分，无标点时按最低能量兜底。
struct OfflineXAsrStreamingRecognizer { recognizer: Arc<OfflineRecognizer> }
impl StreamingRecognizer for OfflineXAsrStreamingRecognizer {
    fn create_stream(&self) -> AppResult<Box<dyn StreamingStream + Send>> { self.create_stream_with_config(&StreamConfig::default()) }
    fn create_stream_with_config(&self, config: &StreamConfig) -> AppResult<Box<dyn StreamingStream + Send>> {
        let segmenter_config = SegmenterConfig {
            sample_rate: SAMPLE_RATE as u32, silence_ms: config.silence_ms, min_speech_ms: 600,
            max_segment_ms: config.max_segment_ms.saturating_add(SMART_SPLIT_SLACK_MS), threshold: config.threshold,
        };
        let max_samples = config.max_segment_ms as usize * SAMPLE_RATE as usize / 1000;
        Ok(Box::new(OfflineXAsrStream {
            recognizer: Arc::clone(&self.recognizer), segmenter_config: segmenter_config.clone(), segmenter: Segmenter::new(segmenter_config),
            finished: VecDeque::new(), max_samples, auto_segment: config.auto_segment, partial_text: String::new(), partial_samples: 0, last_decode_ms: 0, decode_ms: 0, pcm: Vec::new(),
        }))
    }
}
struct QueuedSegment { samples: Vec<f32>, text: Option<String> }
struct OfflineXAsrStream {
    recognizer: Arc<OfflineRecognizer>, segmenter_config: SegmenterConfig, segmenter: Segmenter, finished: VecDeque<QueuedSegment>,
    max_samples: usize, auto_segment: bool, partial_text: String, partial_samples: usize, last_decode_ms: u32, decode_ms: u32, pcm: Vec<f32>,
}
fn pseudo_partial_cadence(last_decode_ms: u32) -> usize {
    PSEUDO_PARTIAL_MIN_SAMPLES.max((last_decode_ms as usize * 16 * 3) / 2)
}
fn ms_to_samples(ms: usize) -> usize { ms * SAMPLE_RATE as usize / 1000 }
/// 在识别出的 token 时间戳里找最近一个可切分的标点：优先句末标点（。！？；.），其次分句标点（，：）；
/// 返回（切分采样偏移，标点 token 下标）。切点取标点后一个 token 的开始时间减去前置上下文，并限制在回看窗口内；
/// `min_prefix_ms` 约束切出的前缀不短于该时长（自动分段用 200 ms，最长时长兜底用 2 s）。
fn punctuation_split(tokens: &[String], timestamps: &[f32], pending_len: usize, min_prefix_ms: usize) -> Option<(usize, usize)> {
    if tokens.len() != timestamps.len() || tokens.len() < 2 || pending_len == 0 { return None; }
    let max_split = pending_len.saturating_sub(ms_to_samples(SMART_SPLIT_MIN_TAIL_MS));
    let min_split = pending_len.saturating_sub(ms_to_samples(SMART_SPLIT_LOOKBACK_MS)).max(ms_to_samples(min_prefix_ms));
    let lead_in = ms_to_samples(SMART_SPLIT_LEAD_IN_MS);
    let pick = |sentence: bool| -> Option<(usize, usize)> {
        let mut chosen = None;
        for (index, token) in tokens.iter().enumerate().take(tokens.len() - 1) {
            let Some(last) = token.trim().chars().last() else { continue; };
            let hit = if sentence { matches!(last, '。' | '！' | '？' | '!' | '?' | '；' | ';' | '.') } else { matches!(last, '，' | ',' | '：' | ':') };
            if !hit { continue; }
            let next_start = timestamps[index + 1];
            if !next_start.is_finite() || next_start <= 0.0 { continue; }
            let split = ((next_start * SAMPLE_RATE as f32) as usize).saturating_sub(lead_in);
            if split >= min_split && split <= max_split { chosen = Some((split, index)); }
        }
        chosen
    };
    pick(true).or_else(|| pick(false))
}
/// 按当前模式选择标点切分：达到最长时长时用兜底规则（前缀 ≥ 2 s），开启自动分段时在每次增量解码后尽早切分。
fn punctuation_split_for(tokens: &[String], timestamps: &[f32], pending_len: usize, over_max: bool, auto_segment: bool) -> Option<(usize, usize)> {
    if over_max { punctuation_split(tokens, timestamps, pending_len, SMART_SPLIT_MIN_PREFIX_MS) }
    else if auto_segment { punctuation_split(tokens, timestamps, pending_len, AUTO_SPLIT_MIN_PREFIX_MS) }
    else { None }
}
impl OfflineXAsrStream {
    fn clear_partial(&mut self) { self.partial_text.clear(); self.partial_samples = 0; self.last_decode_ms = 0; }
}
impl StreamingStream for OfflineXAsrStream {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> {
        if samples.is_empty() { return Ok(()); }
        for segment in self.segmenter.push(samples) { self.finished.push_back(QueuedSegment { samples: segment, text: None }); }
        Ok(())
    }
    fn partial(&mut self) -> AppResult<String> {
        let pending_len = self.segmenter.pending_speech().len();
        if pending_len < self.partial_samples { self.clear_partial(); }
        if !can_decode(self.segmenter.pending_speech()) { return Ok(self.partial_text.clone()); }
        let over_max = pending_len >= self.max_samples;
        // 增量重解码整段缓冲：最短 0.5 s；解码越慢，下一次间隔按上次耗时自适应拉长，避免慢速 GPU 上堆积；达到最长时长时强制解码以定位标点。
        let cadence = pseudo_partial_cadence(self.last_decode_ms);
        if self.partial_text.is_empty() || over_max || pending_len - self.partial_samples >= cadence {
            let (result, elapsed) = decode_result(&self.recognizer, self.segmenter.pending_speech(), &mut self.pcm);
            self.last_decode_ms = elapsed;
            self.decode_ms = self.decode_ms.saturating_add(elapsed);
            self.partial_samples = pending_len;
            self.partial_text = result.as_ref().map(|result| tidy_text(&result.text)).unwrap_or_default();
            let punctuation = result.as_ref().and_then(|result| punctuation_split_for(&result.tokens, result.timestamps.as_deref().unwrap_or(&[]), pending_len, over_max, self.auto_segment));
            let split = match (punctuation, result.as_ref()) {
                (Some((split, punct)), Some(result)) => {
                    let text = tidy_text(&result.tokens[..=punct].concat());
                    self.segmenter.split_speech_at(split).map(|samples| (samples, text))
                }
                _ => None,
            };
            if let Some((samples, text)) = split {
                self.partial_text = text.clone();
                self.finished.push_back(QueuedSegment { samples, text: Some(text) });
            } else if over_max {
                if let Some(samples) = self.segmenter.split_pending_at_lowest_energy() {
                    self.finished.push_back(QueuedSegment { samples, text: None });
                }
            }
        }
        Ok(self.partial_text.clone())
    }
    fn is_endpoint(&self) -> bool { !self.finished.is_empty() }
    fn finish_segment(&mut self) -> AppResult<FinishedSegment> {
        let Some(queued) = self.finished.pop_front() else { return Ok(FinishedSegment::default()); };
        let (text, elapsed) = match queued.text {
            Some(text) => (text, 0),
            None => decode_samples(&self.recognizer, &queued.samples, &mut self.pcm),
        };
        self.decode_ms = self.decode_ms.saturating_add(elapsed);
        self.clear_partial();
        Ok(FinishedSegment { text, samples: queued.samples })
    }
    fn reset(&mut self) -> AppResult<()> {
        self.segmenter = Segmenter::new(self.segmenter_config.clone());
        self.finished.clear();
        self.clear_partial();
        self.decode_ms = 0;
        Ok(())
    }
    fn take_decode_ms(&mut self) -> u32 { std::mem::take(&mut self.decode_ms) }
    fn detected_language(&self) -> Option<String> { detect_language(&self.partial_text) }
    fn segment_duration_ms(&self) -> u32 { (self.segmenter.pending_speech().len() * 1000 / SAMPLE_RATE as usize) as u32 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::SherpaConfig;
    fn touch(path: &Path, content: &[u8]) { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(path, content).unwrap(); }
    #[test]
    fn tidy_text_handles_cjk_and_ascii_spacing() {
        assert_eq!(tidy_text("  hello   world  "), "hello world");
        assert_eq!(tidy_text("你 好 世 界"), "你好世界");
        assert_eq!(tidy_text("hello 你 好 world"), "hello 你好 world");
        assert_eq!(tidy_text(""), "");
        assert_eq!(tidy_text("， 。"), "，。");
        assert_eq!(tidy_text("昨天是 Monday， today is 礼拜二"), "昨天是 Monday， today is 礼拜二");
        assert!(is_cjk('中') && is_cjk('、') && is_cjk('Ａ') && !is_cjk('a') && !is_cjk('1'));
    }
    #[test]
    fn detected_language_prefers_cjk_when_dominant() {
        assert_eq!(detect_language(""), None);
        assert_eq!(detect_language("，。"), None);
        assert_eq!(detect_language("hello world"), Some("en".into()));
        assert_eq!(detect_language("你好世界"), Some("zh-CN".into()));
        assert_eq!(detect_language("你好你好 hi"), Some("zh-CN".into()));
        assert_eq!(detect_language("hello 你好 world"), Some("en".into()));
    }
    #[test]
    fn detects_offline_x_asr_and_qwen3_models() {
        let dir = tempfile::tempdir().unwrap();
        // 离线 X-ASR-zh-en：encoder/joiner 优先 int8，decoder 优先非 int8
        let offline = dir.path().join("x-asr-zh-en");
        touch(&offline.join("encoder-epoch-99-avg-1.int8.onnx"), b"e8");
        touch(&offline.join("encoder-epoch-99-avg-1.onnx"), b"e32");
        touch(&offline.join("decoder-epoch-99-avg-1.onnx"), b"d32");
        touch(&offline.join("decoder-epoch-99-avg-1.int8.onnx"), b"d8");
        touch(&offline.join("joiner-epoch-99-avg-1.int8.onnx"), b"j8");
        touch(&offline.join("joiner-epoch-99-avg-1.onnx"), b"j32");
        touch(&offline.join("tokens.txt"), b"tok");
        touch(&offline.join("README.md"), b"ignore");
        let (encoder, decoder, joiner, tokens) = discover_offline_x_asr_files(&offline).unwrap();
        assert_eq!((encoder.file_name().unwrap().to_str().unwrap(), decoder.file_name().unwrap().to_str().unwrap(), joiner.file_name().unwrap().to_str().unwrap(), tokens.file_name().unwrap().to_str().unwrap()), ("encoder-epoch-99-avg-1.int8.onnx", "decoder-epoch-99-avg-1.onnx", "joiner-epoch-99-avg-1.int8.onnx", "tokens.txt"));
        assert!(looks_like_offline_x_asr(&offline) && is_usable_model_dir(&offline));
        // 旧版流式布局（无 epoch）不再视为可用模型
        let legacy = dir.path().join("legacy");
        touch(&legacy.join("encoder.int8.onnx"), b"e"); touch(&legacy.join("decoder.onnx"), b"d"); touch(&legacy.join("joiner.int8.onnx"), b"j"); touch(&legacy.join("tokens.txt"), b"tok");
        assert!(!looks_like_offline_x_asr(&legacy) && !is_usable_model_dir(&legacy));
        // 仅有非 int8 encoder 与 int8 decoder 时回退
        let fallback = dir.path().join("fallback");
        touch(&fallback.join("encoder-epoch-99-avg-1.onnx"), b"e");
        touch(&fallback.join("decoder-epoch-99-avg-1.int8.onnx"), b"d");
        touch(&fallback.join("joiner-epoch-99-avg-1.onnx"), b"j");
        touch(&fallback.join("tokens.txt"), b"tok");
        let (encoder, decoder, joiner, _) = discover_offline_x_asr_files(&fallback).unwrap();
        assert_eq!((encoder.file_name().unwrap().to_str().unwrap(), decoder.file_name().unwrap().to_str().unwrap(), joiner.file_name().unwrap().to_str().unwrap()), ("encoder-epoch-99-avg-1.onnx", "decoder-epoch-99-avg-1.int8.onnx", "joiner-epoch-99-avg-1.onnx"));
        // Qwen3-ASR 离线模型目录识别与可用性判断
        let qwen3 = dir.path().join("qwen3");
        touch(&qwen3.join("conv_frontend.onnx"), b"c"); touch(&qwen3.join("encoder.int8.onnx"), b"e"); touch(&qwen3.join("decoder.int8.onnx"), b"d");
        touch(&qwen3.join("tokenizer/vocab.json"), b"{}"); touch(&qwen3.join("tokenizer/merges.txt"), b"m");
        assert!(looks_like_qwen3(&qwen3) && is_usable_model_dir(&qwen3) && !looks_like_offline_x_asr(&qwen3));
        std::fs::remove_file(qwen3.join("tokenizer/merges.txt")).unwrap();
        assert!(!looks_like_qwen3(&qwen3) && !is_usable_model_dir(&qwen3));
        assert!(!looks_like_offline_x_asr(&dir.path().join("absent")));
        // 加载失败：旧流式目录或缺失目录被拒绝
        let cfg = SherpaConfig { model_dir: legacy.to_string_lossy().into_owned(), download_source: Default::default(), num_threads: 99, use_gpu: false };
        let err = SherpaProvider::load(&cfg).err().expect("legacy streaming dir should be rejected");
        assert!(err.to_string().contains("未找到可用的本地识别模型"));
        let mut missing_cfg = cfg.clone(); missing_cfg.model_dir = dir.path().join("absent").to_string_lossy().into_owned();
        assert!(SherpaProvider::load(&missing_cfg).is_err());
    }
    #[test]
    fn punctuation_split_prefers_sentence_end_and_falls_back_to_clause() {
        let tokens = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let ts = |items: &[f32]| items.to_vec();
        let sentence_tokens = tokens(&[" 让", " 你", " 亿", " ，", " 但", " 价", " 击", " 。", " 你", " 能"]);
        let sentence_ts = ts(&[0.32, 0.48, 1.88, 2.04, 2.16, 2.56, 4.64, 4.84, 5.0, 5.12]);
        // 10 s 缓冲：句末标点 “。” 后一个 token 从 5.00 s 开始，切点 = 5.00 - 0.24 = 4.76 s
        assert_eq!(punctuation_split(&sentence_tokens, &sentence_ts, 160_000, SMART_SPLIT_MIN_PREFIX_MS), Some((76_160, 7)));
        // 没有句末标点时退到分句标点（逗号 @8.0 s，后一个 token @8.16 s）
        let clause_tokens = tokens(&[" 一", " 二", " 三", " ，", " 四", " 五"]);
        let clause_ts = ts(&[0.5, 3.0, 5.0, 8.0, 8.16, 9.0]);
        assert_eq!(punctuation_split(&clause_tokens, &clause_ts, 160_000, SMART_SPLIT_MIN_PREFIX_MS), Some((126_720, 3)));
        // 回看窗口之外的标点不切分（10 s 缓冲回看 7 s，标点前无 3 s 前缀）
        let early_tokens = tokens(&[" 一", " 。", " 二", " 三"]);
        let early_ts = ts(&[0.5, 1.0, 1.16, 2.0]);
        assert_eq!(punctuation_split(&early_tokens, &early_ts, 160_000, SMART_SPLIT_MIN_PREFIX_MS), None);
        // 最后一个 token 是标点时没有下一个词，不能切分
        let tail_punct = tokens(&[" 一", " 二", " 。"]);
        assert_eq!(punctuation_split(&tail_punct, &ts(&[0.5, 8.0, 9.9]), 160_000, SMART_SPLIT_MIN_PREFIX_MS), None);
        // 时间戳缺失或长度不匹配时放弃标点切分
        assert_eq!(punctuation_split(&sentence_tokens, &sentence_ts[..3], 160_000, SMART_SPLIT_MIN_PREFIX_MS), None);
        assert_eq!(punctuation_split(&tokens(&[" 一", " 。"]), &ts(&[0.0, 0.0]), 160_000, SMART_SPLIT_MIN_PREFIX_MS), None);
        assert_eq!(punctuation_split(&[], &[], 0, SMART_SPLIT_MIN_PREFIX_MS), None);
    }
    #[test]
    fn punctuation_split_for_auto_segment_splits_early_punctuation() {
        let tokens = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let early = tokens(&[" 你", " 好", " ，", " 世", " 界"]);
        let early_ts = [0.1, 0.3, 0.5, 0.7, 1.0];
        let pending = 19_200; // 1.2 s
        // 自动分段：逗号后下一个词从 0.70 s 开始，切点 = 0.70 - 0.24 = 0.46 s（7360 采样），前缀 200 ms 下限即可通过
        assert_eq!(punctuation_split_for(&early, &early_ts, pending, false, true), Some((7_360, 2)));
        // 关闭自动分段且未达到最长时长时不切分
        assert_eq!(punctuation_split_for(&early, &early_ts, pending, false, false), None);
        // 达到最长时长时仍用 2 s 前缀下限，避免在过早标点处切出长尾
        assert_eq!(punctuation_split_for(&early, &early_ts, pending, true, false), None);
        // 句号同样触发自动分段
        let period = tokens(&[" 你", " 好", " 。", " 世"]);
        assert_eq!(punctuation_split_for(&period, &[0.1, 0.3, 0.5, 0.7], pending, false, true), Some((7_360, 2)));
        // 无标点时不切分
        let plain = tokens(&[" 你", " 好", " 世", " 界"]);
        assert_eq!(punctuation_split_for(&plain, &early_ts, pending, false, true), None);
    }
    #[test]
    fn pseudo_partial_cadence_adapts_to_decode_time() {
        assert_eq!(pseudo_partial_cadence(0), PSEUDO_PARTIAL_MIN_SAMPLES);
        assert_eq!(pseudo_partial_cadence(200), PSEUDO_PARTIAL_MIN_SAMPLES);
        assert_eq!(pseudo_partial_cadence(1000), 24_000);
    }
    #[test]
    fn short_audio_is_never_decoded() {
        // 实测 X-ASR-zh-en 编码器在 1360 采样（7 帧 fbank）以下会抛 C++ 异常导致进程中止，下限必须覆盖它。
        assert!(!can_decode(&vec![0.0; 1359]));
        assert!(!can_decode(&vec![0.0; 1360]));
        assert!(!can_decode(&vec![0.0; MIN_DECODE_SAMPLES - 1]));
        assert!(!can_decode(&[]));
        assert!(can_decode(&vec![0.0; MIN_DECODE_SAMPLES]));
        assert!(can_decode(&vec![0.0; MIN_DECODE_SAMPLES + 1]));
    }
    #[test]
    fn cuda_runtime_missing_lists_unavailable_dlls() {
        let dir = tempfile::tempdir().unwrap();
        let empty = dir.path().join("empty"); std::fs::create_dir_all(&empty).unwrap();
        let missing = cuda_runtime_missing_in(std::slice::from_ref(&empty));
        assert_eq!(missing.len(), CUDA_RUNTIME_DLLS.len());
        for dll in CUDA_RUNTIME_DLLS { touch(&empty.join(dll), b"x"); }
        assert!(cuda_runtime_missing_in(std::slice::from_ref(&empty)).is_empty());
        let second = dir.path().join("second"); std::fs::create_dir_all(&second).unwrap();
        std::fs::remove_file(empty.join("cudart64_12.dll")).unwrap();
        touch(&second.join("cudart64_12.dll"), b"x");
        assert!(cuda_runtime_missing_in(&[empty, second]).is_empty());
    }
    #[test]
    fn quantize_matches_i16_roundtrip() {
        let mut out = vec![1.0f32; 4];
        quantize_into(&[0.0, 1.0, -1.0, 0.5], &mut out);
        assert_eq!(out.len(), 4);
        let peak = 32767.0 / 32768.0;
        assert_eq!((out[0], out[1], out[2]), (0.0, peak, -peak));
        assert!((out[3] - 0.5).abs() < 1e-4);
        quantize_into(&[2.0, -2.0], &mut out);
        assert_eq!(out, vec![peak, -peak]);
    }
}
