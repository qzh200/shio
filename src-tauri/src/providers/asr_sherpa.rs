//! sherpa-onnx 流式语音识别（Zipformer transducer，16 kHz 单声道）。
use crate::audio::pcm;
use crate::domain::error::AppResult;
use crate::domain::settings::SherpaConfig;
use crate::providers::{provider_error, AsrInput, AsrOutput, AsrProvider, StreamingRecognizer, StreamingStream};
use async_trait::async_trait;
use sherpa_onnx::{OnlineRecognizer, OnlineRecognizerConfig, OnlineStream, OnlineTransducerModelConfig};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
const PROVIDER_NAME: &str = "sherpa";
const SAMPLE_RATE: i32 = 16_000;
const HOTWORDS_MAX_TERMS: usize = 40;
const HOTWORDS_MAX_CHARS: usize = 600;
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
/// 把术语表整理成 sherpa 单流热词字符串（以 `/` 分隔，C++ 侧替换为换行），限制条数与总长度。
pub(crate) fn format_hotwords(glossary: &str) -> Option<String> {
    let mut seen = std::collections::HashSet::new();
    let mut terms: Vec<&str> = Vec::new();
    let mut chars = 0usize;
    for line in crate::providers::glossary_lines(glossary) {
        let term = line.split('=').next().unwrap_or("").trim();
        if term.is_empty() || term.contains('/') || !seen.insert(term) { continue; }
        if terms.len() >= HOTWORDS_MAX_TERMS { break; }
        let sep = usize::from(!terms.is_empty());
        let term_chars = term.chars().count();
        if chars + sep + term_chars > HOTWORDS_MAX_CHARS { break; }
        chars += sep + term_chars;
        terms.push(term);
    }
    (!terms.is_empty()).then(|| terms.join("/"))
}
/// 判断模型目录是否为流式 Zipformer（encoder/decoder/joiner + tokens.txt）。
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
pub struct SherpaProvider { recognizer: Arc<OnlineRecognizer>, hotwords_enabled: bool }
impl SherpaProvider {
    pub fn load(cfg: &SherpaConfig) -> AppResult<Self> {
        let dir = crate::providers::expand_tilde(&cfg.model_dir);
        let (encoder, decoder, joiner, tokens) = discover_model_files(&dir)?;
        let mut config = OnlineRecognizerConfig::default();
        config.model_config.transducer = OnlineTransducerModelConfig {
            encoder: Some(encoder.to_string_lossy().into_owned()),
            decoder: Some(decoder.to_string_lossy().into_owned()),
            joiner: Some(joiner.to_string_lossy().into_owned()),
        };
        config.model_config.tokens = Some(tokens.to_string_lossy().into_owned());
        config.model_config.num_threads = cfg.num_threads.clamp(1, 16) as i32; config.model_config.provider = Some("cpu".into());
        let bpe_vocab = dir.join("bpe.vocab");
        let hotwords_enabled = bpe_vocab.is_file();
        if hotwords_enabled {
            config.decoding_method = Some("modified_beam_search".into());
            config.max_active_paths = 4;
            config.hotwords_score = 1.5;
            config.model_config.modeling_unit = Some("cjkchar+bpe".into());
            config.model_config.bpe_vocab = Some(bpe_vocab.to_string_lossy().into_owned());
        } else {
            config.decoding_method = Some("greedy_search".into());
        }
        config.enable_endpoint = true;
        config.rule1_min_trailing_silence = 1.0; config.rule2_min_trailing_silence = 0.7; config.rule3_min_utterance_length = 10.0;
        let recognizer = OnlineRecognizer::create(&config).ok_or_else(|| provider_error(PROVIDER_NAME, format!("加载 Sherpa 模型失败：{}", dir.display())))?;
        Ok(Self { recognizer: Arc::new(recognizer), hotwords_enabled })
    }
}
#[async_trait]
impl AsrProvider for SherpaProvider {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let AsrInput { wav, prompt, .. } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
        let recognizer = Arc::clone(&self.recognizer);
        let hotwords = self.hotwords_enabled.then(|| format_hotwords(prompt.as_deref().unwrap_or(""))).flatten();
        let text = tokio::task::spawn_blocking(move || -> AppResult<String> {
            let stream = match hotwords.as_deref() {
                Some(hw) => recognizer.create_stream_with_hotwords(hw),
                None => recognizer.create_stream(),
            };
            if !samples.is_empty() { stream.accept_waveform(SAMPLE_RATE, &samples); }
            stream.input_finished();
            while recognizer.is_ready(&stream) { recognizer.decode(&stream); }
            Ok(recognizer.get_result(&stream).map(|r| tidy_text(&r.text)).unwrap_or_default())
        })
        .await
        .map_err(|err| provider_error(PROVIDER_NAME, format!("Sherpa 识别任务异常终止：{err}")))??;
        Ok(AsrOutput { text, detected_language: None })
    }
    fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> {
        Some(Arc::new(SherpaStreamingRecognizer { recognizer: Arc::clone(&self.recognizer), hotwords_enabled: self.hotwords_enabled }))
    }
}
struct SherpaStreamingRecognizer { recognizer: Arc<OnlineRecognizer>, hotwords_enabled: bool }
impl SherpaStreamingRecognizer {
    fn open(&self, hotwords: Option<&str>) -> Box<dyn StreamingStream + Send> {
        let stream = match (self.hotwords_enabled, hotwords) {
            (true, Some(hw)) => self.recognizer.create_stream_with_hotwords(hw),
            _ => self.recognizer.create_stream(),
        };
        Box::new(SherpaStream { recognizer: Arc::clone(&self.recognizer), stream, samples: Vec::new(), decode_ms: 0, last_text: String::new() })
    }
}
impl StreamingRecognizer for SherpaStreamingRecognizer {
    fn create_stream(&self) -> AppResult<Box<dyn StreamingStream + Send>> { Ok(self.open(None)) }
    fn create_stream_with_hotwords(&self, glossary: Option<&str>) -> AppResult<Box<dyn StreamingStream + Send>> {
        let hotwords = self.hotwords_enabled.then(|| format_hotwords(glossary.unwrap_or(""))).flatten();
        Ok(self.open(hotwords.as_deref()))
    }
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
struct SherpaStream { recognizer: Arc<OnlineRecognizer>, stream: OnlineStream, samples: Vec<f32>, decode_ms: u32, last_text: String }
impl SherpaStream {
    fn decode_ready(&mut self) {
        if !self.recognizer.is_ready(&self.stream) { return; }
        let start = Instant::now();
        while self.recognizer.is_ready(&self.stream) { self.recognizer.decode(&self.stream); }
        let elapsed = u32::try_from(start.elapsed().as_millis()).unwrap_or(u32::MAX);
        self.decode_ms = self.decode_ms.saturating_add(elapsed);
    }
    fn current_text(&self) -> String { self.recognizer.get_result(&self.stream).map(|r| tidy_text(&r.text)).unwrap_or_default() }
    /// 刷新缓存文本；`reset` 会清空识别结果，语言检测必须在收束前基于缓存文本完成。
    fn refresh_text(&mut self) -> String { let text = self.current_text(); self.last_text = text.clone(); text }
}
impl StreamingStream for SherpaStream {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> {
        if samples.is_empty() { return Ok(()); }
        // sherpa 接口需要 f32 波形：先量化到 i16 再还原，保证与 16bit 训练输入一致。
        let pcm: Vec<f32> = samples.iter().map(|&s| ((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16) as f32 / 32_768.0).collect();
        self.stream.accept_waveform(SAMPLE_RATE, &pcm);
        self.samples.extend_from_slice(samples);
        Ok(())
    }
    fn partial(&mut self) -> AppResult<String> { self.decode_ready(); Ok(self.refresh_text()) }
    fn is_endpoint(&self) -> bool { self.recognizer.is_endpoint(&self.stream) }
    fn finish_segment(&mut self) -> AppResult<crate::providers::FinishedSegment> {
        self.decode_ready();
        let text = self.refresh_text();
        self.recognizer.reset(&self.stream);
        Ok(crate::providers::FinishedSegment { text, samples: std::mem::take(&mut self.samples) })
    }
    fn reset(&mut self) -> AppResult<()> { self.recognizer.reset(&self.stream); self.samples.clear(); self.last_text.clear(); Ok(()) }
    fn take_decode_ms(&mut self) -> u32 { std::mem::take(&mut self.decode_ms) }
    fn detected_language(&self) -> Option<String> { detect_language(&self.last_text) }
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
        assert!(is_cjk('中') && is_cjk('、') && is_cjk('Ａ') && !is_cjk('a') && !is_cjk('1'));
    }
    #[test]
    fn hotwords_format_terms_dedupe_and_cap() {
        assert_eq!(format_hotwords(""), None);
        assert_eq!(format_hotwords("  \n = 译 \n"), None);
        assert_eq!(format_hotwords("Shio = 汐\n\n OpenAI = OpenAI \nShio = 汐\n"), Some("Shio/OpenAI".into()));
        assert_eq!(format_hotwords("a/b = c\ngood = ok"), Some("good".into()));
        let many = (0..60).map(|i| format!("term{i} = t")).collect::<Vec<_>>().join("\n");
        assert_eq!(format_hotwords(&many).unwrap().split('/').count(), HOTWORDS_MAX_TERMS);
        let long = (0..40).map(|i| format!("{} = t", "x".repeat(20) + &i.to_string())).collect::<Vec<_>>().join("\n");
        let hw = format_hotwords(&long).unwrap();
        assert!(hw.chars().count() <= HOTWORDS_MAX_CHARS && hw.split('/').count() < 40);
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
        // 标准目录：encoder/joiner 优先 int8，decoder 优先非 int8
        let model = dir.path().join("model");
        touch(&model.join("encoder-epoch-99.int8.onnx"), b"e8");
        touch(&model.join("encoder-epoch-99.onnx"), b"e32");
        touch(&model.join("decoder-epoch-99.int8.onnx"), b"d8");
        touch(&model.join("decoder-epoch-99.onnx"), b"d32");
        touch(&model.join("joiner-epoch-99.onnx"), b"j32");
        touch(&model.join("joiner-epoch-99.int8.onnx"), b"j8");
        touch(&model.join("tokens.txt"), b"tok");
        touch(&model.join("readme.md"), b"ignore");
        let (encoder, decoder, joiner, tokens) = discover_model_files(&model).unwrap();
        assert_eq!((encoder.file_name().unwrap().to_str().unwrap(), decoder.file_name().unwrap().to_str().unwrap(), joiner.file_name().unwrap().to_str().unwrap(), tokens.file_name().unwrap().to_str().unwrap()), ("encoder-epoch-99.int8.onnx", "decoder-epoch-99.onnx", "joiner-epoch-99.int8.onnx", "tokens.txt"));
        assert!(looks_like_streaming(&model));
        let sense = dir.path().join("sense-voice"); touch(&sense.join("model.int8.onnx"), b"m"); touch(&sense.join("tokens.txt"), b"tok");
        assert!(!looks_like_streaming(&sense) && !looks_like_streaming(&dir.path().join("absent")));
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
        let err = SherpaProvider::load(&cfg).err().expect("invalid model files should fail");
        assert!(err.to_string().contains("加载 Sherpa 模型失败"));
        let mut missing_cfg = cfg.clone(); missing_cfg.model_dir = dir.path().join("absent").to_string_lossy().into_owned();
        assert!(SherpaProvider::load(&missing_cfg).is_err());
    }
}
