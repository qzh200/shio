use crate::{commands, domain::error::AppResult, domain::settings::ShortcutSettings, state::AppState};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")] pub struct ShortcutRegistration { pub action: String, pub accelerator: String, pub registered: bool, pub error: Option<String> }
#[derive(Clone, Copy, Debug, PartialEq, Eq)] enum ShortcutAction { Session, Pause, Overlay, Original, ClickThrough, ToggleMicMute, ToggleTranslation, SwitchTargetLanguage, CyclePreset }
fn action_from_name(name: &str) -> ShortcutAction {
    match name {
        "toggleSession" => ShortcutAction::Session, "togglePause" => ShortcutAction::Pause, "toggleOverlay" => ShortcutAction::Overlay, "toggleOriginal" => ShortcutAction::Original,
        "toggleClickThrough" => ShortcutAction::ClickThrough, "toggleMicMute" => ShortcutAction::ToggleMicMute, "toggleTranslation" => ShortcutAction::ToggleTranslation,
        "switchTargetLanguage" => ShortcutAction::SwitchTargetLanguage, "cyclePreset" => ShortcutAction::CyclePreset, _ => ShortcutAction::ClickThrough,
    }
}
pub fn apply_shortcuts<R: Runtime>(app: &AppHandle<R>, state: &AppState) {
    let shortcuts: ShortcutSettings = state.settings.read().unwrap().general.shortcuts.clone();
    if let Err(err) = app.global_shortcut().unregister_all() { log::warn!("注销旧全局快捷键失败：{err}"); }
    let regs = shortcuts.bindings().into_iter().map(|(name, _, accel)| {
        let accel = accel.trim();
        let mut reg = ShortcutRegistration { action: name.to_string(), accelerator: accel.to_string(), registered: false, error: None };
        if accel.is_empty() { return reg; }
        let action = action_from_name(name);
        let handle = app.global_shortcut().on_shortcut(accel, move |a, _, e| if e.state == ShortcutState::Pressed { handle_action(a, action); });
        if let Err(err) = handle { let msg = err.to_string(); log::warn!("注册全局快捷键 {name}（{accel}）失败：{msg}"); reg.error = Some(msg); } else { reg.registered = true; }
        reg
    }).collect();
    *state.shortcut_status.lock().unwrap() = regs;
}
fn handle_action<R: Runtime>(app: &AppHandle<R>, action: ShortcutAction) {
    let state = app.state::<AppState>();
    match action {
        ShortcutAction::Session => crate::tray::toggle_session(app),
        ShortcutAction::Pause => crate::tray::toggle_pause_with(app, "快捷键切换暂停/继续失败"),
        ShortcutAction::Overlay => log_if_err(commands::toggle_overlay_generic(app), "快捷键切换悬浮窗失败"),
        ShortcutAction::Original => log_if_err(commands::toggle_overlay_original_generic(app), "快捷键切换原文显示失败"),
        ShortcutAction::ClickThrough => log_if_err(commands::toggle_overlay_click_through(app), "快捷键切换点击穿透失败"),
        ShortcutAction::ToggleMicMute => { let muted = commands::toggle_mic_mute(state); log::info!("快捷键切换麦克风静音：{}", if muted { "已静音" } else { "未静音" }); }
        ShortcutAction::ToggleTranslation => log_if_err(commands::toggle_overlay_translation_generic(app), "快捷键切换译文显示失败"),
        ShortcutAction::SwitchTargetLanguage => log_if_err(commands::cycle_target_language_inner(app, &state), "快捷键切换目标语言失败"),
        ShortcutAction::CyclePreset => { log_if_err(commands::cycle_scene_preset_inner(app, &state), "快捷键切换场景预设失败"); crate::tray::refresh(app); }
    }
}
fn log_if_err<T>(result: AppResult<T>, what: &str) { if let Err(err) = result { log::warn!("{what}：{err}"); } }
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn action_names_map_to_nine_distinct_actions() {
        let shortcuts = ShortcutSettings::default();
        let names: Vec<ShortcutAction> = shortcuts.bindings().iter().map(|(action, _, _)| action_from_name(action)).collect();
        assert_eq!(names.len(), 9);
        for expected in [ShortcutAction::Session, ShortcutAction::Pause, ShortcutAction::Overlay, ShortcutAction::Original, ShortcutAction::ClickThrough, ShortcutAction::ToggleMicMute, ShortcutAction::ToggleTranslation, ShortcutAction::SwitchTargetLanguage, ShortcutAction::CyclePreset] { assert!(names.contains(&expected), "缺少动作映射：{expected:?}"); }
        for (action, label, _) in shortcuts.bindings() { assert!(!label.trim().is_empty(), "{action} 缺少标签"); }
    }

    use std::sync::Arc;
    use tauri::Manager;
    #[test]
    fn apply_shortcuts_registers_valid_invalid_and_empty_bindings() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::state::AppState::initialize(dir.path().to_path_buf(), Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_builder().plugin(tauri_plugin_global_shortcut::Builder::new().build()).build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        app.manage(state);
        let st = app.state::<AppState>();
        apply_shortcuts(app.handle(), &st);
        let regs = st.shortcut_status.lock().unwrap().clone();
        assert_eq!(regs.len(), 9);
        assert!(regs.iter().any(|r| r.action == "cyclePreset" && r.accelerator.is_empty() && !r.registered));
        assert!(regs.iter().any(|r| r.action == "toggleSession" && r.registered));
        let mut settings = st.settings.read().unwrap().clone();
        settings.general.shortcuts.toggle_session = "NotAValidKey".into();
        *st.settings.write().unwrap() = settings;
        apply_shortcuts(app.handle(), &st);
        let regs = st.shortcut_status.lock().unwrap().clone();
        let bad = regs.iter().find(|r| r.action == "toggleSession").unwrap();
        assert!(!bad.registered && bad.error.is_some());
        assert_eq!(action_from_name("unknown-action"), ShortcutAction::ClickThrough);
        for action in [ShortcutAction::Overlay, ShortcutAction::Original, ShortcutAction::ClickThrough, ShortcutAction::ToggleMicMute, ShortcutAction::ToggleTranslation, ShortcutAction::SwitchTargetLanguage, ShortcutAction::CyclePreset, ShortcutAction::Pause, ShortcutAction::Session] {
            handle_action(app.handle(), action);
        }
        assert!(st.runtime_stats.mic_muted.load(std::sync::atomic::Ordering::SeqCst));
    }
}
