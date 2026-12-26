//! 字幕、会话摘要与管线状态的数据模型（与前端 camelCase 对齐）。

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleSegment {
    pub id: i64,
    pub session_id: i64,
    pub ts_ms: i64,
    pub original: String,
    pub translated: Option<String>,
    pub detected_lang: Option<String>,
    pub duration_ms: u32,
    pub latency_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: i64,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub source_lang: String,
    pub target_lang: String,
    pub title: Option<String>,
    pub favorite: bool,
    pub segment_count: u32,
    pub preview: Option<String>,
}

/// 语音识别已完成、翻译尚未返回的临时字幕（`subtitle-interim` 事件）。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterimSubtitle {
    pub session_id: i64,
    pub interim_id: u64,
    pub ts_ms: i64,
    pub original: String,
    pub detected_lang: Option<String>,
    pub duration_ms: u32,
}

/// 历史全文搜索结果：命中的会话、其中命中的字幕段与命中数。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSearchResult {
    pub session: SessionSummary,
    pub matches: Vec<SubtitleSegment>,
    pub match_count: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineState {
    pub running: bool,
    pub session_id: Option<i64>,
    pub phase: PipelinePhase,
    pub error: Option<String>,
}

impl PipelineState {
    pub fn idle() -> Self {
        Self {
            running: false,
            session_id: None,
            phase: PipelinePhase::Idle,
            error: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PipelinePhase {
    Idle,
    Listening,
    Paused,
    Recognizing,
    Translating,
    Error,
}
