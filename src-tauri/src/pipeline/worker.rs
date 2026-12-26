//! 单个语音段的识别、过滤、翻译与落库处理。
use super::filter::filter_transcript;
use super::{asr_language, context_line, session_state, EventSink, PipelineEvent};
use crate::audio::pcm::{encode_wav_16k_mono, TARGET_SAMPLE_RATE};
use crate::domain::subtitle::{InterimSubtitle, PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::{AsrInput, AsrProvider, TranslateProvider, TranslateRequest};
use crate::storage::history_store::HistoryStore;
use chrono::Utc;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
#[derive(Default)]
pub(crate) struct WorkerSessionState {
    recent_pairs: VecDeque<(String, String)>,
    last_accepted: Option<String>,
}
impl WorkerSessionState {
    fn context_lines(&self) -> Vec<String> {
        let pairs = &self.recent_pairs;
        pairs.iter().map(|(o, t)| context_line(o, t)).collect()
    }
    fn record(&mut self, original: &str, translated: Option<&str>) {
        let Some(translated) = translated else {
            return;
        };
        if self.recent_pairs.len() == 2 {
            self.recent_pairs.pop_front();
        }
        self.recent_pairs.push_back((original.to_string(), translated.to_string()));
    }
}
pub(crate) struct WorkerConfig {
    pub asr: Arc<dyn AsrProvider>,
    pub translator: Arc<dyn TranslateProvider>,
    pub history: Arc<dyn HistoryStore>,
    pub sink: EventSink,
    pub state: Arc<Mutex<PipelineState>>,
    pub source_lang: String,
    pub target_lang: String,
    pub asr_prompt: Option<String>,
}
pub(crate) struct WorkerContext {
    pub cfg: Arc<WorkerConfig>,
    pub cancel: Arc<AtomicBool>,
    pub paused: Arc<AtomicBool>,
    pub commit_gate: Arc<Mutex<()>>,
    pub session_id: i64,
}
impl WorkerContext {
    fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }
    fn emit_state(&self, phase: PipelinePhase) {
        if self.is_cancelled() {
            return;
        }
        let phase = match phase {
            PipelinePhase::Listening | PipelinePhase::Recognizing | PipelinePhase::Translating if self.paused.load(Ordering::SeqCst) => PipelinePhase::Paused,
            other => other,
        };
        let state = session_state(self.session_id, phase);
        *self.cfg.state.lock().unwrap() = state.clone();
        (self.cfg.sink)(PipelineEvent::State(state));
    }
    fn emit_error(&self, phase: &str, message: String) {
        if !self.is_cancelled() {
            (self.cfg.sink)(PipelineEvent::Error { phase: phase.into(), message });
        }
    }
}
pub(crate) async fn process_segment(samples: Vec<f32>, ctx: &WorkerContext, interim_id: u64, session: &mut WorkerSessionState) {
    if ctx.is_cancelled() {
        return;
    }
    let duration_ms = (samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
    let ts_ms = Utc::now().timestamp_millis();
    let started = Instant::now();
    ctx.emit_state(PipelinePhase::Recognizing);
    let input = AsrInput { wav: encode_wav_16k_mono(&samples), language: asr_language(&ctx.cfg.source_lang), prompt: ctx.cfg.asr_prompt.clone() };
    let asr_out = match ctx.cfg.asr.transcribe(input).await {
        Ok(out) => out,
        Err(err) => {
            ctx.emit_error("识别", err.to_string());
            ctx.emit_state(PipelinePhase::Listening);
            return;
        }
    };
    if ctx.is_cancelled() {
        return;
    }
    let Some(text) = filter_transcript(&asr_out.text, session.last_accepted.as_deref()) else {
        ctx.emit_state(PipelinePhase::Listening);
        return;
    };
    session.last_accepted = Some(text.clone());
    {
        let _gate = ctx.commit_gate.lock().unwrap();
        if ctx.is_cancelled() {
            return;
        }
        (ctx.cfg.sink)(PipelineEvent::Interim(InterimSubtitle {
            session_id: ctx.session_id,
            interim_id,
            ts_ms,
            original: text.clone(),
            detected_lang: asr_out.detected_language.clone(),
            duration_ms,
        }));
    }
    if ctx.is_cancelled() {
        return;
    }
    ctx.emit_state(PipelinePhase::Translating);
    let request = TranslateRequest { text: text.clone(), source: ctx.cfg.source_lang.clone(), target: ctx.cfg.target_lang.clone(), context: session.context_lines() };
    let translated = match ctx.cfg.translator.translate(request).await {
        Ok(out) => Some(out.text),
        Err(err) => {
            ctx.emit_error("翻译", err.to_string());
            None
        }
    };
    if ctx.is_cancelled() {
        return;
    }
    let latency_ms = started.elapsed().as_millis() as u32;
    let detected_lang = asr_out.detected_language;
    let _gate = ctx.commit_gate.lock().unwrap();
    if ctx.is_cancelled() {
        return;
    }
    match ctx.cfg.history.add_segment(ctx.session_id, ts_ms, &text, translated.as_deref(), detected_lang.as_deref(), duration_ms, latency_ms) {
        Ok(id) => {
            session.record(&text, translated.as_deref());
            (ctx.cfg.sink)(PipelineEvent::Subtitle(SubtitleSegment { id, session_id: ctx.session_id, ts_ms, original: text, translated, detected_lang, duration_ms, latency_ms }));
        }
        Err(err) => ctx.emit_error("存储", err.to_string()),
    }
    ctx.emit_state(PipelinePhase::Listening);
}
