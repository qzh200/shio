//! 前端事件名常量与事件负载（全部 camelCase 序列化）。

use serde::Serialize;

/// 新字幕段。
pub const EVENT_SUBTITLE: &str = "subtitle";
/// 临时字幕（识别完成、翻译未返回）。
pub const EVENT_SUBTITLE_INTERIM: &str = "subtitle-interim";
/// 管线状态变化。
pub const EVENT_PIPELINE_STATE: &str = "pipeline-state";
/// 管线错误（含阶段）。
pub const EVENT_PIPELINE_ERROR: &str = "pipeline-error";
/// 音频电平（约 10Hz）。
pub const EVENT_AUDIO_LEVEL: &str = "audio-level";
/// 设置已变更（完整 `Settings`）。
pub const EVENT_SETTINGS_CHANGED: &str = "settings-changed";
/// Whisper 模型下载进度。
pub const EVENT_MODEL_DOWNLOAD: &str = "model-download";
/// 应用更新下载进度。
pub const EVENT_UPDATE_PROGRESS: &str = "update-progress";
/// 托盘等原生入口请求前端跳转页面（`"settings"` / `"history"`）。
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payloads_serialize_camel_case() {
        let p = PipelineErrorPayload {
            phase: "翻译".into(),
            message: "x".into(),
        };
        assert_eq!(
            serde_json::to_string(&p).unwrap(),
            r#"{"phase":"翻译","message":"x"}"#
        );
        let m = ModelDownloadPayload {
            name: "tiny".into(),
            downloaded: 10,
            total: 100,
            done: false,
        };
        let v: serde_json::Value = serde_json::to_value(&m).unwrap();
        assert_eq!(v["downloaded"], 10);
        assert_eq!(v["done"], false);
    }

    #[test]
    fn event_names_match_frontend_contract() {
        assert_eq!(EVENT_SUBTITLE, "subtitle");
        assert_eq!(EVENT_SUBTITLE_INTERIM, "subtitle-interim");
        assert_eq!(EVENT_PIPELINE_STATE, "pipeline-state");
        assert_eq!(EVENT_PIPELINE_ERROR, "pipeline-error");
        assert_eq!(EVENT_AUDIO_LEVEL, "audio-level");
        assert_eq!(EVENT_SETTINGS_CHANGED, "settings-changed");
        assert_eq!(EVENT_MODEL_DOWNLOAD, "model-download");
        assert_eq!(EVENT_UPDATE_PROGRESS, "update-progress");
        assert_eq!(EVENT_NAVIGATE, "navigate");
        let level = serde_json::to_value(AudioLevelPayload { rms: 0.25 }).unwrap();
        assert_eq!(level["rms"], 0.25);
        let progress = serde_json::to_value(UpdateProgressPayload {
            downloaded: 42,
            total: 0,
        })
        .unwrap();
        assert_eq!(progress["downloaded"], 42);
        assert_eq!(progress["total"], 0);
    }
}
