//! 悬浮窗与主窗口命令。

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, State, WebviewWindow};

use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{OverlaySettings, Settings};
use crate::state::AppState;

use super::settings::persist_settings;

fn window_error(err: tauri::Error) -> AppError {
    AppError::Io(err.to_string())
}

fn overlay_window(app: &AppHandle) -> AppResult<WebviewWindow> {
    app.get_webview_window("overlay")
        .ok_or_else(|| AppError::NotFound("悬浮窗不存在".into()))
}

/// 把设置中的悬浮窗尺寸、位置与点击穿透应用到 `overlay` 窗口。
pub fn apply_overlay_settings(app: &AppHandle, overlay: &OverlaySettings) {
    if let Some(window) = app.get_webview_window("overlay") {
        let _ = window.set_size(LogicalSize::new(
            overlay.width as f64,
            overlay.height as f64,
        ));
        let _ = window.set_position(LogicalPosition::new(overlay.x as f64, overlay.y as f64));
        let _ = window.set_ignore_cursor_events(overlay.click_through);
    }
}

#[tauri::command]
pub fn show_overlay(app: AppHandle) -> AppResult<()> {
    overlay_window(&app)?.show().map_err(window_error)
}

#[tauri::command]
pub fn hide_overlay(app: AppHandle) -> AppResult<()> {
    overlay_window(&app)?.hide().map_err(window_error)
}

#[tauri::command]
pub fn toggle_overlay(app: AppHandle) -> AppResult<()> {
    let window = overlay_window(&app)?;
    if window.is_visible().map_err(window_error)? {
        window.hide().map_err(window_error)
    } else {
        window.show().map_err(window_error)
    }
}

#[tauri::command]
pub fn show_main_window(app: AppHandle) -> AppResult<()> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| AppError::NotFound("主窗口不存在".into()))?;
    window.show().map_err(window_error)?;
    window.set_focus().map_err(window_error)
}

#[tauri::command]
pub fn set_overlay_click_through(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> AppResult<Settings> {
    let window = overlay_window(&app)?;
    let mut settings = state.settings.read().unwrap().clone();
    settings.overlay.click_through = enabled;
    let saved = persist_settings(&app, &state, settings)?;
    window
        .set_ignore_cursor_events(enabled)
        .map_err(window_error)?;
    Ok(saved)
}
