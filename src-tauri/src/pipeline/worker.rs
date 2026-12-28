//! 语音段的识别、翻译与落库处理：识别与翻译拆成两阶段，由不同任务并发执行。
use super::filter::filter_transcript;
use super::segment_text::{split_text_pieces, TextPiece};
use super::{asr_language, context_line, EventSink, PipelineEvent};
use crate::audio::{pcm::{encode_wav_16k_mono, TARGET_SAMPLE_RATE}, segmenter::SegmenterConfig, RawAudioSink};
use crate::domain::{error::{AppError, AppResult}, language::iso639_1, subtitle::{InterimSubtitle, NewSegment, PipelinePhase, PipelineState, SubtitleSegment}};
use crate::providers::{AsrInput, AsrProvider, StreamingRecognizer, TranslateProvider, TranslateRequest};
use crate::storage::history_store::SqliteHistoryStore;
use chrono::Utc;
use std::collections::VecDeque;
use std::io::BufWriter;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;
const SIMPLIFIED_HINT: &str = "以下是普通话的句子。";
const PROMPT_MAX_CHARS: usize = 600;
const CONTEXT_MAX_CHARS: usize = 160;
/// 运行中可热更新的设置：分段阈值、翻译开关/目标语言、双向开关与翻译器。
pub(crate) struct SharedConfig {
    pub segmenter: RwLock<SegmenterConfig>,
    /// 非流式模型的标点自动分段开关（可运行中修改，下一段生效）。
    pub auto_segment: AtomicBool,
    pub translation: RwLock<Arc<LiveTranslation>>,
}
pub(crate) struct LiveTranslation {
    pub provider: Option<Arc<dyn TranslateProvider>>,
    pub target: String,
    pub secondary: Option<String>,
    pub speculative: bool,
}
impl LiveTranslation {
    pub fn plan(&self) -> TranslationPlan { plan_translation(&self.target, self.secondary.as_deref()) }
}
pub(crate) struct WorkerConfig {
    pub asr: Arc<dyn AsrProvider>, pub streaming: Option<Arc<dyn StreamingRecognizer>>, pub history: Arc<SqliteHistoryStore>,
    pub sink: EventSink, pub state: Arc<Mutex<PipelineState>>, pub shared: Arc<SharedConfig>, pub source_lang: String,
    pub persist: AtomicBool, pub commit_gate: Mutex<()>, pub session_id: i64, pub audio_writer: Option<Arc<SessionAudioWriter>>,
    /// 原始采样录音：录音器已挂到采集源上（原始采样率），worker 不再追加 16k 分段采样。
    pub raw_recording: bool,
    pub noise_suppression: bool, pub auto_gain: bool,
}
/// 会话录音：按设定采样率把单声道采样追加写入 `~/.shio/audio/session-<id>.wav`。
/// 普通模式写 16k 分段采样；`record_original_quality` 时由采集源在重采样前直接写入原始采样率数据。
pub(crate) struct SessionAudioWriter { inner: Mutex<Option<hound::WavWriter<BufWriter<std::fs::File>>>> }
impl SessionAudioWriter {
    pub(crate) fn create_in(dir: &std::path::Path, session_id: i64, sample_rate: u32) -> AppResult<Self> {
        std::fs::create_dir_all(dir)?;
        Self::create_at(&dir.join(format!("session-{session_id}.wav")), sample_rate)
    }
    pub(crate) fn create_at(path: &std::path::Path, sample_rate: u32) -> AppResult<Self> {
        if let Some(parent) = path.parent().filter(|parent| !parent.as_os_str().is_empty()) { std::fs::create_dir_all(parent)?; }
        let spec = hound::WavSpec { channels: 1, sample_rate: sample_rate.max(1), bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let writer = hound::WavWriter::new(BufWriter::new(std::fs::File::create(path)?), spec).map_err(|err| AppError::Audio(format!("无法创建会话音频文件：{err}")))?;
        Ok(Self { inner: Mutex::new(Some(writer)) })
    }
    pub(crate) fn append(&self, samples: &[f32]) {
        let mut guard = self.inner.lock().unwrap();
        let Some(writer) = guard.as_mut() else { return };
        for &sample in samples {
            let value = (sample.clamp(-1.0, 1.0) * i16::MAX as f32).round() as i16;
            if let Err(err) = writer.write_sample(value) { log::warn!("写入会话音频失败：{err}"); *guard = None; return; }
        }
    }
    pub(crate) fn finalize(&self) {
        if let Some(writer) = self.inner.lock().unwrap().take() {
            if let Err(err) = writer.finalize() { log::warn!("完成会话音频写入失败：{err}"); }
        }
    }
}
impl RawAudioSink for SessionAudioWriter { fn write_native(&self, samples: &[f32]) { self.append(samples); } }
#[derive(Default)]
pub(crate) struct PhaseState { asr: AtomicUsize, translate: AtomicUsize }
#[derive(Clone, Copy)]
pub(crate) enum PhaseKind { Asr, Translate }
#[derive(Clone)]
pub(crate) struct WorkerContext {
    pub cfg: Arc<WorkerConfig>, pub cancel: Arc<AtomicBool>, pub paused: Arc<AtomicBool>,
    pub session_id: i64, pub phase: Arc<PhaseState>,
}
impl WorkerContext {
    pub(crate) fn is_cancelled(&self) -> bool { self.cancel.load(Ordering::SeqCst) }
    pub(crate) fn emit_error(&self, phase: &str, message: String) {
        if !self.is_cancelled() { (self.cfg.sink)(PipelineEvent::Error { phase: phase.into(), message }); }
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
        if self.is_cancelled() { return; }
        let phase = if self.paused.load(Ordering::SeqCst) { PipelinePhase::Paused }
            else if self.phase.translate.load(Ordering::SeqCst) > 0 { PipelinePhase::Translating }
            else if self.phase.asr.load(Ordering::SeqCst) > 0 { PipelinePhase::Recognizing }
            else { PipelinePhase::Listening };
        let mut current = self.cfg.state.lock().unwrap();
        if !current.running || current.session_id != Some(self.session_id) || current.phase == phase || current.phase == PipelinePhase::Reconnecting { return; }
        current.phase = phase;
        let next = current.clone();
        drop(current);
        (self.cfg.sink)(PipelineEvent::State(next));
    }
}
pub(crate) struct PhaseGuard<'a> { ctx: &'a WorkerContext, kind: PhaseKind }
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
pub(crate) struct AsrSessionState { pub last_accepted: Option<String>, pub locked_language: Option<String> }
/// 翻译阶段状态：最近两段的原文/译文上下文。
#[derive(Default)]
pub(crate) struct TranslateSessionState { recent_pairs: VecDeque<(String, String)> }
impl TranslateSessionState {
    pub(crate) fn context_lines(&self) -> Vec<String> { self.recent_pairs.iter().map(|(original, translated)| context_line(original, translated)).collect() }
    pub(crate) fn record(&mut self, original: &str, translated: Option<&str>) {
        let Some(translated) = translated else { return };
        if self.recent_pairs.len() == 2 { self.recent_pairs.pop_front(); }
        self.recent_pairs.push_back((original.to_string(), translated.to_string()));
    }
}
/// 识别完成、等待翻译落库的字幕段。
pub(crate) struct RecognizedSegment {
    pub interim_id: u64, pub ts_ms: i64, pub text: String, pub detected_lang: Option<String>,
    pub duration_ms: u32, pub samples: Vec<f32>, pub started: Instant, pub asr_ms: u32, pub endpoint_wait_ms: u32,
}
/// 组合 Whisper 的 initial_prompt：简体提示 + 上一句原文（保持上下文连续）。
pub(crate) fn compose_asr_prompt(simplified: bool, previous: Option<&str>) -> Option<String> {
    let mut prompt = if simplified { SIMPLIFIED_HINT.to_string() } else { String::new() };
    let previous: Vec<char> = previous.map(str::trim).filter(|p| !p.is_empty()).map(|p| p.chars().collect()).unwrap_or_default();
    prompt.extend(&previous[previous.len().saturating_sub(CONTEXT_MAX_CHARS)..]);
    let prompt: String = prompt.chars().take(PROMPT_MAX_CHARS).collect();
    (!prompt.trim().is_empty()).then_some(prompt)
}
/// 识别阶段：调用 ASR 转写一个语音段，过滤幻觉后发出 interim 事件并返回待翻译段。
/// 开启自动分段时，按标点把整段文本拆成多条字幕，并按字符数比例切分音频采样（适用于所有非流式模型：Whisper、OpenAI、Qwen3-ASR 等）。
pub(crate) async fn recognize_segment(samples: Vec<f32>, ctx: &WorkerContext, interim_id: &mut u64, state: &mut AsrSessionState) -> Vec<RecognizedSegment> {
    if ctx.is_cancelled() { return Vec::new(); }
    let duration_ms = (samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
    let ts_ms = Utc::now().timestamp_millis();
    let started = Instant::now();
    let _guard = ctx.phase_guard(PhaseKind::Asr);
    let explicit_lang = asr_language(&ctx.cfg.source_lang);
    let language = explicit_lang.clone().or_else(|| state.locked_language.as_deref().and_then(iso639_1).map(str::to_string));
    // auto 且尚未锁定语言时不附加中文提示，避免英文音频被中文提示词带偏；锁定为中文后持续使用简体提示。
    let simplified = match ctx.cfg.source_lang.as_str() {
        "zh-CN" => true,
        "zh-TW" => false,
        "auto" => language.as_deref().is_some_and(|l| l == "zh"),
        _ => false,
    };
    let prompt = compose_asr_prompt(simplified, state.last_accepted.as_deref());
    let input = AsrInput { wav: encode_wav_16k_mono(&samples), language, prompt };
    let asr_started = Instant::now();
    let asr_out = match ctx.cfg.asr.transcribe(input).await { Ok(out) => out, Err(err) => { ctx.emit_error("识别", err.to_string()); return Vec::new(); } };
    let asr_ms = (asr_started.elapsed().as_millis().min(u32::MAX as u128) as u32).max(1);
    if ctx.is_cancelled() { return Vec::new(); }
    // 自动检测只在会话首段判定一次并锁定，避免短段逐段误判语言，也省掉每次额外的语言检测编码。
    if explicit_lang.is_none() && state.locked_language.is_none() && duration_ms >= 1000 {
        if let Some(detected) = asr_out.detected_language.as_ref().filter(|d| !d.is_empty()) { state.locked_language = Some(detected.clone()); }
    }
    let Some(text) = filter_transcript(&asr_out.text, state.last_accepted.as_deref()) else { return Vec::new(); };
    let detected_lang = if ctx.cfg.source_lang == "auto" { asr_out.detected_language.clone() } else { Some(ctx.cfg.source_lang.clone()) };
    state.last_accepted = Some(text.clone());
    *interim_id += 1;
    let first_id = *interim_id;
    {
        let _gate = ctx.cfg.commit_gate.lock().unwrap();
        if ctx.is_cancelled() { return Vec::new(); }
        (ctx.cfg.sink)(PipelineEvent::Interim(InterimSubtitle { session_id: ctx.session_id, interim_id: first_id, ts_ms, original: text.clone(), detected_lang: detected_lang.clone(), duration_ms, translated: None, target_lang: None }));
    }
    if ctx.is_cancelled() { return Vec::new(); }
    let pieces = if ctx.cfg.shared.auto_segment.load(Ordering::SeqCst) {
        split_text_pieces(&text, samples.len())
    } else {
        vec![TextPiece { text: text.clone(), start_sample: 0, end_sample: samples.len() }]
    };
    if pieces.len() == 1 {
        let piece = pieces.into_iter().next().unwrap_or(TextPiece { text: text.clone(), start_sample: 0, end_sample: samples.len() });
        let piece_text = if piece.text.is_empty() { text } else { piece.text };
        return vec![RecognizedSegment { interim_id: first_id, ts_ms, text: piece_text, detected_lang, duration_ms, samples, started, asr_ms, endpoint_wait_ms: 0 }];
    }
    let total_samples = samples.len().max(1);
    let audio_start_ms = ts_ms - i64::from(duration_ms);
    let mut out = Vec::with_capacity(pieces.len());
    for (index, piece) in pieces.into_iter().enumerate() {
        let id = if index == 0 { first_id } else { *interim_id += 1; *interim_id };
        let start = piece.start_sample.min(samples.len());
        let end = piece.end_sample.min(samples.len()).max(start);
        let piece_samples = samples[start..end].to_vec();
        let piece_duration_ms = (piece_samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
        let piece_ts_ms = audio_start_ms + (start * 1000 / TARGET_SAMPLE_RATE as usize) as i64;
        let piece_asr_ms = ((u64::from(asr_ms) * piece_samples.len() as u64 / total_samples as u64).max(1)).min(u64::from(u32::MAX)) as u32;
        out.push(RecognizedSegment { interim_id: id, ts_ms: piece_ts_ms, text: piece.text, detected_lang: detected_lang.clone(), duration_ms: piece_duration_ms, samples: piece_samples, started, asr_ms: piece_asr_ms, endpoint_wait_ms: 0 });
    }
    out
}
/// 一次翻译计划：主目标 + 去重后的次目标。
pub(crate) struct TranslationPlan { pub primary: String, pub secondary: Option<String> }
pub(crate) struct TranslationOutcome { pub primary: AppResult<String>, pub secondary: Option<AppResult<String>>, pub translate_ms: u32 }
/// 统一映射翻译结果：次要目标失败回退旧值（若允许保留）。
pub(crate) struct MappedOutcome { pub primary: AppResult<String>, pub secondary: Option<String>, pub translate_ms: u32 }
pub(crate) fn map_outcome(outcome: TranslationOutcome, previous_secondary: Option<String>, keep_secondary_when_unset: bool, mut on_secondary: impl FnMut(&AppError)) -> MappedOutcome {
    let secondary = match outcome.secondary {
        Some(Ok(text)) => Some(text),
        Some(Err(err)) => { on_secondary(&err); previous_secondary }
        None if keep_secondary_when_unset => previous_secondary,
        None => None,
    };
    MappedOutcome { primary: outcome.primary, secondary, translate_ms: outcome.translate_ms }
}
/// 按双向设置生成翻译计划：与主目标相同的次目标不重复翻译。
pub(crate) fn plan_translation(target: &str, secondary: Option<&str>) -> TranslationPlan {
    let primary = target.to_string();
    let secondary = secondary.filter(|lang| !lang.eq_ignore_ascii_case(&primary)).map(str::to_string);
    TranslationPlan { primary, secondary }
}
/// 执行一次完整翻译：主目标与次目标并发请求；相同目标复用结果、与源语言相同的目标直接复用原文。
pub(crate) async fn execute_translation(translator: &Arc<dyn TranslateProvider>, text: &str, source_lang: &str, detected_lang: Option<&str>, plan: &TranslationPlan, context: &[String]) -> TranslationOutcome {
    let started = Instant::now();
    let source_for_match = detected_lang.or_else(|| (source_lang != "auto").then_some(source_lang));
    let same = |candidate: &str| source_for_match.is_some_and(|source| source.eq_ignore_ascii_case(candidate));
    let mut targets: Vec<String> = Vec::new();
    for target in std::iter::once(plan.primary.as_str()).chain(plan.secondary.as_deref()) {
        if !same(target) && !targets.iter().any(|existing| existing.eq_ignore_ascii_case(target)) { targets.push(target.to_string()); }
    }
    let results = futures_util::future::join_all(targets.iter().map(|target| translator.translate(TranslateRequest { text: text.to_string(), source: source_lang.to_string(), target: target.clone(), context: context.to_vec() }))).await;
    // 错误以 (provider, message, retryable) 保存，便于相同目标的复用结果时重建错误（AppError 不实现 Clone）。
    type StoredError = (String, String, bool);
    let outputs: Vec<(String, Result<String, StoredError>)> = results.into_iter().zip(targets).map(|(result, target)| {
        let mapped = match result {
            Ok(output) => Ok(output.text),
            Err(AppError::Provider { provider, message, retryable }) => Err((provider, message, retryable)),
            Err(other) => Err((String::new(), other.to_string(), other.is_retryable())),
        };
        (target, mapped)
    }).collect();
    let lookup = |target: &str| -> AppResult<String> {
        if same(target) { return Ok(text.to_string()); }
        match outputs.iter().find(|(candidate, _)| candidate.eq_ignore_ascii_case(target)) {
            Some((_, Ok(text))) => Ok(text.clone()),
            Some((_, Err((provider, message, retryable)))) => Err(AppError::Provider { provider: provider.clone(), message: message.clone(), retryable: *retryable }),
            None => Err(AppError::Provider { provider: "translate".into(), message: format!("缺少目标语言 {target} 的翻译结果"), retryable: false }),
        }
    };
    let primary = lookup(&plan.primary);
    let secondary = plan.secondary.as_deref().map(lookup);
    let translate_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
    TranslationOutcome { primary, secondary, translate_ms }
}
/// 翻译阶段：翻译（仅识别时跳过）→ 落库并发出 Subtitle 事件。
pub(crate) async fn translate_and_persist(segment: RecognizedSegment, ctx: &WorkerContext, state: &mut TranslateSessionState) {
    if ctx.is_cancelled() { return; }
    let _guard = ctx.phase_guard(PhaseKind::Translate);
    let translation = ctx.cfg.shared.translation.read().unwrap().clone();
    let (translated, translated_secondary, translate_ms, translation_skipped) = if let Some(provider) = &translation.provider {
        let plan = translation.plan();
        let context = state.context_lines();
        let outcome = execute_translation(provider, &segment.text, &ctx.cfg.source_lang, segment.detected_lang.as_deref(), &plan, &context).await;
        let mapped = map_outcome(outcome, None, false, |err| ctx.emit_error("翻译", err.to_string()));
        let translated = match mapped.primary { Ok(text) => Some(text), Err(err) => { ctx.emit_error("翻译", err.to_string()); None } };
        (translated, mapped.secondary, mapped.translate_ms, false)
    } else {
        (None, None, 0, true)
    };
    if ctx.is_cancelled() { return; }
    let latency_ms = (segment.started.elapsed().as_millis().min(u32::MAX as u128) as u32).saturating_add(segment.endpoint_wait_ms);
    let target_lang = (!translation_skipped).then(|| translation.target.clone());
    let _gate = ctx.cfg.commit_gate.lock().unwrap();
    if ctx.is_cancelled() { return; }
    if !ctx.cfg.raw_recording {
        if let Some(writer) = &ctx.cfg.audio_writer { writer.append(&segment.samples); }
    }
    let id = if ctx.cfg.persist.load(Ordering::SeqCst) {
        match ctx.cfg.history.add_segment(ctx.session_id, NewSegment {
            ts_ms: segment.ts_ms, original: &segment.text, translated: translated.as_deref(), translated_secondary: translated_secondary.as_deref(),
            detected_lang: segment.detected_lang.as_deref(), target_lang: target_lang.as_deref(), duration_ms: segment.duration_ms,
            latency_ms, edited: false, translation_skipped, asr_ms: segment.asr_ms, translate_ms,
        }) {
            Ok(id) => id,
            Err(err) => { ctx.emit_error("存储", err.to_string()); return; }
        }
    } else {
        // 隐私模式下不落库，用负数本地序号保持前端列表 key 唯一。
        -(segment.interim_id as i64)
    };
    state.record(&segment.text, translated.as_deref().or(translated_secondary.as_deref()));
    (ctx.cfg.sink)(PipelineEvent::Subtitle {
        segment: SubtitleSegment {
            id, session_id: ctx.session_id, ts_ms: segment.ts_ms, original: segment.text, translated, translated_secondary,
            detected_lang: segment.detected_lang, target_lang, duration_ms: segment.duration_ms, latency_ms,
            edited: false, translation_skipped, asr_ms: segment.asr_ms, translate_ms,
        },
        interim_id: segment.interim_id,
    });
}
