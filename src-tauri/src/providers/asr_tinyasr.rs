//! TinyASR 本地语音识别（纯 Rust、CPU、GPL-3.0-or-later）：按语言包加载 INT4 Zapformer 模型（`.tzf.gz`）、Silero VAD（`.onnx.gz`）、
//! tinypar 段落模型（`.tpar.gz`）与 tinylid 语种识别模型（`.bin.gz`）。每次识别只能指定一种语言；未指定时用 tinylid 在模型语言中自动识别。
use crate::audio::pcm;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::TinyAsrConfig;
use crate::providers::{provider_error, AsrInput, AsrOutput, AsrProvider, FinishedSegment, StreamConfig, StreamingRecognizer, StreamingStream};
use async_trait::async_trait;
use std::collections::VecDeque;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tinyasr::{lid, Event, Files, Models, Options, Session, Transcription, Word};

const PROVIDER_NAME: &str = "tinyasr";
const SAMPLE_RATE: usize = 16_000;
const MODEL_SUFFIX: &str = ".tzf.gz";
const VAD_FILE: &str = "silero_vad.onnx.gz";
const PARA_FILE: &str = "tinypar.tpar.gz";
const LID_FILE: &str = "tinylid.bin.gz";
/// 自动识别语种：检测窗口最短 1.5 秒（且需检测到语音能量），之后每增加 1 秒重试，窗口满 8 秒仍失败时回退到模型首个语言。
const LANG_DETECT_MIN_SAMPLES: usize = SAMPLE_RATE * 3 / 2;
const LANG_DETECT_STEP_SAMPLES: usize = SAMPLE_RATE;
const LANG_DETECT_MAX_SAMPLES: usize = SAMPLE_RATE * 8;
/// 判定“检测窗口内有语音”的峰值幅度阈值。
const SPEECH_PEAK: f32 = 0.01;

fn provider_err(message: impl Into<String>) -> AppError { provider_error(PROVIDER_NAME, message) }
/// 模型目录里的 TinyASR 识别模型文件（`*.tzf.gz`，取按文件名排序的第一个）。
pub(crate) fn find_model_file(dir: &Path) -> Option<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir).ok()?.filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.is_file() && path.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.ends_with(MODEL_SUFFIX))).collect();
    files.sort();
    files.into_iter().next()
}
/// 模型目录是否为可用的 TinyASR 语言包（`.tzf.gz` 模型 + Silero VAD）。
pub(crate) fn is_usable_model_dir(dir: &Path) -> bool { find_model_file(dir).is_some() && dir.join(VAD_FILE).is_file() }
fn read_gz(path: &Path) -> AppResult<Vec<u8>> {
    let file = std::fs::File::open(path).map_err(|err| provider_err(format!("打开模型文件失败（{}）：{err}", path.display())))?;
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(std::io::BufReader::new(file)).read_to_end(&mut out).map_err(|err| provider_err(format!("解压模型文件失败（{}）：{err}", path.display())))?;
    Ok(out)
}
/// TinyASR 模型语言代码 → 应用规范语言代码（zh-Hans→zh-CN、zh-Hant→zh-TW，其余按 ISO 639-1 映射）。
pub(crate) fn lang_to_canonical(lang: &str) -> String {
    if lang.eq_ignore_ascii_case("zh-Hans") { return "zh-CN".into(); }
    if lang.eq_ignore_ascii_case("zh-Hant") { return "zh-TW".into(); }
    let base = lang.split(['-', '_']).next().unwrap_or(lang);
    crate::domain::language::from_iso639_1(base).map(str::to_string).unwrap_or_else(|| base.to_string())
}
/// 把应用的源语言设置（如 zh-CN / zh-TW / en / pt）解析为该模型支持的语言代码；不支持时返回 None。
pub(crate) fn resolve_model_lang(langs: &[String], source_lang: &str) -> Option<String> {
    let lower = source_lang.trim().to_ascii_lowercase();
    if lower.is_empty() { return None; }
    let variant = match lower.as_str() { "zh-cn" => Some("zh-hans"), "zh-tw" => Some("zh-hant"), _ => None };
    if let Some(variant) = variant {
        if let Some(found) = langs.iter().find(|lang| lang.eq_ignore_ascii_case(variant)) { return Some(found.clone()); }
    }
    if let Some(found) = langs.iter().find(|lang| lang.eq_ignore_ascii_case(&lower)) { return Some(found.clone()); }
    let base = lower.split(['-', '_']).next().unwrap_or(&lower);
    langs.iter().find(|lang| lang.to_ascii_lowercase().split(['-', '_']).next() == Some(base)).cloned()
}
/// 把识别出的词拼成文本：`join` 为真（中文等）不加空格；tinypar 的换行词（`join = true`）直接换行。
fn join_words<'a>(words: impl Iterator<Item = &'a Word>) -> String {
    let mut out = String::new();
    for word in words {
        if !out.is_empty() && !word.join && !word.text.starts_with('\n') && !out.ends_with('\n') { out.push(' '); }
        out.push_str(&word.text);
    }
    out.trim().to_string()
}
struct TinyAsrShared { models: Arc<Models>, langs: Vec<String>, lid: Mutex<Option<Arc<lid::Model>>>, lid_path: Option<PathBuf> }
impl TinyAsrShared {
    /// 懒加载 tinylid 语种识别模型（约 31 MB 内存）；文件缺失或解析失败时返回 None。
    fn lid(&self) -> Option<Arc<lid::Model>> {
        let path = self.lid_path.as_ref()?;
        let mut guard = self.lid.lock().ok()?;
        if let Some(existing) = guard.as_ref() { return Some(Arc::clone(existing)); }
        let bytes = match read_gz(path) { Ok(bytes) => bytes, Err(err) => { log::warn!("加载 TinyASR 语种识别模型失败：{err}"); return None; } };
        match lid::Model::from_bytes(&bytes) {
            Ok(model) => { let model = Arc::new(model); *guard = Some(Arc::clone(&model)); Some(model) }
            Err(err) => { log::warn!("解析 TinyASR 语种识别模型失败：{err}"); None }
        }
    }
    /// 在模型的全部语言中用 tinylid 识别；失败时回退到首个语言。
    fn detect_lang(&self, samples: &[f32]) -> String {
        if let Some(lid) = self.lid() {
            let candidates: Vec<&str> = self.langs.iter().map(String::as_str).collect();
            if let Some((lang, _)) = lid.detect(samples, &candidates) { return lang; }
        }
        self.langs.first().cloned().unwrap_or_default()
    }
}

