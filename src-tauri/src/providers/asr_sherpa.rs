//! sherpa-onnx 流式语音识别（Zipformer transducer，16 kHz 单声道）。
use crate::audio::pcm;
use crate::domain::error::AppResult;
use crate::domain::settings::SherpaConfig;
use crate::providers::{
    provider_error, AsrInput, AsrOutput, AsrProvider, StreamingRecognizer, StreamingStream,
};
use async_trait::async_trait;
use sherpa_onnx::{OnlineRecognizer, OnlineRecognizerConfig, OnlineStream, OnlineTransducerModelConfig};
use std::path::{Path, PathBuf};
use std::sync::Arc;
const PROVIDER_NAME: &str = "sherpa";
const SAMPLE_RATE: i32 = 16_000;
fn is_cjk(ch: char) -> bool {
    matches!(ch as u32, 0x3000..=0x303F | 0x3400..=0x9FFF | 0xF900..=0xFAFF | 0xFF00..=0xFFEF)
}
/// 压缩空白并去掉中日韩字符之间的空格（sherpa 的 BPE 结果常带分隔空格）。
fn tidy_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_cjk = false;
    let mut pending_space = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            pending_space = true;
            continue;
        }
        let cjk = is_cjk(ch);
        if pending_space && !out.is_empty() && !(prev_cjk && cjk) {
            out.push(' ');
        }
        pending_space = false;
        out.push(ch);
        prev_cjk = cjk;
    }
    out
}
fn discover_model_files(dir: &Path) -> AppResult<(PathBuf, PathBuf, PathBuf, PathBuf)> {
    if !dir.is_dir() {
        return Err(provider_error(PROVIDER_NAME, format!("未找到 Sherpa 模型目录：{}，请先在设置中下载流式识别模型", dir.display())));
    }
    let entries = std::fs::read_dir(dir)
        .map_err(|err| provider_error(PROVIDER_NAME, format!("无法读取 Sherpa 模型目录 {}：{err}", dir.display())))?;
    let mut onnx: Vec<String> = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name.to_ascii_lowercase().ends_with(".onnx"))
        .collect();
    onnx.sort();
    let pick = |prefix: &str, prefer_int8: bool| -> Option<PathBuf> {
        let candidates: Vec<&String> = onnx.iter().filter(|name| name.to_ascii_lowercase().starts_with(prefix)).collect();
        if candidates.is_empty() {
            return None;
        }
        let is_int8 = |name: &str| name.to_ascii_lowercase().contains("int8");
        let chosen = if prefer_int8 {
            candidates.iter().find(|name| is_int8(name)).or_else(|| candidates.first()).copied()
        } else {
            candidates.iter().find(|name| !is_int8(name)).or_else(|| candidates.first()).copied()
        }?;
        Some(dir.join(chosen))
    };
    let encoder = pick("encoder", true);
    let decoder = pick("decoder", false);
    let joiner = pick("joiner", true);
    let tokens = dir.join("tokens.txt");
    let mut missing = Vec::new();
    if encoder.is_none() {
        missing.push("encoder*.onnx");
    }
    if decoder.is_none() {
        missing.push("decoder*.onnx");
    }
    if joiner.is_none() {
        missing.push("joiner*.onnx");
    }
    if !tokens.is_file() {
        missing.push("tokens.txt");
    }
    if !missing.is_empty() {
        return Err(provider_error(
            PROVIDER_NAME,
            format!("Sherpa 模型目录 {} 缺少必要文件：{}（需要 encoder*.onnx、decoder*.onnx、joiner*.onnx、tokens.txt），请重新下载模型", dir.display(), missing.join("、")),
        ));
    }
    Ok((encoder.expect("encoder 已检查存在"), decoder.expect("decoder 已检查存在"), joiner.expect("joiner 已检查存在"), tokens))
}
pub struct SherpaProvider {
    recognizer: Arc<OnlineRecognizer>,
}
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
        config.model_config.num_threads = cfg.num_threads.clamp(1, 16) as i32;
        config.model_config.provider = Some("cpu".into());
        config.decoding_method = Some("greedy_search".into());
        config.enable_endpoint = true;
        config.rule1_min_trailing_silence = 2.4;
        config.rule2_min_trailing_silence = 1.2;
        config.rule3_min_utterance_length = 20.0;
        let recognizer = OnlineRecognizer::create(&config)
            .ok_or_else(|| provider_error(PROVIDER_NAME, format!("加载 Sherpa 模型失败：{}", dir.display())))?;
        Ok(Self { recognizer: Arc::new(recognizer) })
    }
}
#[async_trait]
impl AsrProvider for SherpaProvider {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let AsrInput { wav, .. } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
        let recognizer = Arc::clone(&self.recognizer);
        let text = tokio::task::spawn_blocking(move || -> AppResult<String> {
            let stream = recognizer.create_stream();
            if !samples.is_empty() {
                stream.accept_waveform(SAMPLE_RATE, &samples);
            }
            stream.input_finished();
            while recognizer.is_ready(&stream) {
                recognizer.decode(&stream);
            }
            Ok(recognizer.get_result(&stream).map(|result| tidy_text(&result.text)).unwrap_or_default())
        })
        .await
        .map_err(|err| provider_error(PROVIDER_NAME, format!("Sherpa 识别任务异常终止：{err}")))??;
        Ok(AsrOutput { text, detected_language: None })
    }
    fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> {
        Some(Arc::new(SherpaStreamingRecognizer { recognizer: Arc::clone(&self.recognizer) }))
    }
}
struct SherpaStreamingRecognizer {
    recognizer: Arc<OnlineRecognizer>,
}
impl StreamingRecognizer for SherpaStreamingRecognizer {
    fn create_stream(&self) -> AppResult<Box<dyn StreamingStream + Send>> {
        Ok(Box::new(SherpaStream { recognizer: Arc::clone(&self.recognizer), stream: self.recognizer.create_stream() }))
    }
}
struct SherpaStream {
    recognizer: Arc<OnlineRecognizer>,
    stream: OnlineStream,
}
impl SherpaStream {
    fn decode_ready(&self) {
        while self.recognizer.is_ready(&self.stream) {
            self.recognizer.decode(&self.stream);
        }
    }
    fn current_text(&self) -> String {
        self.recognizer.get_result(&self.stream).map(|result| tidy_text(&result.text)).unwrap_or_default()
    }
}
impl StreamingStream for SherpaStream {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> {
        if samples.is_empty() {
            return Ok(());
        }
        // sherpa 接口需要 f32 波形：先量化到 i16 再还原，保证与 16bit 训练输入一致。
        let pcm: Vec<f32> = samples.iter().map(|&sample| ((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16) as f32 / 32_768.0).collect();
        self.stream.accept_waveform(SAMPLE_RATE, &pcm);
        Ok(())
    }
    fn partial(&mut self) -> AppResult<String> {
        self.decode_ready();
        Ok(self.current_text())
    }
    fn is_endpoint(&self) -> bool {
        self.recognizer.is_endpoint(&self.stream)
    }
    fn finish_segment(&mut self) -> AppResult<String> {
        self.decode_ready();
        let text = self.current_text();
        self.recognizer.reset(&self.stream);
        Ok(text)
    }
    fn reset(&mut self) -> AppResult<()> {
        self.recognizer.reset(&self.stream);
        Ok(())
    }
}
