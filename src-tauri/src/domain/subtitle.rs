//! 字幕、会话摘要与管线状态的数据模型（与前端 camelCase 对齐）。
use serde::{Deserialize, Serialize};
use ts_rs::TS;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleSegment {
    pub id: i64,
    pub session_id: i64,
    pub ts_ms: i64,
    pub original: String,
    pub translated: Option<String>,
    pub translated_secondary: Option<String>,
    pub detected_lang: Option<String>,
    pub target_lang: Option<String>,
    pub speaker: Option<String>,
    pub duration_ms: u32,
    pub latency_ms: u32,
    pub translated_extra: Vec<String>,
    pub edited: bool,
    pub translation_skipped: bool,
    pub asr_ms: u32,
    pub translate_ms: u32,
}
/// 写入新字幕段时的完整字段集合。
pub struct NewSegment<'a> {
    pub ts_ms: i64,
    pub original: &'a str,
    pub translated: Option<&'a str>,
    pub translated_secondary: Option<&'a str>,
    pub detected_lang: Option<&'a str>,
    pub target_lang: Option<&'a str>,
    pub speaker: Option<&'a str>,
    pub duration_ms: u32,
    pub latency_ms: u32,
    pub translated_extra: &'a [String],
    pub edited: bool,
    pub translation_skipped: bool,
    pub asr_ms: u32,
    pub translate_ms: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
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
    pub tags: Vec<String>,
    pub summary: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct InterimSubtitle {
    pub session_id: i64,
    pub interim_id: u64,
    pub ts_ms: i64,
    pub original: String,
    pub detected_lang: Option<String>,
    pub duration_ms: u32,
    pub translated: Option<String>,
    pub target_lang: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: i64,
    pub session_id: i64,
    pub ts_ms: i64,
    pub label: String,
    pub created_at: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionSearchResult {
    pub session: SessionSummary,
    pub matches: Vec<SubtitleSegment>,
    pub match_count: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase")]
pub struct PipelineState {
    pub running: bool,
    pub session_id: Option<i64>,
    pub phase: PipelinePhase,
    pub error: Option<String>,
}
impl PipelineState {
    pub fn idle() -> Self {
        Self::default()
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum PipelinePhase {
    #[default]
    Idle,
    Listening,
    Paused,
    Recognizing,
    Translating,
    Error,
    Reconnecting,
}