pub struct TinyAsrProvider { shared: Arc<TinyAsrShared> }
impl TinyAsrProvider {
    /// 加载 TinyASR 语言包（CPU）：解压并解析 `.tzf.gz` 与 Silero VAD，可选绑定 tinypar 段落模型与 tinylid 语种识别模型。
    pub fn load(cfg: &TinyAsrConfig) -> AppResult<Self> {
        let dir = crate::providers::expand_tilde(&cfg.model_dir);
        let model_path = find_model_file(&dir).ok_or_else(|| provider_err(format!("未找到可用的 TinyASR 模型：{}（需要 .tzf.gz 模型文件与 {VAD_FILE}），请重新下载模型", dir.display())))?;
        let vad_path = dir.join(VAD_FILE);
        if !vad_path.is_file() { return Err(provider_err(format!("TinyASR 模型目录缺少 {VAD_FILE}：{}", dir.display()))); }
        let asr = read_gz(&model_path)?;
        let vad = read_gz(&vad_path)?;
        let mut models = Models::load(Files { asr: &asr, vad: &vad }).map_err(|err| provider_err(format!("加载 TinyASR 模型失败：{err}")))?;
        drop((asr, vad));
        models.set_threads(cfg.num_threads.clamp(1, 8) as usize);
        let para_path = dir.join(PARA_FILE);
        if para_path.is_file() {
            let outcome = read_gz(&para_path).and_then(|bytes| models.set_para(Some(&bytes)).map_err(|err| provider_err(format!("加载 TinyASR 段落模型失败：{err}"))));
            if let Err(err) = outcome { log::warn!("跳过 TinyASR 段落模型：{err}"); }
        }
        let langs: Vec<String> = models.langs().into_iter().map(str::to_string).collect();
        if langs.is_empty() { return Err(provider_err(format!("TinyASR 模型未声明任何语言：{}", model_path.display()))); }
        let lid_path = dir.join(LID_FILE).is_file().then(|| dir.join(LID_FILE));
        Ok(Self { shared: Arc::new(TinyAsrShared { models: Arc::new(models), langs, lid: Mutex::new(None), lid_path }) })
    }
    /// 非流式识别的语言选择：显式指定且模型支持时用指定语言；否则模型单一语言直接用；多语言用 tinylid 自动识别。
    fn resolve_lang(&self, hint: Option<&str>, samples: &[f32]) -> String {
        if let Some(lang) = hint.and_then(|hint| resolve_model_lang(&self.shared.langs, hint)) { return lang; }
        if self.shared.langs.len() == 1 { return self.shared.langs[0].clone(); }
        self.shared.detect_lang(samples)
    }
}

