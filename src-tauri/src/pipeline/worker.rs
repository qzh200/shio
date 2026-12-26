//! 语音段的识别、翻译与落库处理：识别与翻译拆成两阶段，由不同任务并发执行。
use super::filter::filter_transcript;
use super::{asr_language, context_line, session_state, EventSink, PipelineEvent};
use crate::audio::pcm::{encode_wav_16k_mono, TARGET_SAMPLE_RATE};
use crate::audio::segmenter::SegmenterConfig;
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::iso639_1;
use crate::domain::settings::DiarizationSettings;
use crate::domain::subtitle::{InterimSubtitle, NewSegment, PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::speaker::SpeakerTracker;
use crate::providers::{AsrInput, AsrProvider, StreamingRecognizer, TranslateProvider, TranslateRequest};
use crate::storage::history_store::HistoryStore;
use chrono::Utc;
use std::collections::VecDeque;
use std::io::BufWriter;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;
const SIMPLIFIED_HINT: &str = "以下是普通话的句子。";
const PROMPT_MAX_CHARS: usize = 600;
const CONTEXT_MAX_CHARS: usize = 160;
/// 运行中可热更新的设置：分段阈值、提示词、双向翻译开关与翻译器。
pub(crate) struct SharedConfig {
    pub segmenter: RwLock<SegmenterConfig>,
    pub asr_prompt: RwLock<Option<String>>,
    pub target_lang: RwLock<String>,
    pub secondary_target_lang: RwLock<String>,
    pub bidirectional: AtomicBool,
    pub translator: RwLock<Arc<dyn TranslateProvider>>,
}
pub(crate) struct WorkerConfig {
    pub asr: Arc<dyn AsrProvider>,
    pub streaming: Option<Arc<dyn StreamingRecognizer>>,
    pub history: Arc<dyn HistoryStore>,
    pub sink: EventSink,
    pub state: Arc<Mutex<PipelineState>>,
    pub shared: Arc<SharedConfig>,
    pub source_lang: String,
    pub persist: bool,
    pub session_id: i64,
    pub audio_writer: Option<Arc<SessionAudioWriter>>,
    pub diarization: DiarizationSettings,
}
/// 会话录音：按段把 16k 单声道采样追加写入 `~/.shio/audio/session-<id>.wav`。
pub(crate) struct SessionAudioWriter {
    inner: Mutex<Option<hound::WavWriter<BufWriter<std::fs::File>>>>,
}
impl SessionAudioWriter {
    pub(crate) fn create(session_id: i64) -> AppResult<Self> {
        let dir = crate::paths::audio_dir();
        std::fs::create_dir_all(&dir)?;
        let path = dir.join(format!("session-{session_id}.wav"));
        let spec = hound::WavSpec { channels: 1, sample_rate: TARGET_SAMPLE_RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let file = std::fs::File::create(&path)?;
        let writer = hound::WavWriter::new(BufWriter::new(file), spec).map_err(|err| AppError::Audio(format!("无法创建会话音频文件：{err}")))?;
        Ok(Self { inner: Mutex::new(Some(writer)) })
    }
    pub(crate) fn append(&self, samples: &[f32]) {
        let mut guard = self.inner.lock().unwrap();
        let Some(writer) = guard.as_mut() else { return };
        for &sample in samples {
            let value = (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
            if let Err(err) = writer.write_sample(value) {
                log::warn!("写入会话音频失败：{err}");
                *guard = None;
                return;
            }
        }
    }
    pub(crate) fn finalize(&self) {
        let mut guard = self.inner.lock().unwrap();
        if let Some(writer) = guard.take() {
            if let Err(err) = writer.finalize() {
                log::warn!("完成会话音频写入失败：{err}");
            }
        }
    }
}
#[derive(Default)]
pub(crate) struct PhaseState {
    asr: AtomicUsize,
    translate: AtomicUsize,
}
#[derive(Clone, Copy)]
pub(crate) enum PhaseKind {
    Asr,
    Translate,
}
#[derive(Clone)]
pub(crate) struct WorkerContext {
    pub cfg: Arc<WorkerConfig>,
    pub cancel: Arc<AtomicBool>,
    pub paused: Arc<AtomicBool>,
    pub commit_gate: Arc<Mutex<()>>,
    pub session_id: i64,
    pub phase: Arc<PhaseState>,
}
impl WorkerContext {
    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }
    pub(crate) fn emit_error(&self, phase: &str, message: String) {
        if !self.is_cancelled() {
            (self.cfg.sink)(PipelineEvent::Error { phase: phase.into(), message });
        }
    }
    /// 进入识别/翻译阶段时占用相位计数；并发时「翻译中」优先于「识别中」。
    pub(crate) fn phase_guard(&self, kind: PhaseKind) -> PhaseGuard<'_> {
        match kind {
            PhaseKind::Asr => self.phase.asr.fetch_add(1, Ordering::SeqCst),
            PhaseKind::Translate => self.phase.translate.fetch_add(1, Ordering::SeqCst),
        };
        self.refresh_phase();
        PhaseGuard { ctx: self, kind }
    }
    fn refresh_phase(&self) {
        if self.is_cancelled() {
            return;
        }
        let phase = if self.paused.load(Ordering::SeqCst) {
            PipelinePhase::Paused
        } else if self.phase.translate.load(Ordering::SeqCst) > 0 {
            PipelinePhase::Translating
        } else if self.phase.asr.load(Ordering::SeqCst) > 0 {
            PipelinePhase::Recognizing
        } else {
            PipelinePhase::Listening
        };
        let mut current = self.cfg.state.lock().unwrap();
        if !current.running || current.session_id != Some(self.session_id) || current.phase == phase || current.phase == PipelinePhase::Reconnecting {
            return;
        }
        let next = session_state(self.session_id, phase);
        *current = next.clone();
        drop(current);
        (self.cfg.sink)(PipelineEvent::State(next));
    }
}
pub(crate) struct PhaseGuard<'a> {
    ctx: &'a WorkerContext,
    kind: PhaseKind,
}
impl Drop for PhaseGuard<'_> {
    fn drop(&mut self) {
        match self.kind {
            PhaseKind::Asr => self.ctx.phase.asr.fetch_sub(1, Ordering::SeqCst),
            PhaseKind::Translate => self.ctx.phase.translate.fetch_sub(1, Ordering::SeqCst),
        };
        self.ctx.refresh_phase();
    }
}
/// 识别阶段状态：最近一条已接受文本（提示词上下文）与自动检测锁定的语言。
#[derive(Default)]
pub(crate) struct AsrSessionState {
    pub last_accepted: Option<String>,
    pub locked_language: Option<String>,
}
/// 翻译阶段状态：最近两段的原文/译文上下文。
#[derive(Default)]
pub(crate) struct TranslateSessionState {
    recent_pairs: VecDeque<(String, String)>,
}
impl TranslateSessionState {
    fn context_lines(&self) -> Vec<String> {
        self.recent_pairs.iter().map(|(original, translated)| context_line(original, translated)).collect()
    }
    fn record(&mut self, original: &str, translated: Option<&str>) {
        let Some(translated) = translated else { return };
        if self.recent_pairs.len() == 2 {
            self.recent_pairs.pop_front();
        }
        self.recent_pairs.push_back((original.to_string(), translated.to_string()));
    }
}
/// 识别完成、等待翻译落库的字幕段。
pub(crate) struct RecognizedSegment {
    pub interim_id: u64,
    pub ts_ms: i64,
    pub text: String,
    pub detected_lang: Option<String>,
    pub duration_ms: u32,
    pub samples: Vec<f32>,
    pub started: Instant,
}
/// 组合 Whisper 的 initial_prompt：简体提示 + 上一句原文（保持术语/上下文连续）+ 术语表。
pub(crate) fn compose_asr_prompt(base: Option<&str>, simplified: bool, previous: Option<&str>) -> Option<String> {
    let mut prompt = String::new();
    if simplified {
        prompt.push_str(SIMPLIFIED_HINT);
    }
    if let Some(previous) = previous.map(str::trim).filter(|p| !p.is_empty()) {
        let chars: Vec<char> = previous.chars().collect();
        let start = chars.len().saturating_sub(CONTEXT_MAX_CHARS);
        prompt.extend(&chars[start..]);
    }
    if let Some(base) = base.map(str::trim).filter(|b| !b.is_empty()) {
        if !prompt.is_empty() {
            prompt.push('\n');
        }
        prompt.push_str(base);
    }
    let prompt: String = prompt.chars().take(PROMPT_MAX_CHARS).collect();
    (!prompt.trim().is_empty()).then_some(prompt)
}
/// 翻译阶段：对一段已识别文本按设置翻译主/次目标语言，结果写入数据库并发出 Subtitle 事件。
pub(crate) async fn recognize_segment(
    samples: Vec<f32>,
    ctx: &WorkerContext,
    interim_id: u64,
    state: &mut AsrSessionState,
) -> Option<RecognizedSegment> {
    if ctx.is_cancelled() {
        return None;
    }
    let duration_ms = (samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
    let ts_ms = Utc::now().timestamp_millis();
    let started = Instant::now();
    let _guard = ctx.phase_guard(PhaseKind::Asr);
    let explicit_lang = asr_language(&ctx.cfg.source_lang);
    let language = explicit_lang.clone().or_else(|| state.locked_language.as_deref().and_then(iso639_1).map(str::to_string));
    // Whisper 先做语言检测再应用 initial_prompt，因此 auto 首段也能安全带上简体提示；
    // 否则首段会输出繁体，后续“上一句原文”又反过来把结果锁在繁体。
    let simplified = match ctx.cfg.source_lang.as_str() {
        "zh-CN" => true,
        "zh-TW" => false,
        "auto" => language.as_deref().is_none_or(|l| l == "zh"),
        _ => false,
    };
    let base_prompt = ctx.cfg.shared.asr_prompt.read().unwrap().clone();
    let prompt = compose_asr_prompt(base_prompt.as_deref(), simplified, state.last_accepted.as_deref());
    let input = AsrInput { wav: encode_wav_16k_mono(&samples), language, prompt };
    let asr_out = match ctx.cfg.asr.transcribe(input).await {
        Ok(out) => out,
        Err(err) => {
            ctx.emit_error("识别", err.to_string());
            return None;
        }
    };
    if ctx.is_cancelled() {
        return None;
    }
    // 自动检测只在会话首段判定一次并锁定，避免短段逐段误判语言，也省掉每次额外的语言检测编码。
    if explicit_lang.is_none() && state.locked_language.is_none() && duration_ms >= 1000 {
        if let Some(detected) = asr_out.detected_language.as_ref().filter(|d| !d.is_empty()) {
            state.locked_language = Some(detected.clone());
        }
    }
    let text = filter_transcript(&asr_out.text, state.last_accepted.as_deref())?;
    let detected_lang = if ctx.cfg.source_lang == "auto" { asr_out.detected_language.clone() } else { Some(ctx.cfg.source_lang.clone()) };
    state.last_accepted = Some(text.clone());
    {
        let _gate = ctx.commit_gate.lock().unwrap();
        if ctx.is_cancelled() {
            return None;
        }
        (ctx.cfg.sink)(PipelineEvent::Interim(InterimSubtitle {
            session_id: ctx.session_id,
            interim_id,
            ts_ms,
            original: text.clone(),
            detected_lang: detected_lang.clone(),
            duration_ms,
        }));
    }
    if ctx.is_cancelled() {
        return None;
    }
    Some(RecognizedSegment { interim_id, ts_ms, text, detected_lang, duration_ms, samples, started })
}
/// 翻译主/次目标语言；源语言与某侧目标一致时直接复用原文，不调用服务商。双向时两侧并发。
pub(crate) async fn translate_targets(
    translator: &Arc<dyn TranslateProvider>,
    text: &str,
    source_lang: &str,
    detected_lang: Option<&str>,
    target: &str,
    secondary: Option<&str>,
    context: &[String],
) -> (AppResult<String>, Option<AppResult<String>>) {
    let source_for_match = detected_lang.or_else(|| (source_lang != "auto").then_some(source_lang));
    let same = |candidate: &str| source_for_match.is_some_and(|source| source.eq_ignore_ascii_case(candidate));
    let translate = |target: &str| {
        let translator = Arc::clone(translator);
        let text = text.to_string();
        let source = source_lang.to_string();
        let target = target.to_string();
        let context = context.to_vec();
        async move {
            translator.translate(TranslateRequest { text, source, target, context }).await.map(|output| output.text)
        }
    };
    match secondary {
        None => {
            let primary = if same(target) { Ok(text.to_string()) } else { translate(target).await };
            (primary, None)
        }
        Some(secondary) => {
            let primary_fut = async { if same(target) { Ok(text.to_string()) } else { translate(target).await } };
            let secondary_fut = async { if same(secondary) { Ok(text.to_string()) } else { translate(secondary).await } };
            let (primary, secondary) = tokio::join!(primary_fut, secondary_fut);
            (primary, Some(secondary))
        }
    }
}
/// 翻译阶段：读取当前翻译器与双向设置，翻译后落库并发出 Subtitle 事件。
pub(crate) async fn translate_and_persist(
    segment: RecognizedSegment,
    ctx: &WorkerContext,
    state: &mut TranslateSessionState,
    speaker_tracker: &mut Option<SpeakerTracker>,
) {
    if ctx.is_cancelled() {
        return;
    }
    let _guard = ctx.phase_guard(PhaseKind::Translate);
    let translator = ctx.cfg.shared.translator.read().unwrap().clone();
    let target_lang = ctx.cfg.shared.target_lang.read().unwrap().clone();
    let secondary_target = ctx.cfg.shared.secondary_target_lang.read().unwrap().clone();
    let bidirectional = ctx.cfg.shared.bidirectional.load(Ordering::SeqCst);
    let context = state.context_lines();
    let secondary = bidirectional.then_some(secondary_target.as_str());
    let (primary, secondary_result) = translate_targets(&translator, &segment.text, &ctx.cfg.source_lang, segment.detected_lang.as_deref(), &target_lang, secondary, &context).await;
    let translated = match primary {
        Ok(text) => Some(text),
        Err(err) => {
            ctx.emit_error("翻译", err.to_string());
            None
        }
    };
    let translated_secondary = match secondary_result {
        Some(Ok(text)) => Some(text),
        Some(Err(err)) => {
            ctx.emit_error("翻译", err.to_string());
            None
        }
        None => None,
    };
    if ctx.is_cancelled() {
        return;
    }
    let speaker = speaker_tracker.as_mut().and_then(|tracker| tracker.identify(&segment.samples));
    let latency_ms = segment.started.elapsed().as_millis() as u32;
    let _gate = ctx.commit_gate.lock().unwrap();
    if ctx.is_cancelled() {
        return;
    }
    if let Some(writer) = &ctx.cfg.audio_writer {
        writer.append(&segment.samples);
    }
    let id = if ctx.cfg.persist {
        match ctx.cfg.history.add_segment(
            ctx.session_id,
            NewSegment {
                ts_ms: segment.ts_ms,
                original: &segment.text,
                translated: translated.as_deref(),
                translated_secondary: translated_secondary.as_deref(),
                detected_lang: segment.detected_lang.as_deref(),
                target_lang: Some(target_lang.as_str()),
                speaker: speaker.as_deref(),
                duration_ms: segment.duration_ms,
                latency_ms,
            },
        ) {
            Ok(id) => id,
            Err(err) => {
                ctx.emit_error("存储", err.to_string());
                return;
            }
        }
    } else {
        // 隐私模式下不落库，用负数本地序号保持前端列表 key 唯一。
        -(segment.interim_id as i64)
    };
    state.record(&segment.text, translated.as_deref().or(translated_secondary.as_deref()));
    (ctx.cfg.sink)(PipelineEvent::Subtitle(SubtitleSegment {
        id,
        session_id: ctx.session_id,
        ts_ms: segment.ts_ms,
        original: segment.text,
        translated,
        translated_secondary,
        detected_lang: segment.detected_lang,
        target_lang: Some(target_lang),
        speaker,
        duration_ms: segment.duration_ms,
        latency_ms,
    }));
}
