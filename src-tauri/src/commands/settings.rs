//! 设置相关命令：读取、保存、恢复默认。

use tauri::{AppHandle, Emitter, State};

use crate::commands::overlay::apply_overlay_settings;
use crate::domain::error::AppResult;
use crate::domain::settings::Settings;
use crate::frontend_events::EVENT_SETTINGS_CHANGED;
use crate::state::AppState;

/// 校验并保存设置到磁盘与内存，广播 `settings-changed`；不触碰悬浮窗。
pub(super) fn persist_settings(
    app: &AppHandle,
    state: &AppState,
    settings: Settings,
) -> AppResult<Settings> {
    state.settings_store.save(&settings)?;
    *state.settings.write().unwrap() = settings.clone();
    if let Err(err) = app.emit(EVENT_SETTINGS_CHANGED, &settings) {
        eprintln!("发送设置变更事件失败：{err}");
    }
    Ok(settings)
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppResult<Settings> {
    Ok(state.settings.read().unwrap().clone())
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
) -> AppResult<Settings> {
    let saved = persist_settings(&app, &state, settings)?;
    apply_overlay_settings(&app, &saved.overlay);
    Ok(saved)
}

#[tauri::command]
pub fn reset_settings(app: AppHandle, state: State<'_, AppState>) -> AppResult<Settings> {
    let saved = persist_settings(&app, &state, Settings::default())?;
    apply_overlay_settings(&app, &saved.overlay);
    Ok(saved)
}
