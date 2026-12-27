//! sherpa-onnx 离线 SenseVoice 语音识别（中英日韩粤，16 kHz 单声道）。
use crate::audio::pcm::{self, rms};
use crate::domain::error::AppResult;
use crate::domain::language;
use crate::domain::settings::SherpaConfig;
use crate::providers::{provider_error, AsrInput, AsrOutput, AsrProvider, FinishedSegment, StreamConfig, StreamingRecognizer, StreamingStream};
use async_trait::async_trait;
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineSenseVoiceModelConfig, SileroVadModelConfig, VadModelConfig, VoiceActivityDetector};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
const PROVIDER_NAME: &str = "sensevoice";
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
/// 内嵌 Silero VAD 模型（sherpa-onnx 格式），加载时写入模型目录，用于背景音乐/噪声下的语音端点检测。
const VAD_MODEL_FILE: &str = "silero_vad.onnx";
const VAD_MODEL_BYTES: &[u8] = include_bytes!("../../assets/silero_vad.onnx");
const VAD_THRESHOLD: f32 = 0.5;
const VAD_MIN_SPEECH_SECS: f32 = 0.25;
const VAD_WINDOW_SIZE: i32 = 512;
/// 流式伪实时识别：段内每累积约 400ms 新音频重解码一次作为 partial；首段 300ms 即可出字。
const PARTIAL_STEP_MS: u32 = 400;
const FIRST_PARTIAL_MS: u32 = 300;
/// 自适应 partial 间隔：新音频时长至少为上次解码耗时的该倍数，解码占空比 ≤ 1/倍数，消费循环不会落后于实时音频。
const PARTIAL_DECODE_GAP_FACTOR: u32 = 3;
/// 强制切段上限 = maxSegmentMs × 1.5：先给 VAD 在超过最长分段后的自然停顿处切段的机会，兜底无停顿的连续语音。
const FORCE_CUT_GRACE_NUMER: u32 = 3;
const FORCE_CUT_GRACE_DENOM: u32 = 2;
/// 语音开始前的预卷，保证首个 partial 与 VAD 段的开头完整。
const PRE_ROLL_MS: u32 = 600;
/// 判断模型目录是否为 SenseVoice 离线模型（存在 model*.onnx 与 tokens.txt）。
pub(crate) fn looks_like_sense_voice(dir: &Path) -> bool {
    if !dir.is_dir() || !dir.join("tokens.txt").is_file() { return false; }
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    entries.filter_map(|entry| entry.ok()).filter_map(|entry| entry.file_name().into_string().ok()).any(|name| {
        let lower = name.to_ascii_lowercase();
        lower.starts_with("model") && lower.ends_with(".onnx")
    })
}
fn discover_model_files(dir: &Path) -> AppResult<(PathBuf, PathBuf)> {
    if !dir.is_dir() {
        return Err(provider_error(PROVIDER_NAME, format!("未找到 SenseVoice 模型目录：{}，请先在设置中下载离线识别模型", dir.display())));
    }
    let entries = std::fs::read_dir(dir).map_err(|err| provider_error(PROVIDER_NAME, format!("无法读取 SenseVoice 模型目录 {}：{err}", dir.display())))?;
    let mut onnx: Vec<String> = entries.filter_map(|entry| entry.ok()).filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| { let lower = name.to_ascii_lowercase(); lower.starts_with("model") && lower.ends_with(".onnx") }).collect();
    onnx.sort();
    let model = onnx.iter().find(|name| name.to_ascii_lowercase().contains("int8")).or_else(|| onnx.first()).map(|name| dir.join(name));
    let tokens = dir.join("tokens.txt");
    let mut missing = Vec::new();
    if model.is_none() { missing.push("model*.onnx"); }
    if !tokens.is_file() { missing.push("tokens.txt"); }
    if !missing.is_empty() {
        return Err(provider_error(PROVIDER_NAME, format!("SenseVoice 模型目录 {} 缺少必要文件：{}（需要 model*.onnx、tokens.txt），请重新下载模型", dir.display(), missing.join("、"))));
    }
    Ok((model.expect("model 已检查存在"), tokens))
}
fn map_language(lang: &str) -> Option<String> {
    // SenseVoice 返回形如 `<|en|>` 的语言标记。
    let lower = lang.trim().trim_start_matches("<|").trim_end_matches("|>").to_ascii_lowercase();
    match lower.as_str() {
        "zh" | "zh/en" | "en/zh" => Some("zh-CN".into()),
        "en" | "ja" | "ko" => language::from_iso639_1(&lower).map(str::to_string),
        _ => None,
    }
}
pub struct SenseVoiceProvider { recognizer: Arc<OfflineRecognizer>, vad_model: PathBuf }
impl SenseVoiceProvider {
    pub fn load(cfg: &SherpaConfig) -> AppResult<Self> {
        let dir = crate::providers::expand_tilde(&cfg.model_dir);
        let (model, tokens) = discover_model_files(&dir)?;
        let vad_model = prepare_vad_model(&dir)?;
        let mut config = OfflineRecognizerConfig::default();
        config.model_config.sense_voice = OfflineSenseVoiceModelConfig {
            model: Some(model.to_string_lossy().into_owned()),
            language: Some("auto".into()),
            use_itn: true,
        };
        config.model_config.tokens = Some(tokens.to_string_lossy().into_owned());
        config.model_config.num_threads = cfg.num_threads.clamp(1, 16) as i32;
        config.model_config.provider = Some("cpu".into());
        let recognizer = OfflineRecognizer::create(&config).ok_or_else(|| provider_error(PROVIDER_NAME, format!("加载 SenseVoice 模型失败：{}", dir.display())))?;
        Ok(Self { recognizer: Arc::new(recognizer), vad_model })
    }
}
/// 把内嵌的 Silero VAD 模型写入模型目录（已存在且大小一致则跳过）。
fn prepare_vad_model(dir: &Path) -> AppResult<PathBuf> {
    let path = dir.join(VAD_MODEL_FILE);
    if std::fs::metadata(&path).map(|meta| meta.len() == VAD_MODEL_BYTES.len() as u64).unwrap_or(false) { return Ok(path); }
    std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&path, VAD_MODEL_BYTES))
        .map_err(|err| provider_error(PROVIDER_NAME, format!("写入语音检测模型失败（{}）：{err}", path.display())))?;
    Ok(path)
}
type DecodeOutcome = (String, Option<String>, u32);
type DecodeFn = Arc<dyn Fn(&[f32]) -> DecodeOutcome + Send + Sync>;
/// 同步解码一段 16k 单声道采样：返回整理后的文本、语言与耗时。
fn decode_samples(recognizer: &OfflineRecognizer, samples: &[f32]) -> DecodeOutcome {
    let started = Instant::now();
    let stream = recognizer.create_stream();
    if !samples.is_empty() { stream.accept_waveform(SAMPLE_RATE, samples); }
    recognizer.decode(&stream);
    let elapsed = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
    match stream.get_result() {
        Some(result) => (tidy_text(&result.text), map_language(&result.lang), elapsed),
        None => (String::new(), None, elapsed),
    }
}
#[async_trait]
impl AsrProvider for SenseVoiceProvider {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let AsrInput { wav, .. } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
        let recognizer = Arc::clone(&self.recognizer);
        let (text, lang, _) = tokio::task::spawn_blocking(move || decode_samples(&recognizer, &samples))
            .await
            .map_err(|err| provider_error(PROVIDER_NAME, format!("SenseVoice 识别任务异常终止：{err}")))?;
        Ok(AsrOutput { text, detected_language: lang })
    }
    fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> {
        Some(Arc::new(SenseVoiceStreamingRecognizer { recognizer: Arc::clone(&self.recognizer), vad_model: self.vad_model.clone() }))
    }
}
/// SenseVoice 非流式模型：用 Silero VAD 做端点检测（背景音乐/噪声下也能按真实停顿断句），
/// 段内按固定步长重解码当前缓冲得到实时 partial。
struct SenseVoiceStreamingRecognizer { recognizer: Arc<OfflineRecognizer>, vad_model: PathBuf }
impl StreamingRecognizer for SenseVoiceStreamingRecognizer {
    fn create_stream(&self) -> AppResult<Box<dyn StreamingStream + Send>> {
        self.create_stream_with_config(&StreamConfig::default())
    }
    fn create_stream_with_config(&self, config: &StreamConfig) -> AppResult<Box<dyn StreamingStream + Send>> {
        let vad = create_vad(&self.vad_model, config)?;
        let recognizer = Arc::clone(&self.recognizer);
        Ok(Box::new(SenseVoiceStream::with_vad(vad, config.clone(), Arc::new(move |samples| decode_samples(&recognizer, samples)))))
    }
}
/// VAD 输出的语音段：`start` 为段首在已输入音频中的采样下标。
struct VadSegment { samples: Vec<f32>, start: usize }
/// 语音活动检测抽象：真实实现封装 sherpa-onnx Silero VAD，单元测试用假实现。
trait SpeechVad: Send {
    fn accept(&mut self, samples: &[f32]);
    fn detected(&self) -> bool;
    fn pop_segment(&mut self) -> Option<VadSegment>;
    fn reset(&mut self);
}
struct SileroVad(VoiceActivityDetector);
impl SpeechVad for SileroVad {
    fn accept(&mut self, samples: &[f32]) { self.0.accept_waveform(samples); }
    fn detected(&self) -> bool { self.0.detected() }
    fn pop_segment(&mut self) -> Option<VadSegment> {
        let segment = self.0.front().map(|segment| VadSegment { samples: segment.samples().to_vec(), start: segment.start().max(0) as usize });
        if segment.is_some() { self.0.pop(); }
        segment
    }
    fn reset(&mut self) { self.0.reset(); self.0.clear(); }
}
fn create_vad(model: &Path, config: &StreamConfig) -> AppResult<Box<dyn SpeechVad + Send>> {
    let max_speech = (config.max_segment_ms as f32 / 1000.0).clamp(1.0, 30.0);
    let vad_config = VadModelConfig {
        silero_vad: SileroVadModelConfig {
            model: Some(model.to_string_lossy().into_owned()), threshold: VAD_THRESHOLD,
            min_silence_duration: (config.silence_ms as f32 / 1000.0).clamp(0.15, 2.0),
            min_speech_duration: VAD_MIN_SPEECH_SECS, window_size: VAD_WINDOW_SIZE, max_speech_duration: max_speech,
        },
        sample_rate: SAMPLE_RATE, num_threads: 1, provider: Some("cpu".into()), debug: false, ..Default::default()
    };
    // 缓冲区需容纳最长语音段及静音/预卷余量。
    let buffer_secs = (max_speech * 2.0).clamp(20.0, 60.0);
    VoiceActivityDetector::create(&vad_config, buffer_secs)
        .map(|vad| Box::new(SileroVad(vad)) as Box<dyn SpeechVad + Send>)
        .ok_or_else(|| provider_error(PROVIDER_NAME, format!("加载语音检测模型失败：{}", model.display())))
}
struct CompletedSegment { samples: Vec<f32>, text: String, lang: Option<String> }
struct SenseVoiceStream {
    vad: Box<dyn SpeechVad + Send>, threshold: f32, decode: DecodeFn,
    completed: VecDeque<CompletedSegment>,
    recent: Vec<f32>, current: Vec<f32>, speech_offset: usize,
    was_detected: bool, tail_resolved: bool, total_fed: usize,
    decoded_len: usize, decode_ms: u32, last_decode_ms: u32, max_segment_samples: usize,
    last_text: String, last_lang: Option<String>, endpoint_wait_ms: Option<u32>,
}
fn ms_to_samples(ms: u32) -> usize { (SAMPLE_RATE as usize * ms as usize / 1000).max(1) }
impl SenseVoiceStream {
    fn with_vad(vad: Box<dyn SpeechVad + Send>, config: StreamConfig, decode: DecodeFn) -> Self {
        let max_segment_ms = config.max_segment_ms.clamp(1000, 30_000);
        let max_segment_samples = ms_to_samples(max_segment_ms / FORCE_CUT_GRACE_DENOM * FORCE_CUT_GRACE_NUMER);
        Self {
            vad, threshold: config.threshold.max(0.001), decode, completed: VecDeque::new(),
            recent: Vec::new(), current: Vec::new(), speech_offset: 0, was_detected: false, tail_resolved: false, total_fed: 0,
            decoded_len: 0, decode_ms: 0, last_decode_ms: 0, max_segment_samples,
            last_text: String::new(), last_lang: None, endpoint_wait_ms: None,
        }
    }
    fn reset_segment(&mut self) {
        self.current.clear(); self.speech_offset = 0; self.decoded_len = 0; self.tail_resolved = false; self.last_text.clear(); self.last_lang = None; self.endpoint_wait_ms = None; self.last_decode_ms = 0;
    }
    fn decode_current(&mut self) {
        let len = self.current.len();
        let (text, lang, elapsed) = (self.decode)(&self.current[..len]);
        self.decode_ms = self.decode_ms.saturating_add(elapsed);
        self.last_decode_ms = elapsed;
        self.last_text = text; self.last_lang = lang; self.decoded_len = len;
    }
    /// 连续语音/音乐下 VAD 可能长时间不在停顿处切段：达到上限时由流自身收束，避免 partial 重解码无限变长拖垮消费循环。
    /// 重置 VAD 并清空预卷，后续音频从切点重新累积，不重复也不丢失。
    fn force_close_segment(&mut self) {
        let segment = std::mem::take(&mut self.current);
        let reuse = self.tail_resolved && self.decoded_len == segment.len();
        self.resolve_completed(segment, reuse);
        self.vad.reset();
        self.recent.clear();
        self.was_detected = false;
        self.total_fed = 0;
        self.reset_segment();
        self.endpoint_wait_ms = Some(0);
    }
    /// 新音频电平明显低于本段语音电平（仅追加了静音/背景声）时返回 true。
    fn is_quiet(&self, feed: &[f32]) -> bool {
        if self.decoded_len == 0 || feed.is_empty() { return false; }
        let start = self.speech_offset.min(self.decoded_len);
        let speech_level = rms(&self.current[start..self.decoded_len]);
        rms(feed) < (speech_level * 0.4).max(self.threshold)
    }
    fn resolve_completed(&mut self, segment: Vec<f32>, reuse: bool) {
        let (text, lang) = if reuse {
            (self.last_text.clone(), self.last_lang.clone())
        } else {
            let (text, lang, elapsed) = (self.decode)(&segment);
            self.decode_ms = self.decode_ms.saturating_add(elapsed);
            self.last_decode_ms = elapsed;
            (text, lang)
        };
        self.last_text = text.clone(); self.last_lang = lang.clone();
        self.completed.push_back(CompletedSegment { samples: segment, text, lang });
        self.current.clear(); self.speech_offset = 0; self.decoded_len = 0; self.tail_resolved = false;
    }
}
impl StreamingStream for SenseVoiceStream {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> {
        if samples.is_empty() { return Ok(()); }
        let was_detected = self.was_detected;
        self.vad.accept(samples);
        self.total_fed = self.total_fed.saturating_add(samples.len());
        self.recent.extend_from_slice(samples);
        let pre_roll = ms_to_samples(PRE_ROLL_MS);
        if self.recent.len() > pre_roll { self.recent.drain(..self.recent.len() - pre_roll); }
        let detected = self.vad.detected();
        if detected && !was_detected {
            // 语音开始：用预卷 + 当前块初始化段缓冲，保证段首完整；单块超过预卷时保留整块。
            self.current.clear();
            if samples.len() >= pre_roll {
                self.current.extend_from_slice(samples);
                self.speech_offset = 0;
            } else {
                self.current.extend_from_slice(&self.recent);
                self.speech_offset = self.recent.len().saturating_sub(samples.len());
            }
            self.decoded_len = 0; self.tail_resolved = false; self.last_text.clear(); self.last_lang = None;
        } else if was_detected {
            self.current.extend_from_slice(samples);
        }
        if detected && self.current.len() >= self.max_segment_samples {
            self.force_close_segment();
            return Ok(());
        }
        if detected {
            if self.tail_resolved {
                if !self.is_quiet(samples) { self.tail_resolved = false; }
            } else if self.decoded_len > 0 && self.current.len() > self.decoded_len && self.is_quiet(samples) {
                // 语音结束进入静音：提前解码完整语音，端点到达后直接复用，把最终解码藏进端点等待里。
                self.decode_current();
                self.tail_resolved = true;
            }
        }
        self.was_detected = detected;
        let mut emitted = false;
        while let Some(segment) = self.vad.pop_segment() {
            let reuse = self.tail_resolved && self.decoded_len > 0;
            // 尾随静音 = 语音段结束位置之后已输入的音频时长（即 VAD 判定端点所需的静音等待）。
            let end = segment.start.saturating_add(segment.samples.len()).min(self.total_fed);
            self.endpoint_wait_ms = Some(((self.total_fed - end) * 1000 / SAMPLE_RATE as usize) as u32);
            self.resolve_completed(segment.samples, reuse);
            emitted = true;
        }
        // 语音过短被 VAD 丢弃：清空段缓冲，避免残留音频。
        if !detected && was_detected && !emitted { self.reset_segment(); }
        Ok(())
    }
    fn partial(&mut self) -> AppResult<String> {
        if let Some(done) = self.completed.front() { return Ok(done.text.clone()); }
        if self.current.is_empty() { return Ok(self.last_text.clone()); }
        let first = ms_to_samples(FIRST_PARTIAL_MS);
        let ready = if self.decoded_len == 0 {
            self.current.len() >= first
        } else {
            let step = ms_to_samples(PARTIAL_STEP_MS.max(self.last_decode_ms.saturating_mul(PARTIAL_DECODE_GAP_FACTOR)));
            self.current.len() >= self.decoded_len + step
        };
        if ready && !self.tail_resolved { self.decode_current(); }
        Ok(self.last_text.clone())
    }
    fn is_endpoint(&self) -> bool { !self.completed.is_empty() }
    fn finish_segment(&mut self) -> AppResult<FinishedSegment> {
        let Some(done) = self.completed.pop_front() else {
            self.reset_segment();
            return Ok(FinishedSegment::default());
        };
        // 清空段状态与 partial 文本；语言保留到下一段解码前，供调用方在收束后读取。
        self.current.clear(); self.speech_offset = 0; self.decoded_len = 0; self.tail_resolved = false; self.last_text.clear();
        self.endpoint_wait_ms = None;
        Ok(FinishedSegment { text: done.text, samples: done.samples })
    }
    fn reset(&mut self) -> AppResult<()> {
        self.vad.reset();
        self.completed.clear(); self.recent.clear(); self.was_detected = false; self.total_fed = 0; self.decode_ms = 0;
        self.reset_segment();
        Ok(())
    }
    fn take_decode_ms(&mut self) -> u32 { std::mem::take(&mut self.decode_ms) }
    fn detected_language(&self) -> Option<String> {
        self.completed.front().and_then(|done| done.lang.clone()).or_else(|| self.last_lang.clone())
    }
    fn segment_duration_ms(&self) -> u32 { (self.current.len() * 1000 / SAMPLE_RATE as usize) as u32 }
    fn endpoint_wait_ms(&self) -> Option<u32> { self.endpoint_wait_ms }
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
        assert!(is_cjk('中') && is_cjk('、') && is_cjk('Ａ') && !is_cjk('a') && !is_cjk('1'));
    }
    #[test]
    fn looks_like_sense_voice_detects_offline_layout_only() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!looks_like_sense_voice(&dir.path().join("absent")));
        let streaming = dir.path().join("streaming");
        touch(&streaming.join("encoder-epoch-99.int8.onnx"), b"e");
        touch(&streaming.join("decoder-epoch-99.onnx"), b"d");
        touch(&streaming.join("joiner-epoch-99.int8.onnx"), b"j");
        touch(&streaming.join("tokens.txt"), b"tok");
        assert!(!looks_like_sense_voice(&streaming));
        let offline = dir.path().join("sense-voice");
        touch(&offline.join("MODEL.INT8.ONNX"), b"m");
        assert!(!looks_like_sense_voice(&offline));
        touch(&offline.join("tokens.txt"), b"tok");
        assert!(looks_like_sense_voice(&offline));
        let non_onnx = dir.path().join("other");
        touch(&non_onnx.join("model.int8.bin"), b"m");
        touch(&non_onnx.join("tokens.txt"), b"tok");
        assert!(!looks_like_sense_voice(&non_onnx));
    }
    #[test]
    fn discover_model_files_and_load_failure() {
        let dir = tempfile::tempdir().unwrap();
        let err = discover_model_files(&dir.path().join("absent")).unwrap_err().to_string();
        assert!(err.contains("未找到 SenseVoice 模型目录"));
        let empty = dir.path().join("empty"); std::fs::create_dir_all(&empty).unwrap();
        let err = discover_model_files(&empty).unwrap_err().to_string();
        assert!(err.contains("model*.onnx") && err.contains("tokens.txt"));
        let model = dir.path().join("sense-voice");
        touch(&model.join("model.onnx"), b"m32");
        touch(&model.join("model.int8.onnx"), b"m8");
        touch(&model.join("tokens.txt"), b"tok");
        let (onnx, tokens) = discover_model_files(&model).unwrap();
        assert_eq!((onnx.file_name().unwrap().to_str().unwrap(), tokens.file_name().unwrap().to_str().unwrap()), ("model.int8.onnx", "tokens.txt"));
        let cfg = SherpaConfig { model_dir: model.to_string_lossy().into_owned(), download_source: Default::default(), num_threads: 99 };
        let err = SenseVoiceProvider::load(&cfg).err().expect("invalid model files should fail");
        assert!(err.to_string().contains("加载 SenseVoice 模型失败"));
        let mut missing_cfg = cfg.clone(); missing_cfg.model_dir = dir.path().join("absent").to_string_lossy().into_owned();
        assert!(SenseVoiceProvider::load(&missing_cfg).is_err());
    }
    #[test]
    fn language_mapping_covers_supported_codes() {
        assert_eq!(map_language("<|zh|>"), Some("zh-CN".into()));
        assert_eq!(map_language("<|en|>"), Some("en".into()));
        assert_eq!(map_language("<|zh/en|>"), Some("zh-CN".into()));
        assert_eq!(map_language("JA"), Some("ja".into()));
        assert_eq!(map_language("<|ko|>"), Some("ko".into()));
        for lang in ["", "<|nospeech|>", "auto", "yue", "fr"] { assert_eq!(map_language(lang), None, "{lang}"); }
    }
    fn silence(ms: u32) -> Vec<f32> { vec![0.0; 16 * ms as usize] }
    fn tone(ms: u32) -> Vec<f32> { (0..16 * ms as usize).map(|i| (i as f32 * 0.17).sin() * 0.3).collect() }
    fn fake_decoder() -> DecodeFn { Arc::new(|samples: &[f32]| (format!("n={}", samples.len()), Some("zh-CN".into()), 7)) }
    fn decoded_len(text: &str) -> usize { text.strip_prefix("n=").and_then(|v| v.parse().ok()).expect("decoded text") }
    /// 简化能量 VAD：按 10ms 帧判断语音，尾随静音达到 silence_ms 后吐出裁剪后的语音段。
    struct FakeVad { threshold: f32, silence_ms: u32, min_speech_ms: u32, max_speech_ms: u32, speech: Vec<f32>, speech_ms: u32, silence_run_ms: u32, detected: bool, total_fed: usize, segment_start: usize, queued: VecDeque<VadSegment> }
    impl FakeVad {
        fn new(silence_ms: u32, max_speech_ms: u32) -> Self { Self { threshold: 0.05, silence_ms, min_speech_ms: 100, max_speech_ms, speech: Vec::new(), speech_ms: 0, silence_run_ms: 0, detected: false, total_fed: 0, segment_start: 0, queued: VecDeque::new() } }
        fn emit(&mut self) {
            if self.speech_ms >= self.min_speech_ms { self.queued.push_back(VadSegment { samples: std::mem::take(&mut self.speech), start: self.segment_start }); } else { self.speech.clear(); }
        }
        fn finish(&mut self) { self.emit(); self.speech_ms = 0; self.silence_run_ms = 0; self.detected = false; }
    }
    impl SpeechVad for FakeVad {
        fn accept(&mut self, samples: &[f32]) {
            for frame in samples.chunks(160) {
                let speech = rms(frame) >= self.threshold;
                if self.detected {
                    self.speech.extend_from_slice(frame);
                    if speech { self.speech_ms += 10; self.silence_run_ms = 0; } else { self.silence_run_ms += 10; }
                    self.total_fed += frame.len();
                    if self.silence_run_ms >= self.silence_ms {
                        let trim = ms_to_samples(self.silence_run_ms).min(self.speech.len());
                        let keep = self.speech.len() - trim; self.speech.truncate(keep);
                        self.finish();
                    } else if self.max_speech_ms > 0 && self.speech_ms >= self.max_speech_ms {
                        // 模拟 max_speech 切分：保持检测状态，后续音频继续累积下一段。
                        self.emit();
                        self.segment_start = self.total_fed;
                        self.speech_ms = 0; self.silence_run_ms = 0;
                    }
                } else {
                    self.total_fed += frame.len();
                    if speech {
                        self.detected = true; self.segment_start = self.total_fed - frame.len(); self.speech_ms = 10; self.silence_run_ms = 0; self.speech.extend_from_slice(frame);
                    }
                }
            }
        }
        fn detected(&self) -> bool { self.detected }
        fn pop_segment(&mut self) -> Option<VadSegment> { self.queued.pop_front() }
        fn reset(&mut self) { self.speech.clear(); self.speech_ms = 0; self.silence_run_ms = 0; self.detected = false; self.total_fed = 0; self.segment_start = 0; self.queued.clear(); }
    }
    fn stream(silence_ms: u32, max_segment_ms: u32) -> SenseVoiceStream {
        SenseVoiceStream::with_vad(Box::new(FakeVad::new(silence_ms, max_segment_ms)), StreamConfig { silence_ms, max_segment_ms, threshold: 0.012 }, fake_decoder())
    }
    #[test]
    fn streaming_partial_endpoint_language_and_decode_ms() {
        let mut stream = stream(300, 5000);
        stream.accept_samples(&silence(200)).unwrap();
        assert_eq!(stream.partial().unwrap(), "");
        assert!(!stream.is_endpoint() && stream.detected_language().is_none());
        // 语音开始后缓冲达到 300ms（含预卷）首次出字，之后每 400ms 新音频刷新一次。
        stream.accept_samples(&tone(100)).unwrap();
        let first = stream.partial().unwrap();
        assert_eq!(decoded_len(&first), 4800);
        assert_eq!(stream.detected_language().as_deref(), Some("zh-CN"));
        stream.accept_samples(&tone(200)).unwrap();
        assert_eq!(stream.partial().unwrap(), first, "不足步长不应重复解码");
        stream.accept_samples(&tone(200)).unwrap();
        let longer = stream.partial().unwrap();
        assert!(decoded_len(&longer) > decoded_len(&first));
        assert!(!stream.is_endpoint());
        // 尾随静音达到 silence_ms 才触发端点；首个静音块提前解码完整语音，端点到达后直接复用。
        stream.accept_samples(&silence(100)).unwrap();
        let tail = stream.partial().unwrap();
        assert_eq!(decoded_len(&tail), 12_800);
        assert!(!stream.is_endpoint());
        stream.accept_samples(&silence(250)).unwrap();
        assert!(stream.is_endpoint());
        let completed = stream.partial().unwrap();
        assert_eq!(completed, tail, "端点收束复用静音前解码的结果");
        assert_eq!(stream.endpoint_wait_ms(), Some(350), "尾随静音 = 端点缓冲中预卷与语音之后的音频");
        let finished = stream.finish_segment().unwrap();
        assert_eq!((finished.text.as_str(), finished.samples.len()), (completed.as_str(), 8000), "完成段音频为 VAD 裁剪后的语音");
        assert_eq!(stream.detected_language().as_deref(), Some("zh-CN"), "收束后仍可读取本段语言");
        assert_eq!(stream.partial().unwrap(), "", "下一段从空白开始");
        assert!(!stream.is_endpoint());
        assert_eq!(stream.take_decode_ms(), 21, "首次 + 刷新 + 静音尾各解码一次，端点复用缓存");
        assert_eq!(stream.take_decode_ms(), 0);
        // 下一段语音重新出字（预卷 600ms + 300ms 语音）
        stream.accept_samples(&tone(300)).unwrap();
        assert_eq!(decoded_len(&stream.partial().unwrap()), 9600);
    }
    #[test]
    fn streaming_respects_max_segment_and_reset() {
        let mut stream = stream(450, 1000);
        stream.accept_samples(&silence(200)).unwrap();
        for _ in 0..12 {
            stream.accept_samples(&tone(100)).unwrap();
            if stream.is_endpoint() { break; }
        }
        assert!(stream.is_endpoint(), "连续语音达到 max_segment_ms 应自动切段");
        let finished = stream.finish_segment().unwrap();
        assert!(finished.text.starts_with("n=") && finished.samples.len() >= 16_000);
        assert!(!stream.is_endpoint());
        stream.accept_samples(&tone(300)).unwrap();
        assert!(!stream.partial().unwrap().is_empty());
        stream.reset().unwrap();
        assert_eq!((stream.partial().unwrap(), stream.is_endpoint(), stream.detected_language(), stream.take_decode_ms()), (String::new(), false, None, 0));
    }
    #[test]
    fn streaming_force_cuts_endless_speech_without_duplicating_audio() {
        // VAD 自身永不切段（无静音且 max_speech 关闭）：由流按 maxSegmentMs × 1.5 强制收束，避免段无限增长。
        let mut stream = SenseVoiceStream::with_vad(
            Box::new(FakeVad::new(450, 0)),
            StreamConfig { silence_ms: 450, max_segment_ms: 1000, threshold: 0.012 },
            fake_decoder(),
        );
        let mut chunks = 0;
        for _ in 0..30 {
            stream.accept_samples(&tone(100)).unwrap();
            chunks += 1;
            if stream.is_endpoint() { break; }
        }
        assert_eq!(chunks, 15, "1000ms 最长分段的强制上限为 1500ms");
        assert_eq!(stream.endpoint_wait_ms(), Some(0));
        let first = stream.finish_segment().unwrap();
        assert_eq!((first.samples.len(), first.text.as_str()), (24_000, "n=24000"));
        // 强制切段后 VAD 与预卷都从切点重新开始：下一段只包含切点之后的音频，不重复也不夹带旧段。
        stream.accept_samples(&tone(100)).unwrap();
        stream.accept_samples(&tone(100)).unwrap();
        stream.accept_samples(&tone(100)).unwrap();
        assert_eq!(decoded_len(&stream.partial().unwrap()), 4_800);
        stream.accept_samples(&silence(200)).unwrap();
        stream.accept_samples(&silence(250)).unwrap();
        assert!(stream.is_endpoint());
        let second = stream.finish_segment().unwrap();
        assert_eq!(second.samples.len(), 4_800, "下一段仅含切点之后的 300ms 语音，无重叠");
    }
    #[test]
    fn streaming_throttles_partial_decodes_to_stay_below_realtime() {
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = Arc::clone(&calls);
        let decode: DecodeFn = Arc::new(move |samples: &[f32]| {
            counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            (format!("n={}", samples.len()), Some("zh-CN".into()), 200)
        });
        // 慢解码（每次 200ms）：partial 间隔拉长到 ≥600ms，2000ms 音频只重解码 3 次（300/900/1500ms），占空比 30%。
        let mut stream = SenseVoiceStream::with_vad(
            Box::new(FakeVad::new(450, 0)),
            StreamConfig { silence_ms: 450, max_segment_ms: 10_000, threshold: 0.012 },
            decode,
        );
        let mut decoded = Vec::new();
        for _ in 0..20 {
            stream.accept_samples(&tone(100)).unwrap();
            let text = stream.partial().unwrap();
            decoded.push(if text.is_empty() { 0 } else { decoded_len(&text) });
        }
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 3);
        assert_eq!((decoded[2], decoded[8], decoded[14], decoded[19]), (4_800, 14_400, 24_000, 24_000));
        assert_eq!(stream.take_decode_ms(), 600);
    }
}
