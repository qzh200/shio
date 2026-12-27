//! 历史分页、用量统计与媒体导入的数据模型。
use crate::domain::subtitle::SessionSummary;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")]
pub struct SessionPage { pub items: Vec<SessionSummary>, pub total: u32 }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")]
pub struct DailyUsage { pub date: String, pub sessions: u32, pub segments: u32, pub chars: u32 }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")]
pub struct UsageStats { pub total_sessions: u32, pub total_segments: u32, pub total_chars: u32, pub total_duration_ms: i64, pub daily: Vec<DailyUsage> }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")]
pub enum ExportVariant { #[default] Bilingual, Original, Translated }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")]
pub struct MediaImportTask { pub task_id: String, pub session_id: i64, pub file_name: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")]
pub struct MediaProgressPayload { pub task_id: String, pub stage: String, pub done: u32, pub total: u32, pub finished: bool }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "camelCase", default)]
pub struct TranslationMemoryEntry { pub id: i64, pub source: String, pub target_lang: String, pub translated: String, pub updated_at: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "camelCase", default)]
pub struct AudioCaptureTestResult { pub text: String, pub detected_language: Option<String>, pub rms: f32, pub peak: f32, pub threshold: f32, pub voiced_ms: u32, pub duration_ms: u32 }
