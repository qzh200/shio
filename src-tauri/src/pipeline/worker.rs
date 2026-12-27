//! 语音段的识别、翻译与落库处理：识别与翻译拆成两阶段，由不同任务并发执行。
use super::filter::filter_transcript;
use super::{asr_language, context_line, session_state, EventSink, PipelineEvent};
use crate::audio::pcm::{encode_wav_16k_mono, TARGET_SAMPLE_RATE};
use crate::audio::segmenter::SegmenterConfig;
use crate::audio::RawAudioSink;
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::iso639_1;
use crate::domain::settings::DiarizationSettings;
use crate::domain::subtitle::{InterimSubtitle, NewSegment, PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::speaker::SpeakerTracker;
use crate::providers::{AsrInput, AsrProvider, StreamingRecognizer, TranslateOutput, TranslateProvider, TranslateRequest};
use crate::storage::history_store::HistoryStore;
use chrono::Utc;
use std::collections::{BTreeMap, VecDeque};
use std::io::BufWriter;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Instant;
const SIMPLIFIED_HINT: &str = "以下是普通话的句子。";
const PROMPT_MAX_CHARS: usize = 600;
const CONTEXT_MAX_CHARS: usize = 160;
/// 运行中可热更新的设置：分段阈值、提示词、翻译开关/目标语言、双向开关与翻译器。
pub(crate) struct SharedConfig {
    pub segmenter: RwLock<SegmenterConfig>,
    pub asr_prompt: RwLock<Option<String>>,
    pub target_lang: RwLock<String>,
    pub secondary_target_lang: RwLock<String>,
    pub bidirectional: AtomicBool,
    pub translator: RwLock<Arc<dyn TranslateProvider>>,
    pub translation_enabled: AtomicBool,
    pub memory_enabled: AtomicBool,
    pub extra_target_langs: RwLock<Vec<String>>,
    pub speculative: AtomicBool,
    pub speaker_languages: RwLock<BTreeMap<String, String>>,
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
    /// 原始采样录音：录音器已挂到采集源上（原始采样率），worker 不再追加 16k 分段采样。
    pub raw_recording: bool,
    pub diarization: DiarizationSettings,
}
/// 会话录音：按设定采样率把单声道采样追加写入 `~/.shio/audio/session-<id>.wav`。
/// 普通模式写 16k 分段采样；`record_original_quality` 时由采集源在重采样前直接写入原始采样率数据。
pub(crate) struct SessionAudioWriter {
    inner: Mutex<Option<hound::WavWriter<BufWriter<std::fs::File>>>>,
}
impl SessionAudioWriter {
    pub(crate) fn create_in(dir: &std::path::Path, session_id: i64, sample_rate: u32) -> AppResult<Self> {
        std::fs::create_dir_all(dir)?;
        Self::create_at(&dir.join(format!("session-{session_id}.wav")), sample_rate)
    }
    pub(crate) fn create_at(path: &std::path::Path, sample_rate: u32) -> AppResult<Self> {
        let sample_rate = sample_rate.max(1);
        if let Some(parent) = path.parent().filter(|parent| !parent.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)?;
        }
        let spec = hound::WavSpec { channels: 1, sample_rate, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let file = std::fs::File::create(path)?;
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
impl RawAudioSink for SessionAudioWriter {
    fn write_native(&self, samples: &[f32]) {
        self.append(samples);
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
    pub(crate) fn context_lines(&self) -> Vec<String> {
        self.recent_pairs.iter().map(|(original, translated)| context_line(original, translated)).collect()
    }
    pub(crate) fn record(&mut self, original: &str, translated: Option<&str>) {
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
    pub asr_ms: u32,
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
/// 识别阶段：调用 ASR 转写一个语音段，过滤幻觉后发出 interim 事件并返回待翻译段。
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
    let asr_started = Instant::now();
    let asr_out = match ctx.cfg.asr.transcribe(input).await {
        Ok(out) => out,
        Err(err) => {
            ctx.emit_error("识别", err.to_string());
            return None;
        }
    };
    let asr_ms = (asr_started.elapsed().as_millis().min(u32::MAX as u128) as u32).max(1);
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
            translated: None,
            target_lang: None,
        }));
    }
    if ctx.is_cancelled() {
        return None;
    }
    Some(RecognizedSegment { interim_id, ts_ms, text, detected_lang, duration_ms, samples, started, asr_ms })
}
/// 一次翻译计划：有效主目标（说话人语言映射优先）+ 去重后的次目标 + 按设置顺序排列的额外目标。
pub(crate) struct TranslationPlan {
    pub primary: String,
    pub secondary: Option<String>,
    pub extras: Vec<String>,
}
pub(crate) struct TranslationOutcome {
    pub primary: AppResult<String>,
    pub secondary: Option<AppResult<String>>,
    pub extras: Vec<AppResult<String>>,
    pub translate_ms: u32,
}
/// 按说话人语言映射与双向设置生成翻译计划：主目标被说话人映射覆盖；与主目标相同的次目标/额外目标不重复翻译。
pub(crate) fn plan_translation(
    target: &str,
    secondary: Option<&str>,
    extras: &[String],
    speaker_lang: Option<&str>,
) -> TranslationPlan {
    let primary = speaker_lang.map(str::trim).filter(|lang| !lang.is_empty()).unwrap_or(target).to_string();
    let secondary = secondary.filter(|lang| !lang.eq_ignore_ascii_case(&primary)).map(str::to_string);
    TranslationPlan { primary, secondary, extras: extras.to_vec() }
}
/// 用量记录入口：隐私模式（`persist=false`）跳过写库。
#[derive(Clone, Copy)]
pub(crate) struct UsageSink<'a> {
    pub history: &'a dyn HistoryStore,
    pub persist: bool,
    pub memory_enabled: bool,
}
/// 单次真实翻译并记录用量（服务商、字符数、tokens、耗时、成功与否）。
pub(crate) async fn translate_with_usage(
    translator: &Arc<dyn TranslateProvider>,
    usage: UsageSink<'_>,
    text: &str,
    source_lang: &str,
    target: &str,
    context: &[String],
) -> AppResult<TranslateOutput> {
    if usage.memory_enabled {
        match usage.history.lookup_translation_memory(text, target) {
            Ok(Some(hit)) => {
                return Ok(TranslateOutput {
                    text: hit,
                    detected_source: None,
                    provider: Some("memory".into()),
                    tokens_in: None,
                    tokens_out: None,
                });
            }
            Ok(None) => {}
            Err(err) => log::warn!("查询翻译记忆失败，回退到翻译服务商：{err}"),
        }
    }
    let started = Instant::now();
    let result = translator
        .translate(TranslateRequest { text: text.to_string(), source: source_lang.to_string(), target: target.to_string(), context: context.to_vec() })
        .await;
    let elapsed_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
    if usage.persist {
        let chars = text.chars().count() as u64;
        let (provider, tokens_in, tokens_out, success) = match &result {
            Ok(output) => (output.provider.clone().unwrap_or_else(|| translator.name().to_string()), output.tokens_in, output.tokens_out, true),
            Err(_) => (String::new(), None, None, false),
        };
        if let Err(err) = usage.history.record_usage(&provider, chars, tokens_in, tokens_out, elapsed_ms, success) {
            log::warn!("记录翻译用量失败：{err}");
        }
    }
    result
}
/// 执行一次完整翻译：主目标、次目标与全部额外目标并发请求；相同目标复用结果、与源语言相同的目标直接复用原文。
pub(crate) async fn execute_translation(
    translator: &Arc<dyn TranslateProvider>,
    usage: UsageSink<'_>,
    text: &str,
    source_lang: &str,
    detected_lang: Option<&str>,
    plan: &TranslationPlan,
    context: &[String],
) -> TranslationOutcome {
    let started = Instant::now();
    let source_for_match = detected_lang.or_else(|| (source_lang != "auto").then_some(source_lang));
    let same = |candidate: &str| source_for_match.is_some_and(|source| source.eq_ignore_ascii_case(candidate));
    let mut targets: Vec<String> = Vec::new();
    {
        let mut add_target = |target: &str| {
            if !same(target) && !targets.iter().any(|existing| existing.eq_ignore_ascii_case(target)) {
                targets.push(target.to_string());
            }
        };
        add_target(&plan.primary);
        if let Some(secondary) = &plan.secondary {
            add_target(secondary);
        }
        for extra in &plan.extras {
            add_target(extra);
        }
    }
    let futures: Vec<_> = targets
        .iter()
        .map(|target| {
            translate_with_usage(
                translator,
                UsageSink { history: usage.history, persist: usage.persist, memory_enabled: usage.memory_enabled },
                text,
                source_lang,
                target,
                context,
            )
        })
        .collect();
    // 错误以 (provider, message, retryable) 保存，便于相同目标的复用结果时重建错误（AppError 不实现 Clone）。
    type StoredError = (String, String, bool);
    let outputs: Vec<(String, Result<String, StoredError>)> = futures_util::future::join_all(futures)
        .await
        .into_iter()
        .zip(targets)
        .map(|(result, target)| {
            let mapped = match result {
                Ok(output) => Ok(output.text),
                Err(AppError::Provider { provider, message, retryable }) => Err((provider, message, retryable)),
                Err(other) => Err((String::new(), other.to_string(), other.is_retryable())),
            };
            (target, mapped)
        })
        .collect();
    let lookup = |target: &str| -> AppResult<String> {
        if same(target) {
            return Ok(text.to_string());
        }
        match outputs.iter().find(|(candidate, _)| candidate.eq_ignore_ascii_case(target)) {
            Some((_, Ok(text))) => Ok(text.clone()),
            Some((_, Err((provider, message, retryable)))) => Err(AppError::Provider { provider: provider.clone(), message: message.clone(), retryable: *retryable }),
            None => Err(AppError::Provider { provider: "translate".into(), message: format!("缺少目标语言 {target} 的翻译结果"), retryable: false }),
        }
    };
    let primary = lookup(&plan.primary);
    let secondary = plan.secondary.as_deref().map(&lookup);
    let extras = plan.extras.iter().map(|target| lookup(target)).collect();
    let translate_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
    TranslationOutcome { primary, secondary, extras, translate_ms }
}
/// 翻译阶段：说话人识别（声纹命名/语言映射）→ 翻译（仅识别时跳过）→ 落库并发出 Subtitle 事件。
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

    // 1. 说话人识别先于翻译：声纹命中时使用已知姓名，并据此应用说话人语言映射。
    let speaker_match = speaker_tracker.as_mut().and_then(|tracker| tracker.identify_with_embedding(&segment.samples));
    let mut speaker = speaker_match.as_ref().map(|matched| matched.label.clone());
    let embedding = speaker_match.as_ref().map(|matched| matched.embedding.clone());
    if ctx.cfg.persist && ctx.cfg.diarization.voiceprint_enabled {
        if let Some(embedding) = &embedding {
            match ctx.cfg.history.match_voiceprint(embedding, ctx.cfg.diarization.threshold) {
                Ok(Some(name)) => speaker = Some(name),
                Ok(None) => {}
                Err(err) => log::warn!("匹配声纹失败：{err}"),
            }
        }
    }

    let translation_enabled = ctx.cfg.shared.translation_enabled.load(Ordering::SeqCst);
    let default_target = ctx.cfg.shared.target_lang.read().unwrap().clone();
    let secondary_target = ctx.cfg.shared.secondary_target_lang.read().unwrap().clone();
    let bidirectional = ctx.cfg.shared.bidirectional.load(Ordering::SeqCst);
    let extra_targets = ctx.cfg.shared.extra_target_langs.read().unwrap().clone();
    let speaker_lang = speaker.as_ref().and_then(|name| ctx.cfg.shared.speaker_languages.read().unwrap().get(name).cloned());
    let effective_target = speaker_lang.clone().unwrap_or_else(|| default_target.clone());

    let (translated, translated_secondary, translated_extra, translate_ms, translation_skipped) = if translation_enabled {
        let plan = plan_translation(&effective_target, bidirectional.then_some(secondary_target.as_str()), &extra_targets, speaker_lang.as_deref());
        let context = state.context_lines();
        let usage = UsageSink {
            history: ctx.cfg.history.as_ref(),
            persist: ctx.cfg.persist,
            memory_enabled: ctx.cfg.shared.memory_enabled.load(Ordering::SeqCst),
        };
        let outcome = execute_translation(&translator, usage, &segment.text, &ctx.cfg.source_lang, segment.detected_lang.as_deref(), &plan, &context).await;
        let translated = match outcome.primary {
            Ok(text) => Some(text),
            Err(err) => {
                ctx.emit_error("翻译", err.to_string());
                None
            }
        };
        let translated_secondary = match outcome.secondary {
            Some(Ok(text)) => Some(text),
            Some(Err(err)) => {
                ctx.emit_error("翻译", err.to_string());
                None
            }
            None => None,
        };
        let translated_extra: Vec<String> = outcome
            .extras
            .into_iter()
            .map(|result| match result {
                Ok(text) => text,
                Err(err) => {
                    // 额外目标失败不影响主字幕段，只记录用量失败（translate_with_usage 已写）。
                    log::warn!("额外目标语言翻译失败：{err}");
                    String::new()
                }
            })
            .collect();
        (translated, translated_secondary, translated_extra, outcome.translate_ms, false)
    } else {
        (None, None, Vec::new(), 0, true)
    };
    if ctx.is_cancelled() {
        return;
    }
    let latency_ms = segment.started.elapsed().as_millis() as u32;
    let target_lang = if translation_skipped { None } else { Some(effective_target.clone()) };
    let _gate = ctx.commit_gate.lock().unwrap();
    if ctx.is_cancelled() {
        return;
    }
    if !ctx.cfg.raw_recording {
        if let Some(writer) = &ctx.cfg.audio_writer {
            writer.append(&segment.samples);
        }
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
                target_lang: target_lang.as_deref(),
                speaker: speaker.as_deref(),
                duration_ms: segment.duration_ms,
                latency_ms,
                translated_extra: &translated_extra,
                edited: false,
                translation_skipped,
                asr_ms: segment.asr_ms,
                translate_ms,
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
    if ctx.cfg.persist && ctx.cfg.diarization.enabled && id > 0 {
        if let Some(embedding) = &embedding {
            if let Err(err) = ctx.cfg.history.set_segment_embedding(id, embedding) {
                log::warn!("写入说话人嵌入失败：{err}");
            }
        }
    }
    state.record(&segment.text, translated.as_deref().or(translated_secondary.as_deref()));
    (ctx.cfg.sink)(PipelineEvent::Subtitle(SubtitleSegment {
        id,
        session_id: ctx.session_id,
        ts_ms: segment.ts_ms,
        original: segment.text,
        translated,
        translated_secondary,
        detected_lang: segment.detected_lang,
        target_lang,
        speaker,
        duration_ms: segment.duration_ms,
        latency_ms,
        translated_extra,
        edited: false,
        translation_skipped,
        asr_ms: segment.asr_ms,
        translate_ms,
    }));
}
