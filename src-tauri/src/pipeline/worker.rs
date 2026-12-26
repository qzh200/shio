//! 单个语音段的识别、翻译与落库处理。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::Utc;

use crate::audio::pcm::{encode_wav_16k_mono, TARGET_SAMPLE_RATE};
use crate::domain::language::iso639_1;
use crate::domain::subtitle::{InterimSubtitle, PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::{AsrInput, AsrProvider, TranslateProvider, TranslateRequest};
use crate::storage::history_store::HistoryStore;

use super::{EventSink, PipelineEvent};

pub(crate) struct WorkerContext {
    pub asr: Arc<dyn AsrProvider>,
    pub translator: Arc<dyn TranslateProvider>,
    pub history: Arc<dyn HistoryStore>,
    pub sink: EventSink,
    pub state: Arc<Mutex<PipelineState>>,
    /// 停止标记：停止后任何 `.await` 返回都不再落库或发事件。
    pub cancel: Arc<AtomicBool>,
    /// 提交门：与 `Pipeline::stop` 置位取消标记互斥，使提交阶段与停止原子化。
    pub commit_gate: Arc<Mutex<()>>,
    pub session_id: i64,
    pub source_lang: String,
    pub target_lang: String,
}

impl WorkerContext {
    fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    fn emit_state(&self, phase: PipelinePhase) {
        if self.is_cancelled() {
            return;
        }
        let state = PipelineState {
            running: true,
            session_id: Some(self.session_id),
            phase,
            error: None,
        };
        *self.state.lock().unwrap() = state.clone();
        (self.sink)(PipelineEvent::State(state));
    }

    fn emit_error(&self, phase: &str, message: String) {
        if self.is_cancelled() {
            return;
        }
        (self.sink)(PipelineEvent::Error {
            phase: phase.into(),
            message,
        });
    }
}

pub(crate) async fn process_segment(samples: Vec<f32>, ctx: &WorkerContext, interim_id: u64) {
    if ctx.is_cancelled() {
        return;
    }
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
            if ctx.is_cancelled() {
                return;
            }
            ctx.emit_error("识别", err.to_string());
            ctx.emit_state(PipelinePhase::Listening);
            return;
        }
    };
    if ctx.is_cancelled() {
        return;
    }
    let text = asr_out.text.trim();
    if text.is_empty() {
        ctx.emit_state(PipelinePhase::Listening);
        return;
    }

    // 识别成功、翻译开始前先推送临时字幕，前端据此展示「翻译中…」。
    // 与停止标记共用提交门：停止置位后不会再发出临时字幕。
    {
        let _gate = ctx.commit_gate.lock().unwrap();
        if ctx.is_cancelled() {
            return;
        }
        (ctx.sink)(PipelineEvent::Interim(InterimSubtitle {
            session_id: ctx.session_id,
            interim_id,
            ts_ms,
            original: text.to_string(),
            detected_lang: asr_out.detected_language.clone(),
            duration_ms,
        }));
    }
    if ctx.is_cancelled() {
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
            if ctx.is_cancelled() {
                return;
            }
            ctx.emit_error("翻译", err.to_string());
            None
        }
    };
    if ctx.is_cancelled() {
        return;
    }
    let latency_ms = started.elapsed().as_millis() as u32;
    let detected_lang = asr_out.detected_language;

    // 最终落库、字幕事件与回到监听态在同一提交门内完成：停止置位也必须先取得该门，
    // 因此不会出现「已写库但字幕未推送」或停止后的迟到事件。门内没有 `.await`。
    let _gate = ctx.commit_gate.lock().unwrap();
    if ctx.is_cancelled() {
        return;
    }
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
        Err(err) => ctx.emit_error("存储", err.to_string()),
    }
    ctx.emit_state(PipelinePhase::Listening);
}
