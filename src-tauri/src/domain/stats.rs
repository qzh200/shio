//! 历史分页、用量统计、会话诊断与运行时指标的数据模型。
use crate::domain::subtitle::SessionSummary;
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPage {
    pub items: Vec<SessionSummary>,
    pub total: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyUsage {
    pub date: String,
    pub sessions: u32,
    pub segments: u32,
    pub chars: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageStats {
    pub total_sessions: u32,
    pub total_segments: u32,
    pub total_chars: u32,
    pub total_duration_ms: i64,
    pub avg_latency_ms: u32,
    pub p95_latency_ms: u32,
    pub failed_segments: u32,
    pub daily: Vec<DailyUsage>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDiagnostics {
    pub session_id: i64,
    pub segment_count: u32,
    pub failed_count: u32,
    pub avg_latency_ms: u32,
    pub p50_latency_ms: u32,
    pub p95_latency_ms: u32,
    pub max_latency_ms: u32,
    pub duration_ms: i64,
    pub detected_languages: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatsSnapshot {
    pub dropped_segments: u64,
    pub retry_attempts: u64,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub cache_entries: u32,
    pub reconnects: u64,
    pub mic_muted: bool,
}