#[async_trait]
impl AsrProvider for TinyAsrProvider {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let AsrInput { wav, language, .. } = input;
        let (samples, rate) = pcm::decode_wav_mono(&wav)?;
        let samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
        let lang = self.resolve_lang(language.as_deref(), &samples);
        let shared = Arc::clone(&self.shared);
        let detect_lang = lang.clone();
        let text = tokio::task::spawn_blocking(move || -> AppResult<String> {
            let mut tr = Transcription::new(&shared.models, &detect_lang, tinyasr::DEFAULT_BEAM).map_err(|err| provider_err(format!("TinyASR 识别初始化失败：{err}")))?;
            let mut words: Vec<Word> = Vec::new();
            for chunk in samples.chunks(SAMPLE_RATE) {
                tr.push(chunk);
                for piece in tr.by_ref() { words.extend(piece); }
            }
            tr.finish();
            for piece in tr { words.extend(piece); }
            Ok(join_words(words.iter()))
        }).await.map_err(|err| provider_err(format!("TinyASR 识别任务异常终止：{err}")))??;
        Ok(AsrOutput { text, detected_language: Some(lang_to_canonical(&lang)) })
    }
    fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> { Some(Arc::new(TinyAsrStreamingRecognizer { shared: Arc::clone(&self.shared) })) }
}

struct TinyAsrStreamingRecognizer { shared: Arc<TinyAsrShared> }
impl StreamingRecognizer for TinyAsrStreamingRecognizer {
    fn create_stream(&self) -> AppResult<Box<dyn StreamingStream + Send>> { self.create_stream_with_config(&StreamConfig::default()) }
    fn create_stream_with_config(&self, config: &StreamConfig) -> AppResult<Box<dyn StreamingStream + Send>> {
        let hint = config.language.as_deref().and_then(|source| resolve_model_lang(&self.shared.langs, source));
        Ok(Box::new(TinyAsrStream::new(Arc::clone(&self.shared), hint)))
    }
}

