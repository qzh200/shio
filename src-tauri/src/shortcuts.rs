use crate::commands;
use crate::domain::error::AppResult;
use crate::domain::settings::ShortcutSettings;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutRegistration {
    pub action: String,
    pub accelerator: String,
    pub registered: bool,
    pub error: Option<String>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ShortcutAction {
    Session,
    Pause,
    Overlay,
    Original,
    ClickThrough,
}
fn action_from_name(name: &str) -> ShortcutAction {
    match name {
        "toggleSession" => ShortcutAction::Session,
        "togglePause" => ShortcutAction::Pause,
        "toggleOverlay" => ShortcutAction::Overlay,
        "toggleOriginal" => ShortcutAction::Original,
        _ => ShortcutAction::ClickThrough,
    }
}
pub fn apply_shortcuts(app: &AppHandle, state: &AppState) {
    let shortcuts: ShortcutSettings = state.settings.read().unwrap().general.shortcuts.clone();
    if let Err(err) = app.global_shortcut().unregister_all() {
        log::warn!("注销旧全局快捷键失败：{err}");
    }
    let regs = shortcuts
        .bindings()
        .into_iter()
        .map(|(name, _, accel)| {
            let accel = accel.trim();
            let mut reg = ShortcutRegistration { action: name.to_string(), accelerator: accel.to_string(), registered: false, error: None };
            if accel.is_empty() {
                return reg;
            }
            let action = action_from_name(name);
            let handle = app.global_shortcut().on_shortcut(accel, move |a, _, e| {
                if e.state == ShortcutState::Pressed {
                    handle_action(a, action);
                }
            });
            if let Err(err) = handle {
                let msg = err.to_string();
                log::warn!("注册全局快捷键 {name}（{accel}）失败：{msg}");
                reg.error = Some(msg);
            } else {
                reg.registered = true;
            }
            reg
        })
        .collect();
    *state.shortcut_status.lock().unwrap() = regs;
}
fn handle_action(app: &AppHandle, action: ShortcutAction) {
    match action {
        ShortcutAction::Session => crate::tray::toggle_session(app),
        ShortcutAction::Pause => crate::tray::toggle_pause_with(app, "快捷键切换暂停/继续失败"),
        ShortcutAction::Overlay => log_if_err(commands::toggle_overlay(app.clone()), "快捷键切换悬浮窗失败"),
        ShortcutAction::Original => log_if_err(commands::toggle_overlay_show_original(app.clone()), "快捷键切换原文显示失败"),
        ShortcutAction::ClickThrough => log_if_err(commands::toggle_overlay_click_through(app), "快捷键切换点击穿透失败"),
    }
}
fn log_if_err<T>(result: AppResult<T>, what: &str) {
    if let Err(err) = result {
        log::warn!("{what}：{err}");
    }
}
