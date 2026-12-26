//! 单个语音段的识别、过滤、翻译与落库处理。

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::Utc;

use crate::audio::pcm::{encode_wav_16k_mono, TARGET_SAMPLE_RATE};
use crate::domain::language::iso639_1;
use crate::domain::subtitle::{InterimSubtitle, PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::{AsrInput, AsrProvider, TranslateProvider, TranslateRequest};
use crate::storage::history_store::HistoryStore;

use super::filter::filter_transcript;
use super::{context_line, EventSink, PipelineEvent};

/// 跨语音段保留的会话状态：最近 2 组已完成的（原文, 译文）与上一句已接受原文。
pub(crate) struct WorkerSessionState {
    recent_pairs: VecDeque<(String, String)>,
    last_accepted: Option<String>,
}

impl WorkerSessionState {
    pub(crate) fn new() -> Self {
        Self {
            recent_pairs: VecDeque::new(),
            last_accepted: None,
        }
    }

    /// 最近 2 组上下文行（按时间顺序，格式 `原文 => 译文`）。
    fn context_lines(&self) -> Vec<String> {
        self.recent_pairs
            .iter()
            .map(|(original, translated)| context_line(original, translated))
            .collect()
    }

    fn record(&mut self, original: &str, translated: Option<&str>) {
        let Some(translated) = translated else {
            return;
        };
        if self.recent_pairs.len() == 2 {
            self.recent_pairs.pop_front();
        }
        self.recent_pairs
            .push_back((original.to_string(), translated.to_string()));
    }
}

pub(crate) struct WorkerContext {
    pub asr: Arc<dyn AsrProvider>,
    pub translator: Arc<dyn TranslateProvider>,
    pub history: Arc<dyn HistoryStore>,
    pub sink: EventSink,
    pub state: Arc<Mutex<PipelineState>>,
    /// 停止标记：停止后任何 `.await` 返回都不再落库或发事件。
    pub cancel: Arc<AtomicBool>,
    /// 暂停标记：暂停期间 worker 不把状态改回监听中/识别中/翻译中。
    pub paused: Arc<AtomicBool>,
    /// 提交门：与 `Pipeline::stop` 置位取消标记互斥，使提交阶段与停止原子化。
    pub commit_gate: Arc<Mutex<()>>,
    pub session_id: i64,
    pub source_lang: String,
    pub target_lang: String,
    /// 术语表提示词，传给 ASR。
    pub asr_prompt: Option<String>,
}

impl WorkerContext {
    fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    fn emit_state(&self, phase: PipelinePhase) {
        if self.is_cancelled() {
            return;
        }
        // 暂停期间保持「已暂停」状态，避免在途分段把界面改回监听中/翻译中。
        let phase = if self.is_paused() {
            match phase {
                PipelinePhase::Listening
                | PipelinePhase::Recognizing
                | PipelinePhase::Translating => PipelinePhase::Paused,
                other => other,
            }
        } else {
            phase
        };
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

pub(crate) async fn process_segment(
    samples: Vec<f32>,
    ctx: &WorkerContext,
    interim_id: u64,
    session: &mut WorkerSessionState,
) {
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
    let asr_out = match ctx
        .asr
        .transcribe(AsrInput {
            wav,
            language,
            prompt: ctx.asr_prompt.clone(),
        })
        .await
    {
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
    // 幻觉/重复过滤：过滤后为空视为无语音，不提交临时字幕与数据库。
    let Some(text) = filter_transcript(&asr_out.text, session.last_accepted.as_deref()) else {
        ctx.emit_state(PipelinePhase::Listening);
        return;
    };
    session.last_accepted = Some(text.clone());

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
            original: text.clone(),
            detected_lang: asr_out.detected_language.clone(),
            duration_ms,
        }));
    }
    if ctx.is_cancelled() {
        return;
    }

    ctx.emit_state(PipelinePhase::Translating);
    let context = session.context_lines();
    let translated = match ctx
        .translator
        .translate(TranslateRequest {
            text: text.clone(),
            source: ctx.source_lang.clone(),
            target: ctx.target_lang.clone(),
            context,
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
        &text,
        translated.as_deref(),
        detected_lang.as_deref(),
        duration_ms,
        latency_ms,
    ) {
        Ok(id) => {
            session.record(&text, translated.as_deref());
            (ctx.sink)(PipelineEvent::Subtitle(SubtitleSegment {
                id,
                session_id: ctx.session_id,
                ts_ms,
                original: text,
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