/// TinyASR 实时识别流：内部使用 TinyASR `Session`（自带 Silero VAD、端点检测与句末冻结），
/// 把 `Commit` 词序列转成已收束字幕段、把 `Partial` 词序列作为当前 interim 文本。
struct TinyAsrStream {
    // 字段顺序保证 session 先于 shared（Models 强引用）释放：session 借用 Models。
    session: Option<Session<'static>>,
    shared: Arc<TinyAsrShared>,
    hint: Option<String>,
    language: Option<String>,
    lid: Option<Arc<lid::Model>>,
    speech_offset: Option<usize>,
    detect_tried_at: usize,
    /// 尚未归属到已收束段的音频（按会话时间轴连续）；`audio_t0` 是 `audio_buf[0]` 的秒数。
    audio_buf: Vec<f32>,
    audio_t0: f64,
    queue: VecDeque<FinishedSegment>,
    partial_text: String,
    decode_ms: u32,
}
// SAFETY: `Session` 内嵌 `Options`，其 `clock: Option<Box<dyn Fn() -> f64>>` 不是 Send；本流始终使用 `Options::default()`
// （clock 为 None，永不安装闭包），其余字段（Models 引用、Vec、VadState 等）均为 Send。`StreamingStream` 只要求 Send，
// 同一时刻仅由一个线程访问该流，因此跨线程移动是安全的。
unsafe impl Send for TinyAsrStream {}
impl TinyAsrStream {
    fn new(shared: Arc<TinyAsrShared>, hint: Option<String>) -> Self {
        Self { session: None, shared, hint, language: None, lid: None, speech_offset: None, detect_tried_at: 0, audio_buf: Vec::new(), audio_t0: 0.0, queue: VecDeque::new(), partial_text: String::new(), decode_ms: 0 }
    }
    fn start_session(&mut self, lang: &str) -> AppResult<()> {
        let options = Options { beam: tinyasr::DEFAULT_BEAM, ..Default::default() };
        let session = Session::new(&self.shared.models, lang, options).map_err(|err| provider_err(format!("TinyASR 会话初始化失败（{lang}）：{err}")))?;
        // SAFETY: `Session` 只借用 `Arc<Models>` 内部的 `Models`（堆上地址稳定）。`self.shared` 持有该 Arc，
        // 且字段声明顺序为 session 在前、shared 在后，因此 session 一定先于 Models 被释放，借用不会悬垂。
        let session: Session<'static> = unsafe { std::mem::transmute(session) };
        self.session = Some(session);
        self.language = Some(lang.to_string());
        if !self.audio_buf.is_empty() {
            let buffered = std::mem::take(&mut self.audio_buf);
            let events = self.session.as_mut().map(|session| session.push(&buffered)).unwrap_or_default();
            self.audio_buf = buffered;
            self.handle_events(events);
        }
        Ok(())
    }
    /// 首次收到音频时决定语言并创建会话：显式语言 → 单一语言模型 → tinylid 自动识别（等检测窗口）。
    fn try_start(&mut self) -> AppResult<()> {
        if self.session.is_some() { return Ok(()); }
        let langs = &self.shared.langs;
        if let Some(lang) = self.hint.clone() { return self.start_session(&lang); }
        if langs.len() == 1 { let lang = langs[0].clone(); return self.start_session(&lang); }
        if self.lid.is_none() { self.lid = self.shared.lid(); }
        let Some(lid) = self.lid.clone() else { let lang = langs[0].clone(); return self.start_session(&lang); };
        let Some(offset) = self.speech_offset else {
            // 等第一次出现语音能量再开始检测，避免在静音上误判语种。
            let search_from = self.audio_buf.len().saturating_sub(SAMPLE_RATE);
            if let Some(pos) = self.audio_buf[search_from..].iter().position(|sample| sample.abs() >= SPEECH_PEAK) { self.speech_offset = Some(search_from + pos); }
            return Ok(());
        };
        let window_len = self.audio_buf.len() - offset;
        if window_len < LANG_DETECT_MIN_SAMPLES { return Ok(()); }
        if self.detect_tried_at != 0 && window_len < self.detect_tried_at.saturating_add(LANG_DETECT_STEP_SAMPLES) { return Ok(()); }
        self.detect_tried_at = window_len;
        let candidates: Vec<&str> = langs.iter().map(String::as_str).collect();
        if let Some((lang, _)) = lid.detect(&self.audio_buf[offset..], &candidates) { return self.start_session(&lang); }
        if window_len >= LANG_DETECT_MAX_SAMPLES { let lang = langs[0].clone(); return self.start_session(&lang); }
        Ok(())
    }
    fn handle_events(&mut self, events: Vec<Event>) {
        for event in events {
            match event {
                Event::Partial { open, tail } => { self.partial_text = join_words(open.iter().chain(tail.iter())); }
                Event::Commit(words) => {
                    let text = join_words(words.iter());
                    let (lo, hi) = segment_bounds(&words, self.audio_t0, self.audio_buf.len());
                    let segment: Vec<f32> = self.audio_buf[lo..hi].to_vec();
                    self.audio_buf.drain(..hi);
                    self.audio_t0 += hi as f64 / SAMPLE_RATE as f64;
                    if !text.is_empty() { self.queue.push_back(FinishedSegment { text, samples: segment }); }
                    self.partial_text.clear();
                }
                Event::Replace(_) | Event::Eou { .. } => {}
            }
        }
    }
}
/// 已收束词序列对应的音频区间（相对 `audio_buf`）：首个词开始到末词结束；无有效时间戳时取整个缓冲。
fn segment_bounds(words: &[Word], t0: f64, buf_len: usize) -> (usize, usize) {
    let (Some(first), Some(last)) = (words.first(), words.last()) else { return (0, buf_len); };
    let to_index = |time: f32| -> usize { (((time as f64 - t0) * SAMPLE_RATE as f64).round() as isize).clamp(0, buf_len as isize) as usize };
    let lo = to_index(first.start);
    let hi = to_index(last.end);
    if hi == 0 { return (0, buf_len); }
    (lo.min(hi), hi)
}
impl StreamingStream for TinyAsrStream {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> {
        if samples.is_empty() { return Ok(()); }
        let started = Instant::now();
        let had_session = self.session.is_some();
        self.audio_buf.extend_from_slice(samples);
        if had_session {
            let events = self.session.as_mut().map(|session| session.push(samples)).unwrap_or_default();
            self.handle_events(events);
        } else {
            // 未创建会话时音频已全部进入 audio_buf；start_session 会把缓冲一次性喂给会话。
            self.try_start()?;
        }
        self.decode_ms = self.decode_ms.saturating_add(started.elapsed().as_millis().min(u32::MAX as u128) as u32);
        Ok(())
    }
    fn partial(&mut self) -> AppResult<String> { Ok(self.partial_text.clone()) }
    fn is_endpoint(&self) -> bool { !self.queue.is_empty() }
    fn finish_segment(&mut self) -> AppResult<FinishedSegment> { Ok(self.queue.pop_front().unwrap_or_default()) }
    fn reset(&mut self) -> AppResult<()> {
        self.session = None;
        self.language = None;
        self.speech_offset = None;
        self.detect_tried_at = 0;
        self.audio_buf.clear();
        self.audio_t0 = 0.0;
        self.queue.clear();
        self.partial_text.clear();
        self.decode_ms = 0;
        Ok(())
    }
    fn take_decode_ms(&mut self) -> u32 { std::mem::take(&mut self.decode_ms) }
    fn detected_language(&self) -> Option<String> { self.language.as_deref().map(lang_to_canonical) }
    fn segment_duration_ms(&self) -> u32 { (self.audio_buf.len() * 1000 / SAMPLE_RATE) as u32 }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path, bytes: &[u8]) { if let Some(parent) = path.parent() { std::fs::create_dir_all(parent).unwrap(); } std::fs::write(path, bytes).unwrap(); }

    #[test]
    fn detects_usable_model_dir() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(!is_usable_model_dir(root) && find_model_file(root).is_none());
        touch(&root.join("zh.tzf.gz"), b"model");
        assert!(!is_usable_model_dir(root));
        touch(&root.join("silero_vad.onnx.gz"), b"vad");
        assert!(is_usable_model_dir(root));
        assert_eq!(find_model_file(root).unwrap().file_name().unwrap().to_str().unwrap(), "zh.tzf.gz");
        touch(&root.join("extra.tzf.gz"), b"model2");
        assert_eq!(find_model_file(root).unwrap().file_name().unwrap().to_str().unwrap(), "extra.tzf.gz");
        assert!(!is_usable_model_dir(&dir.path().join("absent")));
    }

    #[test]
    fn maps_source_language_to_model_language() {
        let zh = vec!["zh-Hans".to_string(), "zh-Hant".to_string()];
        assert_eq!(resolve_model_lang(&zh, "zh-CN").as_deref(), Some("zh-Hans"));
        assert_eq!(resolve_model_lang(&zh, "zh-TW").as_deref(), Some("zh-Hant"));
        assert_eq!(resolve_model_lang(&zh, "zh").as_deref(), Some("zh-Hans"));
        assert_eq!(resolve_model_lang(&zh, "en"), None);
        let en = vec!["en".to_string(), "es".to_string(), "it".to_string(), "pt".to_string()];
        assert_eq!(resolve_model_lang(&en, "en").as_deref(), Some("en"));
        assert_eq!(resolve_model_lang(&en, "pt-BR").as_deref(), Some("pt"));
        assert_eq!(resolve_model_lang(&en, "  EN ").as_deref(), Some("en"));
        assert_eq!(resolve_model_lang(&en, ""), None);
        assert_eq!(resolve_model_lang(&en, "ja"), None);
    }

    #[test]
    fn maps_model_language_to_canonical_code() {
        assert_eq!((lang_to_canonical("zh-Hans"), lang_to_canonical("zh-Hant"), lang_to_canonical("en"), lang_to_canonical("pt"), lang_to_canonical("yue")), ("zh-CN".into(), "zh-TW".into(), "en".into(), "pt-BR".into(), "yue".into()));
    }

    #[test]
    fn joins_words_with_language_spacing_and_paragraph_breaks() {
        let word = |text: &str, join: bool| Word { text: text.into(), start: 0.0, end: 0.0, join };
        let en = [word("Hello,", false), word("world", false), word("!", false)];
        assert_eq!(join_words(en.iter()), "Hello, world !");
        let zh = [word("你", true), word("好", true), word("，", true), word("世", true), word("界", true)];
        assert_eq!(join_words(zh.iter()), "你好，世界");
        let para = [word("First", false), word("sentence.", false), word("\n\n", true), word("Second", false)];
        assert_eq!(join_words(para.iter()), "First sentence.\n\nSecond");
    }

    #[test]
    fn segment_bounds_cover_words_in_buffer() {
        let word = |start: f32, end: f32| Word { text: "w".into(), start, end, join: false };
        let words = [word(0.5, 0.8), word(0.9, 1.25)];
        assert_eq!(segment_bounds(&words, 0.0, 32_000), (8_000, 20_000));
        assert_eq!(segment_bounds(&words, 0.25, 32_000), (4_000, 16_000));
        assert_eq!(segment_bounds(&[], 0.0, 1234), (0, 1234));
        assert_eq!(segment_bounds(&[word(0.0, 0.0)], 0.0, 1234), (0, 1234));
    }
}
