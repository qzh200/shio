use crate::commands;
use crate::domain::error::AppResult;
use crate::domain::settings::ShortcutSettings;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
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
    ToggleMicMute,
    ToggleTranslation,
    SwitchTargetLanguage,
    CyclePreset,
}
fn action_from_name(name: &str) -> ShortcutAction {
    match name {
        "toggleSession" => ShortcutAction::Session,
        "togglePause" => ShortcutAction::Pause,
        "toggleOverlay" => ShortcutAction::Overlay,
        "toggleOriginal" => ShortcutAction::Original,
        "toggleClickThrough" => ShortcutAction::ClickThrough,
        "toggleMicMute" => ShortcutAction::ToggleMicMute,
        "toggleTranslation" => ShortcutAction::ToggleTranslation,
        "switchTargetLanguage" => ShortcutAction::SwitchTargetLanguage,
        "cyclePreset" => ShortcutAction::CyclePreset,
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
    let state = app.state::<AppState>();
    match action {
        ShortcutAction::Session => crate::tray::toggle_session(app),
        ShortcutAction::Pause => crate::tray::toggle_pause_with(app, "快捷键切换暂停/继续失败"),
        ShortcutAction::Overlay => log_if_err(commands::toggle_overlay(app.clone()), "快捷键切换悬浮窗失败"),
        ShortcutAction::Original => log_if_err(commands::toggle_overlay_show_original(app.clone()), "快捷键切换原文显示失败"),
        ShortcutAction::ClickThrough => log_if_err(commands::toggle_overlay_click_through(app), "快捷键切换点击穿透失败"),
        ShortcutAction::ToggleMicMute => {
            let muted = commands::toggle_mic_mute(state);
            log::info!("快捷键切换麦克风静音：{}", if muted { "已静音" } else { "未静音" });
        }
        ShortcutAction::ToggleTranslation => log_if_err(commands::toggle_overlay_show_translation(app.clone()), "快捷键切换译文显示失败"),
        ShortcutAction::SwitchTargetLanguage => log_if_err(commands::cycle_target_language(app.clone(), state), "快捷键切换目标语言失败"),
        ShortcutAction::CyclePreset => log_if_err(commands::cycle_scene_preset(app.clone(), state), "快捷键切换场景预设失败"),
    }
}
fn log_if_err<T>(result: AppResult<T>, what: &str) {
    if let Err(err) = result {
        log::warn!("{what}：{err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_names_map_to_nine_distinct_actions() {
        let shortcuts = ShortcutSettings::default();
        let names: Vec<ShortcutAction> = shortcuts.bindings().iter().map(|(action, _, _)| action_from_name(action)).collect();
        assert_eq!(names.len(), 9);
        for expected in [
            ShortcutAction::Session,
            ShortcutAction::Pause,
            ShortcutAction::Overlay,
            ShortcutAction::Original,
            ShortcutAction::ClickThrough,
            ShortcutAction::ToggleMicMute,
            ShortcutAction::ToggleTranslation,
            ShortcutAction::SwitchTargetLanguage,
            ShortcutAction::CyclePreset,
        ] {
            assert!(names.contains(&expected), "缺少动作映射：{expected:?}");
        }
        for (action, label, _) in shortcuts.bindings() {
            assert!(!label.trim().is_empty(), "{action} 缺少标签");
        }
    }
}
