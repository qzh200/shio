//! 前端事件名常量与事件负载（全部 camelCase 序列化）。
use serde::Serialize;
pub const EVENT_SUBTITLE: &str = "subtitle";
pub const EVENT_SUBTITLE_INTERIM: &str = "subtitle-interim";
pub const EVENT_PIPELINE_STATE: &str = "pipeline-state";
pub const EVENT_PIPELINE_ERROR: &str = "pipeline-error";
pub const EVENT_AUDIO_LEVEL: &str = "audio-level";
pub const EVENT_SETTINGS_CHANGED: &str = "settings-changed";
pub const EVENT_MODEL_DOWNLOAD: &str = "model-download";
pub const EVENT_UPDATE_PROGRESS: &str = "update-progress";
pub const EVENT_NAVIGATE: &str = "navigate";
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineErrorPayload {
    pub phase: String,
    pub message: String,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioLevelPayload {
    pub rms: f32,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadPayload {
    pub name: String,
    pub downloaded: u64,
    pub total: u64,
    pub done: bool,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressPayload {
    pub downloaded: u64,
    pub total: u64,
}
