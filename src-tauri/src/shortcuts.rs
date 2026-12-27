use crate::{commands, domain::error::AppResult, domain::settings::ShortcutSettings, state::AppState};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use tauri::{AppHandle, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")] pub struct ShortcutRegistration { pub action: String, pub accelerator: String, pub registered: bool, pub error: Option<String> }
#[derive(Clone, Copy, Debug, PartialEq, Eq)] enum ShortcutAction { Session, Pause, Overlay, ClickThrough }
fn action_from_name(name: &str) -> ShortcutAction {
    match name {
        "toggleSession" => ShortcutAction::Session, "togglePause" => ShortcutAction::Pause, "toggleOverlay" => ShortcutAction::Overlay, "toggleClickThrough" => ShortcutAction::ClickThrough,
        _ => ShortcutAction::ClickThrough,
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
    match action {
        ShortcutAction::Session => crate::tray::toggle_session(app),
        ShortcutAction::Pause => crate::tray::toggle_pause_with(app, "快捷键切换暂停/继续失败"),
        ShortcutAction::Overlay => log_if_err(commands::toggle_overlay_generic(app), "快捷键切换悬浮窗失败"),
        ShortcutAction::ClickThrough => log_if_err(commands::toggle_overlay_click_through(app), "快捷键切换点击穿透失败"),
    }
}
fn log_if_err<T>(result: AppResult<T>, what: &str) { if let Err(err) = result { log::warn!("{what}：{err}"); } }
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn action_names_map_to_four_distinct_actions() {
        let shortcuts = ShortcutSettings::default();
        let names: Vec<ShortcutAction> = shortcuts.bindings().iter().map(|(action, _, _)| action_from_name(action)).collect();
        assert_eq!(names.len(), 4);
        for expected in [ShortcutAction::Session, ShortcutAction::Pause, ShortcutAction::Overlay, ShortcutAction::ClickThrough] { assert!(names.contains(&expected), "缺少动作映射：{expected:?}"); }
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
        assert_eq!(regs.len(), 4);
        assert!(regs.iter().any(|r| r.action == "toggleSession" && r.registered));
        let mut settings = st.settings.read().unwrap().clone();
        settings.general.shortcuts.toggle_session = "NotAValidKey".into();
        *st.settings.write().unwrap() = settings;
        apply_shortcuts(app.handle(), &st);
        let regs = st.shortcut_status.lock().unwrap().clone();
        let bad = regs.iter().find(|r| r.action == "toggleSession").unwrap();
        assert!(!bad.registered && bad.error.is_some());
        assert_eq!(action_from_name("unknown-action"), ShortcutAction::ClickThrough);
        for action in [ShortcutAction::Overlay, ShortcutAction::ClickThrough, ShortcutAction::Pause, ShortcutAction::Session] {
            handle_action(app.handle(), action);
        }
    }
}
