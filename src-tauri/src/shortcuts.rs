//! 全局快捷键注册：按设置绑定五个动作，记录注册结果，失败不影响启动。

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::commands;
use crate::domain::settings::ShortcutSettings;
use crate::frontend_events::{PipelineErrorPayload, EVENT_PIPELINE_ERROR};
use crate::state::AppState;

/// 单个全局快捷键的注册结果。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutRegistration {
    /// 动作名（与前端 `ShortcutSettings` 字段一致）。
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

/// 按当前设置重新注册所有全局快捷键，并把结果写入 `AppState.shortcut_status`。
pub fn apply_shortcuts(app: &AppHandle, state: &AppState) {
    let shortcuts = state.settings.read().unwrap().general.shortcuts.clone();
    let registrations = register_all(app, &shortcuts);
    *state.shortcut_status.lock().unwrap() = registrations;
}

/// 注销旧绑定后逐个注册非空快捷键；空字符串跳过（`registered: false, error: null`）。
pub fn register_all(app: &AppHandle, shortcuts: &ShortcutSettings) -> Vec<ShortcutRegistration> {
    if let Err(err) = app.global_shortcut().unregister_all() {
        log::warn!("注销旧全局快捷键失败：{err}");
    }
    let mut results = Vec::with_capacity(5);
    for (action_name, _, accelerator) in shortcuts.bindings() {
        let accelerator = accelerator.trim();
        let mut registration = ShortcutRegistration {
            action: action_name.to_string(),
            accelerator: accelerator.to_string(),
            registered: false,
            error: None,
        };
        if accelerator.is_empty() {
            results.push(registration);
            continue;
        }
        let action = action_from_name(action_name);
        let result =
            app.global_shortcut()
                .on_shortcut(accelerator, move |app, _shortcut, event| {
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    handle_action(app, action);
                });
        match result {
            Ok(()) => registration.registered = true,
            Err(err) => {
                let message = err.to_string();
                log::warn!("注册全局快捷键 {action_name}（{accelerator}）失败：{message}");
                registration.error = Some(message);
            }
        }
        results.push(registration);
    }
    results
}

fn handle_action(app: &AppHandle, action: ShortcutAction) {
    match action {
        ShortcutAction::Session => crate::tray::toggle_session(app),
        ShortcutAction::Pause => toggle_pause(app),
        ShortcutAction::Overlay => {
            if let Err(err) = commands::toggle_overlay(app.clone()) {
                log::warn!("快捷键切换悬浮窗失败：{err}");
            }
        }
        ShortcutAction::Original => {
            if let Err(err) = commands::toggle_overlay_show_original(app.clone()) {
                log::warn!("快捷键切换原文显示失败：{err}");
            }
        }
        ShortcutAction::ClickThrough => {
            if let Err(err) = commands::toggle_overlay_click_through(app) {
                log::warn!("快捷键切换点击穿透失败：{err}");
            }
        }
    }
}

fn toggle_pause(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(err) = commands::toggle_pause_pipeline(&state).await {
            log::warn!("快捷键切换暂停/继续失败：{err}");
            if let Err(emit_err) = app.emit(
                EVENT_PIPELINE_ERROR,
                PipelineErrorPayload {
                    phase: "会话".into(),
                    message: err.to_string(),
                },
            ) {
                log::warn!("发送会话错误事件失败：{emit_err}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_names_map_to_distinct_actions() {
        let shortcuts = ShortcutSettings::default();
        let names: Vec<ShortcutAction> = shortcuts
            .bindings()
            .iter()
            .map(|(action, _, _)| action_from_name(action))
            .collect();
        for expected in [
            ShortcutAction::Session,
            ShortcutAction::Pause,
            ShortcutAction::Overlay,
            ShortcutAction::Original,
            ShortcutAction::ClickThrough,
        ] {
            assert!(names.contains(&expected), "缺少动作映射：{expected:?}");
        }
        assert_eq!(names.len(), 5);
    }
}
