//! sherpa-onnx 本地语音识别：X-ASR-zh-en 离线 Zipformer transducer（伪流式增量解码）与 Qwen3-ASR 0.6B/1.7B 高精度离线模型（16 kHz 单声道）。
use crate::audio::pcm;
use crate::domain::error::AppResult;
use crate::domain::settings::SherpaConfig;
use crate::domain::text::is_split_punctuation;
use crate::providers::pseudo_streaming::{can_decode, DecodedSegment, PseudoDecoder, PseudoStream, TimedPiece};
use crate::providers::{provider_error, AsrInput, AsrOutput, AsrProvider, StreamConfig, StreamingRecognizer, StreamingStream};
use async_trait::async_trait;
use sherpa_onnx::{OfflineQwen3ASRModelConfig, OfflineRecognizer, OfflineRecognizerConfig, OfflineTransducerModelConfig};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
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
    /// 加载本地模型：Qwen3-ASR 与 X-ASR-zh-en 都是离线模型，均在 CPU 上运行（sherpa-onnx 在 Windows 上无 Vulkan 执行提供器）；X-ASR-zh-en 额外提供伪流式增量解码。
    pub fn load(cfg: &SherpaConfig) -> AppResult<Self> {
        let dir = crate::providers::expand_tilde(&cfg.model_dir);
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
            config.model_config.provider = Some("cpu".into());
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
        config.model_config.provider = Some("cpu".into());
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
/// X-ASR-zh-en 离线模型的伪流式解码器：整段解码后提供带时间戳的 token 与标点前缀文本，分段/自动分段由 [`PseudoStream`] 统一实现。
struct XAsrPseudoDecoder { recognizer: Arc<OfflineRecognizer>, pcm: Mutex<Vec<f32>>, last_text: Mutex<String> }
impl PseudoDecoder for XAsrPseudoDecoder {
    fn decode(&self, samples: &[f32], _final_pass: bool) -> DecodedSegment {
        let started = Instant::now();
        let mut pcm = self.pcm.lock().unwrap();
        let stream = self.recognizer.create_stream();
        quantize_into(samples, &mut pcm);
        stream.accept_waveform(SAMPLE_RATE, pcm.as_slice());
        self.recognizer.decode(&stream);
        let elapsed_ms = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
        let Some(result) = stream.get_result() else { return DecodedSegment::empty(elapsed_ms); };
        let text = tidy_text(&result.text);
        if !text.is_empty() { *self.last_text.lock().unwrap() = text.clone(); }
        let timestamps = result.timestamps.unwrap_or_default();
        let mut pieces = Vec::with_capacity(result.tokens.len());
        let mut prefixes = Vec::with_capacity(result.tokens.len());
        let mut raw = String::new();
        for (index, token) in result.tokens.iter().enumerate() {
            raw.push_str(token);
            let candidate = index + 1 < result.tokens.len() && token.trim().chars().last().is_some_and(is_split_punctuation);
            pieces.push(TimedPiece { text: token.clone(), start: timestamps.get(index).copied().unwrap_or(0.0), end: None });
            prefixes.push(candidate.then(|| tidy_text(&raw)));
        }
        DecodedSegment { text, pieces, prefixes, elapsed_ms }
    }
    fn detected_language(&self, partial_text: &str) -> Option<String> {
        if partial_text.trim().is_empty() { detect_language(&self.last_text.lock().unwrap()) } else { detect_language(partial_text) }
    }
}
struct OfflineXAsrStreamingRecognizer { recognizer: Arc<OfflineRecognizer> }
impl StreamingRecognizer for OfflineXAsrStreamingRecognizer {
    fn create_stream(&self) -> AppResult<Box<dyn StreamingStream + Send>> { self.create_stream_with_config(&StreamConfig::default()) }
    fn create_stream_with_config(&self, config: &StreamConfig) -> AppResult<Box<dyn StreamingStream + Send>> {
        let decoder = Arc::new(XAsrPseudoDecoder { recognizer: Arc::clone(&self.recognizer), pcm: Mutex::new(Vec::new()), last_text: Mutex::new(String::new()) });
        Ok(Box::new(PseudoStream::new(decoder, config)))
    }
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
        let cfg = SherpaConfig { model_dir: legacy.to_string_lossy().into_owned(), download_source: Default::default(), num_threads: 99 };
        let err = SherpaProvider::load(&cfg).err().expect("legacy streaming dir should be rejected");
        assert!(err.to_string().contains("未找到可用的本地识别模型"));
        let mut missing_cfg = cfg.clone(); missing_cfg.model_dir = dir.path().join("absent").to_string_lossy().into_owned();
        assert!(SherpaProvider::load(&missing_cfg).is_err());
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
