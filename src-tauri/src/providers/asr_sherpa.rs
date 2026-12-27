//! sherpa-onnx 流式语音识别（X-ASR Zipformer transducer，中英双语带标点，16 kHz 单声道）。
use crate::audio::pcm;
use crate::domain::error::AppResult;
use crate::domain::settings::SherpaConfig;
use crate::providers::{provider_error, AsrInput, AsrOutput, AsrProvider, FinishedSegment, StreamConfig, StreamingRecognizer, StreamingStream};
use async_trait::async_trait;
use sherpa_onnx::{OnlineRecognizer, OnlineRecognizerConfig, OnlineStream, OnlineTransducerModelConfig};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
const PROVIDER_NAME: &str = "sherpa";
const SAMPLE_RATE: i32 = 16_000;
/// 整段转写时在音频末尾补的静音：识别器按 chunk 步进解码，尾部不足一个 chunk 的帧不会被处理，补静音把最后一句推入可解码范围。
const TAIL_PADDING_MS: u32 = 600;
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
/// 判断模型目录是否为流式 Zipformer transducer（encoder/decoder/joiner + tokens.txt）。
pub(crate) fn looks_like_streaming(dir: &Path) -> bool {
    if !dir.join("tokens.txt").is_file() { return false; }
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    let names: Vec<String> = entries.filter_map(|e| e.ok()).filter_map(|e| e.file_name().into_string().ok()).map(|name| name.to_ascii_lowercase()).collect();
    ["encoder", "decoder", "joiner"].iter().all(|prefix| names.iter().any(|name| name.starts_with(prefix) && name.ends_with(".onnx")))
}
fn discover_model_files(dir: &Path) -> AppResult<(PathBuf, PathBuf, PathBuf, PathBuf)> {
    if !dir.is_dir() {
        return Err(provider_error(PROVIDER_NAME, format!("未找到 Sherpa 模型目录：{}，请先在设置中下载流式识别模型", dir.display())));
    }
    let entries = std::fs::read_dir(dir).map_err(|err| provider_error(PROVIDER_NAME, format!("无法读取 Sherpa 模型目录 {}：{err}", dir.display())))?;
    let mut onnx: Vec<String> = entries.filter_map(|e| e.ok()).filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| name.to_ascii_lowercase().ends_with(".onnx")).collect();
    onnx.sort();
    let pick = |prefix: &str, prefer_int8: bool| -> Option<PathBuf> {
        let candidates: Vec<&String> = onnx.iter().filter(|name| name.to_ascii_lowercase().starts_with(prefix)).collect();
        let is_int8 = |name: &str| name.to_ascii_lowercase().contains("int8");
        let chosen = if prefer_int8 { candidates.iter().find(|n| is_int8(n)).or_else(|| candidates.first()) }
            else { candidates.iter().find(|n| !is_int8(n)).or_else(|| candidates.first()) }?;
        Some(dir.join(chosen))
    };
    let (encoder, decoder, joiner) = (pick("encoder", true), pick("decoder", false), pick("joiner", true));
    let tokens = dir.join("tokens.txt");
    let mut missing = Vec::new();
    if encoder.is_none() { missing.push("encoder*.onnx"); }
    if decoder.is_none() { missing.push("decoder*.onnx"); }
    if joiner.is_none() { missing.push("joiner*.onnx"); }
    if !tokens.is_file() { missing.push("tokens.txt"); }
    if !missing.is_empty() {
        return Err(provider_error(PROVIDER_NAME, format!("Sherpa 模型目录 {} 缺少必要文件：{}（需要 encoder*.onnx、decoder*.onnx、joiner*.onnx、tokens.txt），请重新下载模型", dir.display(), missing.join("、"))));
    }
    Ok((encoder.expect("encoder 已检查存在"), decoder.expect("decoder 已检查存在"), joiner.expect("joiner 已检查存在"), tokens))
}
fn detect_language(text: &str) -> Option<String> {
    let (mut cjk, mut ascii_letters) = (0usize, 0usize);
    for ch in text.chars() {
        if matches!(ch as u32, 0x3400..=0x9FFF | 0xF900..=0xFAFF) { cjk += 1; } else if ch.is_ascii_alphabetic() { ascii_letters += 1; }
    }
    if cjk > 0 && cjk * 2 >= ascii_letters { Some("zh-CN".into()) }
    else if ascii_letters > 0 { Some("en".into()) }
    else { None }
}
fn ms_to_samples(ms: u32) -> usize { (SAMPLE_RATE as usize * ms as usize / 1000).max(1) }
/// sherpa 接口需要 f32 波形：先量化到 i16 再还原，保证与 16bit 训练输入一致。
fn quantize_into(samples: &[f32], out: &mut Vec<f32>) {
    out.clear();
    out.extend(samples.iter().map(|&s| ((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16) as f32 / 32_768.0));
}
pub struct SherpaProvider { recognizer: Arc<OnlineRecognizer> }
impl SherpaProvider {
    /// 按音频分段参数配置端点规则：有声后静音达到 silence_ms 收束；无声时同样的静音阈值复位空流；连续语音达到 max_segment_ms 强制切段。
    pub fn load(cfg: &SherpaConfig, stream: &StreamConfig) -> AppResult<Self> {
        let dir = crate::providers::expand_tilde(&cfg.model_dir);
        let (encoder, decoder, joiner, tokens) = discover_model_files(&dir)?;
        let mut config = OnlineRecognizerConfig::default();
        config.model_config.transducer = OnlineTransducerModelConfig {
            encoder: Some(encoder.to_string_lossy().into_owned()),
            decoder: Some(decoder.to_string_lossy().into_owned()),
            joiner: Some(joiner.to_string_lossy().into_owned()),
        };
        config.model_config.tokens = Some(tokens.to_string_lossy().into_owned());
        config.model_config.num_threads = cfg.num_threads.clamp(1, 16) as i32;
        config.model_config.provider = Some("cpu".into());
        config.decoding_method = Some("greedy_search".into());
        config.enable_endpoint = true;
        let silence = (stream.silence_ms as f32 / 1000.0).clamp(0.15, 3.0);
        config.rule1_min_trailing_silence = silence;
        config.rule2_min_trailing_silence = silence;
        config.rule3_min_utterance_length = (stream.max_segment_ms as f32 / 1000.0).clamp(1.0, 15.0);
        let recognizer = OnlineRecognizer::create(&config).ok_or_else(|| provider_error(PROVIDER_NAME, format!("加载 Sherpa 模型失败：{}", dir.display())))?;
        Ok(Self { recognizer: Arc::new(recognizer) })
    }
}
#[async_trait]
impl AsrProvider for SherpaProvider {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let AsrInput { wav, .. } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
        let recognizer = Arc::clone(&self.recognizer);
        let (text, detected_language) = tokio::task::spawn_blocking(move || -> AppResult<(String, Option<String>)> {
            let stream = recognizer.create_stream();
            let mut pcm = Vec::with_capacity(samples.len() + ms_to_samples(TAIL_PADDING_MS));
            quantize_into(&samples, &mut pcm);
            pcm.resize(pcm.len() + ms_to_samples(TAIL_PADDING_MS), 0.0);
            stream.accept_waveform(SAMPLE_RATE, &pcm);
            stream.input_finished();
            while recognizer.is_ready(&stream) { recognizer.decode(&stream); }
            let text = recognizer.get_result(&stream).map(|r| tidy_text(&r.text)).unwrap_or_default();
            let detected_language = detect_language(&text);
            Ok((text, detected_language))
        })
        .await
        .map_err(|err| provider_error(PROVIDER_NAME, format!("Sherpa 识别任务异常终止：{err}")))??;
        Ok(AsrOutput { text, detected_language })
    }
    fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> { Some(Arc::new(SherpaStreamingRecognizer { recognizer: Arc::clone(&self.recognizer) })) }
}
struct SherpaStreamingRecognizer { recognizer: Arc<OnlineRecognizer> }
impl StreamingRecognizer for SherpaStreamingRecognizer {
    fn create_stream(&self) -> AppResult<Box<dyn StreamingStream + Send>> { Ok(Box::new(SherpaStream::new(Arc::clone(&self.recognizer)))) }
}
struct SherpaStream { recognizer: Arc<OnlineRecognizer>, stream: OnlineStream, samples: Vec<f32>, pcm: Vec<f32>, decode_ms: u32 }
impl SherpaStream {
    fn new(recognizer: Arc<OnlineRecognizer>) -> Self {
        let stream = recognizer.create_stream();
        Self { recognizer, stream, samples: Vec::new(), pcm: Vec::new(), decode_ms: 0 }
    }
    fn decode_ready(&mut self) {
        if !self.recognizer.is_ready(&self.stream) { return; }
        let start = Instant::now();
        while self.recognizer.is_ready(&self.stream) { self.recognizer.decode(&self.stream); }
        let elapsed = u32::try_from(start.elapsed().as_millis()).unwrap_or(u32::MAX);
        self.decode_ms = self.decode_ms.saturating_add(elapsed);
    }
    fn current_text(&self) -> String { self.recognizer.get_result(&self.stream).map(|r| tidy_text(&r.text)).unwrap_or_default() }
}
impl StreamingStream for SherpaStream {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> {
        if samples.is_empty() { return Ok(()); }
        quantize_into(samples, &mut self.pcm);
        self.stream.accept_waveform(SAMPLE_RATE, &self.pcm);
        self.samples.extend_from_slice(samples);
        Ok(())
    }
    /// 解码已就绪的 chunk 并返回当前 partial；端点判定依赖本次解码，调用方需先调用本方法再读 `is_endpoint`。
    fn partial(&mut self) -> AppResult<String> { self.decode_ready(); Ok(self.current_text()) }
    fn is_endpoint(&self) -> bool { self.recognizer.is_endpoint(&self.stream) }
    fn finish_segment(&mut self) -> AppResult<FinishedSegment> {
        self.decode_ready();
        let text = self.current_text();
        self.recognizer.reset(&self.stream);
        Ok(FinishedSegment { text, samples: std::mem::take(&mut self.samples) })
    }
    fn reset(&mut self) -> AppResult<()> { self.recognizer.reset(&self.stream); self.samples.clear(); Ok(()) }
    fn take_decode_ms(&mut self) -> u32 { std::mem::take(&mut self.decode_ms) }
    fn detected_language(&self) -> Option<String> { detect_language(&self.current_text()) }
    fn segment_duration_ms(&self) -> u32 { (self.samples.len() * 1000 / SAMPLE_RATE as usize) as u32 }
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
    fn discover_model_files_picks_preferred_variants_and_reports_missing() {
        let dir = tempfile::tempdir().unwrap();
        let missing = discover_model_files(&dir.path().join("nope")).unwrap_err();
        assert!(missing.to_string().contains("未找到 Sherpa 模型目录"));
        let file_as_dir = dir.path().join("file"); touch(&file_as_dir, b"x");
        assert!(discover_model_files(&file_as_dir).unwrap_err().to_string().contains("未找到 Sherpa 模型目录"));
        let empty = dir.path().join("empty"); std::fs::create_dir_all(&empty).unwrap();
        let err = discover_model_files(&empty).unwrap_err().to_string();
        assert!(err.contains("encoder*.onnx") && err.contains("decoder*.onnx") && err.contains("joiner*.onnx") && err.contains("tokens.txt"));
        // 标准目录：encoder/joiner 优先 int8，decoder 优先非 int8（X-ASR 布局：encoder.int8.onnx / decoder.onnx / joiner.int8.onnx）
        let model = dir.path().join("model");
        touch(&model.join("encoder.int8.onnx"), b"e8");
        touch(&model.join("encoder.onnx"), b"e32");
        touch(&model.join("decoder.onnx"), b"d32");
        touch(&model.join("joiner.int8.onnx"), b"j8");
        touch(&model.join("tokens.txt"), b"tok");
        touch(&model.join("README.md"), b"ignore");
        let (encoder, decoder, joiner, tokens) = discover_model_files(&model).unwrap();
        assert_eq!((encoder.file_name().unwrap().to_str().unwrap(), decoder.file_name().unwrap().to_str().unwrap(), joiner.file_name().unwrap().to_str().unwrap(), tokens.file_name().unwrap().to_str().unwrap()), ("encoder.int8.onnx", "decoder.onnx", "joiner.int8.onnx", "tokens.txt"));
        assert!(looks_like_streaming(&model));
        let offline = dir.path().join("offline"); touch(&offline.join("model.int8.onnx"), b"m"); touch(&offline.join("tokens.txt"), b"tok");
        assert!(!looks_like_streaming(&offline) && !looks_like_streaming(&dir.path().join("absent")));
        // 仅有非 int8 encoder 与 int8 decoder 时回退
        let fallback = dir.path().join("fallback");
        touch(&fallback.join("encoder.onnx"), b"e");
        touch(&fallback.join("decoder.int8.onnx"), b"d");
        touch(&fallback.join("joiner.onnx"), b"j");
        touch(&fallback.join("tokens.txt"), b"tok");
        let (encoder, decoder, joiner, _) = discover_model_files(&fallback).unwrap();
        assert_eq!((encoder.file_name().unwrap().to_str().unwrap(), decoder.file_name().unwrap().to_str().unwrap(), joiner.file_name().unwrap().to_str().unwrap()), ("encoder.onnx", "decoder.int8.onnx", "joiner.onnx"));
        // 加载失败：文件无效时 OnlineRecognizer::create 返回 None
        let cfg = SherpaConfig { model_dir: model.to_string_lossy().into_owned(), download_source: Default::default(), num_threads: 99 };
        let err = SherpaProvider::load(&cfg, &StreamConfig::default()).err().expect("invalid model files should fail");
        assert!(err.to_string().contains("加载 Sherpa 模型失败"));
        let mut missing_cfg = cfg.clone(); missing_cfg.model_dir = dir.path().join("absent").to_string_lossy().into_owned();
        assert!(SherpaProvider::load(&missing_cfg, &StreamConfig::default()).is_err());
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
