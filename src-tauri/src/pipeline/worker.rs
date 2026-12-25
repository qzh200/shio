//! 单个语音段的识别、翻译与落库处理。

use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::Utc;

use crate::audio::pcm::{encode_wav_16k_mono, TARGET_SAMPLE_RATE};
use crate::domain::language::iso639_1;
use crate::domain::subtitle::{PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::{AsrInput, AsrProvider, TranslateProvider, TranslateRequest};
use crate::storage::history_store::HistoryStore;

use super::{EventSink, PipelineEvent};

pub(crate) struct WorkerContext {
    pub asr: Arc<dyn AsrProvider>,
    pub translator: Arc<dyn TranslateProvider>,
    pub history: Arc<dyn HistoryStore>,
    pub sink: EventSink,
    pub state: Arc<Mutex<PipelineState>>,
    pub session_id: i64,
    pub source_lang: String,
    pub target_lang: String,
}

impl WorkerContext {
    fn emit_state(&self, phase: PipelinePhase) {
        let state = PipelineState {
            running: true,
            session_id: Some(self.session_id),
            phase,
            error: None,
        };
        *self.state.lock().unwrap() = state.clone();
        (self.sink)(PipelineEvent::State(state));
    }
}

pub(crate) async fn process_segment(samples: Vec<f32>, ctx: &WorkerContext) {
    let duration_ms = (samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
    let ts_ms = Utc::now().timestamp_millis();
    let started = Instant::now();

    ctx.emit_state(PipelinePhase::Recognizing);
    let wav = encode_wav_16k_mono(&samples);
    let language = if ctx.source_lang == "auto" {
        None
    } else {
        iso639_1(&ctx.source_lang).map(str::to_string)
    };
    let asr_out = match ctx.asr.transcribe(AsrInput { wav, language }).await {
        Ok(out) => out,
        Err(err) => {
            (ctx.sink)(PipelineEvent::Error {
                phase: "识别".into(),
                message: err.to_string(),
            });
            ctx.emit_state(PipelinePhase::Listening);
            return;
        }
    };
    let text = asr_out.text.trim();
    if text.is_empty() {
        ctx.emit_state(PipelinePhase::Listening);
        return;
    }

    ctx.emit_state(PipelinePhase::Translating);
    let translated = match ctx
        .translator
        .translate(TranslateRequest {
            text: text.to_string(),
            source: ctx.source_lang.clone(),
            target: ctx.target_lang.clone(),
        })
        .await
    {
        Ok(out) => Some(out.text),
        Err(err) => {
            (ctx.sink)(PipelineEvent::Error {
                phase: "翻译".into(),
                message: err.to_string(),
            });
            None
        }
    };
    let latency_ms = started.elapsed().as_millis() as u32;
    let detected_lang = asr_out.detected_language;

    match ctx.history.add_segment(
        ctx.session_id,
        ts_ms,
        text,
        translated.as_deref(),
        detected_lang.as_deref(),
        duration_ms,
        latency_ms,
    ) {
        Ok(id) => {
            (ctx.sink)(PipelineEvent::Subtitle(SubtitleSegment {
                id,
                session_id: ctx.session_id,
                ts_ms,
                original: text.to_string(),
                translated,
                detected_lang,
                duration_ms,
                latency_ms,
            }));
        }
        Err(err) => {
            (ctx.sink)(PipelineEvent::Error {
                phase: "存储".into(),
                message: err.to_string(),
            });
        }
    }
    ctx.emit_state(PipelinePhase::Listening);
}
