//! 历史分页、用量统计、会话诊断与运行时指标的数据模型。
use crate::domain::subtitle::SessionSummary;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionPage {
    pub items: Vec<SessionSummary>,
    pub total: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DailyUsage {
    pub date: String,
    pub sessions: u32,
    pub segments: u32,
    pub chars: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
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
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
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
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatsSnapshot {
    pub dropped_segments: u64,
    pub retry_attempts: u64,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub cache_entries: u32,
    pub reconnects: u64,
    pub mic_muted: bool,
    pub fallbacks: u64,
    pub provider_failures: u64,
    pub last_provider: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct HistoryFilter {
    pub tags: Vec<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub language: Option<String>,
    pub speaker: Option<String>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum ExportVariant {
    #[default]
    Bilingual,
    Original,
    Translated,
    #[serde(rename = "side-by-side")]
    SideBySide,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GlossaryCandidate {
    pub source: String,
    pub target: String,
    pub count: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct VoiceprintInfo {
    pub id: i64,
    pub name: String,
    pub created_at: String,
    pub samples: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct SummaryResult {
    pub summary: String,
    pub action_items: Vec<String>,
    pub keywords: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderUsage {
    pub provider: String,
    pub requests: u32,
    pub failures: u32,
    pub chars: u64,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub avg_latency_ms: u32,
    pub estimated_cost: f64,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageDay {
    pub date: String,
    pub requests: u32,
    pub chars: u64,
    pub cost: f64,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageReport {
    pub days: u32,
    pub total_requests: u32,
    pub total_failures: u32,
    pub total_chars: u64,
    pub total_tokens_in: u64,
    pub total_tokens_out: u64,
    pub estimated_cost: f64,
    pub providers: Vec<ProviderUsage>,
    pub daily: Vec<UsageDay>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MediaImportTask {
    pub task_id: String,
    pub session_id: i64,
    pub file_name: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MediaProgressPayload {
    pub task_id: String,
    pub stage: String,
    pub done: u32,
    pub total: u32,
    pub finished: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncConflict {
    pub sync_id: String,
    pub title: String,
    pub local_segments: u32,
    pub remote_segments: u32,
    pub merged_segments: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncResult {
    pub imported_sessions: u32,
    pub skipped_sessions: u32,
    pub imported_segments: u32,
    pub exported_sessions: u32,
    pub path: String,
    pub conflicts: Vec<SyncConflict>,
    pub merged_segments: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct TranslationMemoryEntry {
    pub id: i64,
    pub source: String,
    pub target_lang: String,
    pub translated: String,
    pub updated_at: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioCaptureTestResult {
    pub text: String,
    pub detected_language: Option<String>,
    pub rms: f32,
    pub peak: f32,
    pub threshold: f32,
    pub voiced_ms: u32,
    pub duration_ms: u32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct WebOverlayInfo {
    pub enabled: bool,
    pub port: u16,
    pub token: String,
    pub url: String,
    pub remote_url: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderStatus {
    pub asr: String,
    pub translation: String,
    pub last_provider: Option<String>,
    pub fallbacks: u64,
    pub failures: u64,
}
