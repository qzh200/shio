//! 设置相关命令：读取、保存、恢复默认。

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Emitter, State};

use crate::commands::overlay::{apply_overlay_settings, merge_live_overlay_window};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use crate::frontend_events::EVENT_SETTINGS_CHANGED;
use crate::state::AppState;

/// 在设置写入锁内校验、落盘并更新内存（不广播事件）。
/// 同时递增悬浮窗移动代数，使尚未落盘的拖动防抖任务失效，避免旧快照覆盖新设置。
pub(super) fn save_settings_locked(state: &AppState, settings: Settings) -> AppResult<Settings> {
    let _write = state
        .settings_write
        .lock()
        .map_err(|_| AppError::Storage("设置写入锁已失效".into()))?;
    state.settings_store.save(&settings)?;
    *state.settings.write().unwrap() = settings.clone();
    state.overlay_move_generation.fetch_add(1, Ordering::SeqCst);
    Ok(settings)
}

/// 校验并保存设置到磁盘与内存，广播 `settings-changed`；不触碰悬浮窗。
pub(super) fn persist_settings(
    app: &AppHandle,
    state: &AppState,
    settings: Settings,
) -> AppResult<Settings> {
    let saved = save_settings_locked(state, settings)?;
    if let Err(err) = app.emit(EVENT_SETTINGS_CHANGED, &saved) {
        eprintln!("发送设置变更事件失败：{err}");
    }
    Ok(saved)
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppResult<Settings> {
    Ok(state.settings.read().unwrap().clone())
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: Settings,
) -> AppResult<Settings> {
    // 合并悬浮窗实时位置/尺寸，避免前端持有的旧坐标把正在拖动的窗口拉回原位。
    merge_live_overlay_window(&app, &mut settings.overlay);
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
