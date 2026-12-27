use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::ProxyMode;
use crate::frontend_events::{UpdateProgressPayload, EVENT_UPDATE_PROGRESS};
use crate::state::AppState;
use serde::Serialize;
use ts_rs::TS;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Updater, UpdaterExt};
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub date: Option<String>,
    pub body: Option<String>,
}
fn uerr(m: impl Into<String>) -> AppError {
    AppError::Provider { provider: "updater".into(), message: m.into(), retryable: false }
}
fn build_updater(app: &AppHandle, state: &AppState) -> AppResult<Updater> {
    let proxy = state.settings.read().unwrap().proxy.clone();
    let mut builder = app.updater_builder();
    builder = match proxy.mode {
        ProxyMode::Auto => builder,
        ProxyMode::Off => builder.no_proxy(),
        ProxyMode::Custom => {
            let raw = proxy.url.trim();
            if raw.is_empty() {
                return Err(uerr("自定义代理地址为空，请在设置中填写代理地址"));
            }
            let url = reqwest::Url::parse(raw).map_err(|err| uerr(format!("自定义代理地址格式无效：{err}")))?;
            builder.proxy(url)
        }
    };
    builder.build().map_err(|e| uerr(e.to_string()))
}
#[tauri::command]
pub async fn check_update(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<UpdateInfo>> {
    let updater = build_updater(&app, &state)?;
    let update = updater.check().await.map_err(|e| uerr(e.to_string()))?;
    Ok(update.map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        date: u.date.map(|v| v.format(&time::format_description::well_known::Rfc3339).unwrap_or_else(|_| v.to_string())),
        body: u.body.clone(),
    }))
}
#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    let updater = build_updater(&app, &state)?;
    let update = updater.check().await.map_err(|e| uerr(e.to_string()))?;
    let update = update.ok_or_else(|| uerr("当前已是最新版本"))?;
    let emit_app = app.clone();
    let mut downloaded: u64 = 0;
    let mut progress = move |len: usize, total: Option<u64>| {
        downloaded += len as u64;
        let total = total.unwrap_or(0);
        let payload = UpdateProgressPayload { downloaded, total };
        if let Err(err) = emit_app.emit(EVENT_UPDATE_PROGRESS, payload) {
            log::warn!("发送更新进度事件失败：{err}");
        }
    };
    update.download_and_install(&mut progress, || {}).await.map_err(|e| uerr(e.to_string()))?;
    app.restart()
}
