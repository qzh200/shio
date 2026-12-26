//! 应用更新命令：检查更新、下载安装（推送进度事件）并在完成后重启应用。

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

use crate::domain::error::{AppError, AppResult};
use crate::frontend_events::{UpdateProgressPayload, EVENT_UPDATE_PROGRESS};

const PROVIDER_NAME: &str = "updater";

/// `check_update` 返回的可用更新信息（camelCase）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub date: Option<String>,
    pub body: Option<String>,
}

fn updater_error(message: impl Into<String>) -> AppError {
    AppError::Provider {
        provider: PROVIDER_NAME.into(),
        message: message.into(),
    }
}

fn format_date(date: Option<time::OffsetDateTime>) -> Option<String> {
    date.map(|value| {
        value
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_else(|_| value.to_string())
    })
}

/// 检查是否有可用更新；已是最新时返回 `null`。
#[tauri::command]
pub async fn check_update(app: AppHandle) -> AppResult<Option<UpdateInfo>> {
    let updater = app
        .updater()
        .map_err(|err| updater_error(err.to_string()))?;
    let update = updater
        .check()
        .await
        .map_err(|err| updater_error(err.to_string()))?;
    Ok(update.map(|update| UpdateInfo {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        date: format_date(update.date),
        body: update.body.clone(),
    }))
}

/// 下载并安装更新，期间通过 `update-progress` 推送进度；安装完成后重启应用。
#[tauri::command]
pub async fn install_update(app: AppHandle) -> AppResult<()> {
    let updater = app
        .updater()
        .map_err(|err| updater_error(err.to_string()))?;
    let update = updater
        .check()
        .await
        .map_err(|err| updater_error(err.to_string()))?
        .ok_or_else(|| updater_error("当前已是最新版本"))?;

    let emit_app = app.clone();
    let mut downloaded: u64 = 0;
    update
        .download_and_install(
            move |chunk_len, content_length| {
                downloaded += chunk_len as u64;
                let total = content_length.unwrap_or(0);
                if let Err(err) = emit_app.emit(
                    EVENT_UPDATE_PROGRESS,
                    UpdateProgressPayload { downloaded, total },
                ) {
                    log::warn!("发送更新进度事件失败：{err}");
                }
            },
            || {},
        )
        .await
        .map_err(|err| updater_error(err.to_string()))?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_info_serializes_camel_case() {
        let info = UpdateInfo {
            version: "0.2.0".into(),
            current_version: "0.1.0".into(),
            date: Some("2026-12-26T00:00:00Z".into()),
            body: None,
        };
        let value = serde_json::to_value(&info).unwrap();
        assert_eq!(value["version"], "0.2.0");
        assert_eq!(value["currentVersion"], "0.1.0");
        assert_eq!(value["date"], "2026-12-26T00:00:00Z");
        assert_eq!(value["body"], serde_json::Value::Null);
    }
}
