//! 前端事件名常量与事件负载（全部 camelCase 序列化）。
use serde::Serialize;
use ts_rs::TS;
pub const EVENT_SUBTITLE: &str = "subtitle"; pub const EVENT_SUBTITLE_INTERIM: &str = "subtitle-interim"; pub const EVENT_PIPELINE_STATE: &str = "pipeline-state"; pub const EVENT_PIPELINE_ERROR: &str = "pipeline-error";
pub const EVENT_AUDIO_LEVEL: &str = "audio-level"; pub const EVENT_SETTINGS_CHANGED: &str = "settings-changed"; pub const EVENT_MODEL_DOWNLOAD: &str = "model-download"; pub const EVENT_UPDATE_PROGRESS: &str = "update-progress";
pub const EVENT_NAVIGATE: &str = "navigate"; pub const EVENT_PIPELINE_DROPPED: &str = "pipeline-dropped"; pub const EVENT_RETRANSLATE_PROGRESS: &str = "retranslate-progress"; pub const EVENT_MEDIA_PROGRESS: &str = "media-progress";
pub const EVENT_PRESET_AUTO_SWITCHED: &str = "preset-auto-switched"; pub const EVENT_OVERLAY_PIN: &str = "overlay-pin"; pub const EVENT_OVERLAY_VISIBILITY: &str = "overlay-visibility";
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")] pub struct PipelineDroppedPayload { pub session_id: i64, pub dropped: u64 }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")] pub struct RetranslateProgressPayload { pub session_id: i64, pub done: u32, pub total: u32 }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")] pub struct PipelineErrorPayload { pub phase: String, pub message: String }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")] pub struct AudioLevelPayload { pub rms: f32 }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")] pub struct ModelDownloadPayload { pub name: String, pub downloaded: u64, pub total: u64, pub done: bool }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")] pub struct UpdateProgressPayload { pub downloaded: u64, pub total: u64 }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")] pub struct PresetAutoSwitchedPayload { pub preset_id: String, pub process_name: String }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")] pub struct OverlayPinPayload { pub segment: Option<crate::domain::subtitle::SubtitleSegment> }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")] pub struct NavigatePayload { pub page: String, pub section: Option<String> }
