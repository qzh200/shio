use crate::commands as cmd;
use crate::domain::error::AppResult;
use crate::domain::settings::{OverlaySettings, UiLanguage};
use crate::domain::subtitle::{PipelinePhase, PipelineState};
use crate::frontend_events::{NavigatePayload, PipelineErrorPayload, EVENT_NAVIGATE, EVENT_PIPELINE_ERROR};
use crate::state::AppState;
use std::sync::atomic::Ordering;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime};
const TRAY_ID: &str = "shio-tray";
const MENU_SHOW_OVERLAY: &str = "toggle_overlay"; const MENU_SHOW_ORIGINAL: &str = "toggle_overlay_original"; const MENU_SHOW_TRANSLATION: &str = "toggle_overlay_translation";
const MENU_CLICK_THROUGH: &str = "toggle_click_through"; const MENU_LOCKED: &str = "toggle_overlay_locked"; const MENU_TOGGLE_SESSION: &str = "toggle_session"; const MENU_TOGGLE_PAUSE: &str = "toggle_pause";
const MENU_SHOW_MAIN: &str = "show_main"; const MENU_OPEN_SETTINGS: &str = "open_settings"; const MENU_OPEN_HISTORY: &str = "open_history"; const MENU_PRIVACY: &str = "privacy_mode";
const MENU_CYCLE_TARGET: &str = "cycle_target_language"; const MENU_QUIT: &str = "quit";
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayText { OpenMainWindow, OpenSettings, OpenHistory, PrivacyMode, ShowOverlay, ShowOriginal, ShowTranslation, ClickThrough, LockPosition, StartTranslation, StopTranslation, PauseTranslation, ResumeTranslation, CycleTargetLanguage, Quit }
fn tray_text(language: UiLanguage, key: TrayText) -> &'static str {
    let (zh, en) = match key {
        TrayText::OpenMainWindow => ("打开主窗口", "Open Main Window"), TrayText::OpenSettings => ("打开设置…", "Open Settings…"), TrayText::OpenHistory => ("打开历史记录…", "Open History…"),
        TrayText::PrivacyMode => ("隐私模式（不保存历史）", "Privacy Mode (no history)"), TrayText::ShowOverlay => ("显示悬浮窗", "Show Overlay"), TrayText::ShowOriginal => ("显示原文", "Show Original"),
        TrayText::ShowTranslation => ("显示译文", "Show Translation"), TrayText::ClickThrough => ("点击穿透", "Click-through"), TrayText::LockPosition => ("锁定位置", "Lock Position"),
        TrayText::StartTranslation => ("开始翻译", "Start Translation"), TrayText::StopTranslation => ("停止翻译", "Stop Translation"), TrayText::PauseTranslation => ("暂停翻译", "Pause Translation"),
        TrayText::ResumeTranslation => ("继续翻译", "Resume Translation"), TrayText::CycleTargetLanguage => ("切换目标语言", "Cycle Target Language"), TrayText::Quit => ("退出", "Quit"),
    };
    match language { UiLanguage::Zh => zh, UiLanguage::En => en }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TrayPauseItem { DisabledPause, Pause, Resume }
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TrayMenuModel {
    pub overlay_visible: bool, pub show_original: bool, pub show_translation: bool, pub click_through: bool, pub locked: bool, pub privacy_mode: bool,
    pub language: UiLanguage, pub session_label: &'static str, pub pause_item: TrayPauseItem,
}
impl TrayMenuModel {
    pub(crate) fn new(v: bool, o: &OverlaySettings, p: &PipelineState, privacy_mode: bool, language: UiLanguage) -> Self {
        let pause_item = match (p.running, p.phase == PipelinePhase::Paused) { (false, _) => TrayPauseItem::DisabledPause, (true, true) => TrayPauseItem::Resume, (true, false) => TrayPauseItem::Pause };
        let session_label = tray_text(language, if p.running { TrayText::StopTranslation } else { TrayText::StartTranslation });
        Self { overlay_visible: v, show_original: o.show_original, show_translation: o.show_translation, click_through: o.click_through, locked: o.locked, privacy_mode, language, session_label, pause_item }
    }
    pub(crate) fn pause_label(&self) -> &'static str { tray_text(self.language, if self.pause_item == TrayPauseItem::Resume { TrayText::ResumeTranslation } else { TrayText::PauseTranslation }) }
    pub(crate) fn pause_enabled(&self) -> bool { !matches!(self.pause_item, TrayPauseItem::DisabledPause) }
}
fn navigation_target(menu_id: &str) -> Option<&'static str> { match menu_id { MENU_OPEN_SETTINGS => Some("settings"), MENU_OPEN_HISTORY => Some("history"), _ => None } }
fn build_menu<R: Runtime>(app: &AppHandle<R>, m: &TrayMenuModel) -> tauri::Result<Menu<R>> {
    let l = m.language;
    let check = |id, text, on| CheckMenuItem::with_id(app, id, text, true, on, None::<&str>);
    let item = |id, text, on| MenuItem::with_id(app, id, text, on, None::<&str>);
    let (show_overlay, show_original, show_translation) = (check(MENU_SHOW_OVERLAY, tray_text(l, TrayText::ShowOverlay), m.overlay_visible)?, check(MENU_SHOW_ORIGINAL, tray_text(l, TrayText::ShowOriginal), m.show_original)?, check(MENU_SHOW_TRANSLATION, tray_text(l, TrayText::ShowTranslation), m.show_translation)?);
    let (click_through, locked) = (check(MENU_CLICK_THROUGH, tray_text(l, TrayText::ClickThrough), m.click_through)?, check(MENU_LOCKED, tray_text(l, TrayText::LockPosition), m.locked)?);
    let (toggle_session, toggle_pause, cycle_target) = (item(MENU_TOGGLE_SESSION, m.session_label, true)?, item(MENU_TOGGLE_PAUSE, m.pause_label(), m.pause_enabled())?, item(MENU_CYCLE_TARGET, tray_text(l, TrayText::CycleTargetLanguage), true)?);
    let (show_main, open_settings, open_history) = (item(MENU_SHOW_MAIN, tray_text(l, TrayText::OpenMainWindow), true)?, item(MENU_OPEN_SETTINGS, tray_text(l, TrayText::OpenSettings), true)?, item(MENU_OPEN_HISTORY, tray_text(l, TrayText::OpenHistory), true)?);
    let (privacy, quit) = (item(MENU_PRIVACY, tray_text(l, TrayText::PrivacyMode), false)?, item(MENU_QUIT, tray_text(l, TrayText::Quit), true)?);
    let (s0, s1, s2, s3) = (PredefinedMenuItem::separator(app)?, PredefinedMenuItem::separator(app)?, PredefinedMenuItem::separator(app)?, PredefinedMenuItem::separator(app)?);
    let items: Vec<&dyn IsMenuItem<R>> = if m.privacy_mode {
        vec![&privacy, &s0, &show_overlay, &show_original, &show_translation, &click_through, &locked, &s1, &toggle_session, &toggle_pause, &cycle_target, &s2, &show_main, &open_settings, &open_history, &s3, &quit]
    } else {
        vec![&show_overlay, &show_original, &show_translation, &click_through, &locked, &s1, &toggle_session, &toggle_pause, &cycle_target, &s2, &show_main, &open_settings, &open_history, &s3, &quit]
    };
    Menu::with_items(app, &items)
}
fn current_menu_model<R: Runtime>(app: &AppHandle<R>) -> TrayMenuModel {
    let visible = app.get_webview_window("overlay").and_then(|w| w.is_visible().ok()).unwrap_or(false);
    let Some(state) = app.try_state::<AppState>() else { return TrayMenuModel::new(visible, &OverlaySettings::default(), &PipelineState::idle(), false, UiLanguage::default()); };
    let settings = state.settings.read().unwrap();
    TrayMenuModel::new(visible, &settings.overlay, &state.pipeline.state(), !settings.history.enabled, settings.general.language)
}
pub fn refresh<R: Runtime>(app: &AppHandle<R>) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return; };
    match build_menu(app, &current_menu_model(app)) {
        Ok(menu) => if let Err(err) = tray.set_menu(Some(menu)) { log::warn!("刷新托盘菜单失败：{err}"); },
        Err(err) => log::warn!("构建托盘菜单失败：{err}"),
    }
}
fn we<T>(r: AppResult<T>, what: &str) { if let Err(err) = r { log::warn!("{what}：{err}"); } }
pub(crate) fn handle_menu_event<R: Runtime>(app: &AppHandle<R>, menu_id: &str) {
    match menu_id {
        MENU_SHOW_OVERLAY => we(cmd::toggle_overlay_generic(app), "托盘切换悬浮窗失败"),
        MENU_SHOW_ORIGINAL => we(cmd::toggle_overlay_original_generic(app), "托盘切换原文显示失败"),
        MENU_SHOW_TRANSLATION => { we(cmd::toggle_overlay_translation_generic(app), "托盘切换译文显示失败"); refresh(app); }
        MENU_CLICK_THROUGH => we(cmd::toggle_overlay_click_through(app), "托盘切换点击穿透失败"),
        MENU_LOCKED => we(cmd::toggle_overlay_locked(app), "托盘切换悬浮窗锁定失败"),
        MENU_TOGGLE_SESSION => toggle_session(app),
        MENU_TOGGLE_PAUSE => toggle_pause_with(app, "托盘切换暂停/继续失败"),
        MENU_CYCLE_TARGET => we(cmd::cycle_target_language_inner(app, &app.state::<AppState>()), "托盘切换目标语言失败"),
        MENU_SHOW_MAIN => focus_main_window(app),
        MENU_QUIT => quit_app(app),
        other => if let Some(page) = navigation_target(other) {
            match cmd::show_main_window_generic(app) {
                Ok(()) => if let Err(err) = app.emit(EVENT_NAVIGATE, NavigatePayload { page: page.to_string(), section: None }) { log::warn!("发送页面跳转事件失败：{err}"); },
                Err(err) => log::warn!("打开主窗口失败：{err}"),
            }
        },
    }
}
pub fn setup_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let menu = build_menu(app, &current_menu_model(app))?;
    let builder = TrayIconBuilder::with_id(TRAY_ID).menu(&menu).show_menu_on_left_click(false)
        .on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event { focus_main_window(tray.app_handle()); });
    let builder = if let Some(icon) = app.default_window_icon() { builder.icon(icon.clone()) } else { builder };
    builder.build(app)?;
    Ok(())
}
fn focus_main_window<R: Runtime>(app: &AppHandle<R>) { we(cmd::show_main_window_generic(app), "打开主窗口失败"); }
pub fn toggle_session<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone(); tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(err) = cmd::toggle_pipeline_session_generic(&app, &state).await {
            let message = err.to_string();
            log::error!("切换翻译会话失败：{message}");
            let shown = app.get_webview_window("main").and_then(|w| w.is_visible().ok()).unwrap_or(false);
            if !shown { crate::notifications::notify(&app, "翻译会话启动失败", &message); }
            emit_session_error(&app, message);
        }
    });
}
fn emit_session_error<R: Runtime>(app: &AppHandle<R>, message: String) {
    if let Err(err) = app.emit(EVENT_PIPELINE_ERROR, PipelineErrorPayload { phase: "会话".into(), message }) { log::warn!("发送会话错误事件失败：{err}"); }
}
pub(crate) fn toggle_pause_with<R: Runtime>(app: &AppHandle<R>, label: &'static str) {
    let app = app.clone(); tauri::async_runtime::spawn(async move {
        if let Err(err) = cmd::toggle_pause_pipeline(&app.state::<AppState>()).await { log::warn!("{label}：{err}"); emit_session_error(&app, err.to_string()); }
    });
}
pub(crate) fn quit_app<R: Runtime>(app: &AppHandle<R>) {
    app.state::<AppState>().quitting.store(true, Ordering::SeqCst);
    let app = app.clone(); tauri::async_runtime::spawn(async move {
        if let Err(err) = app.state::<AppState>().pipeline.stop().await { log::warn!("退出前停止翻译失败：{err}"); }
        app.exit(0);
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    fn running(phase: PipelinePhase) -> PipelineState { PipelineState { running: true, session_id: Some(1), phase, error: None } }
    #[test]
    fn menu_model_reflects_flags_privacy_and_phase() {
        let overlay = OverlaySettings { show_original: false, show_translation: false, click_through: true, locked: true, ..OverlaySettings::default() };
        let m = TrayMenuModel::new(true, &overlay, &PipelineState::idle(), false, UiLanguage::Zh);
        assert!(m.overlay_visible && m.click_through && m.locked && !m.show_original && !m.show_translation && !m.privacy_mode);
        assert_eq!((m.session_label, m.pause_label(), m.pause_enabled(), m.pause_item), ("开始翻译", "暂停翻译", false, TrayPauseItem::DisabledPause));
        let hidden = TrayMenuModel::new(false, &OverlaySettings::default(), &PipelineState::idle(), false, UiLanguage::Zh);
        assert!(!hidden.overlay_visible && hidden.show_original && hidden.show_translation && !hidden.click_through && !hidden.locked);
        assert!(TrayMenuModel::new(true, &OverlaySettings::default(), &PipelineState::idle(), true, UiLanguage::Zh).privacy_mode);
        let en = TrayMenuModel::new(false, &OverlaySettings::default(), &PipelineState::idle(), false, UiLanguage::En);
        assert_eq!((en.session_label, en.pause_label()), ("Start Translation", "Pause Translation"));
        let listening = TrayMenuModel::new(true, &OverlaySettings::default(), &running(PipelinePhase::Listening), false, UiLanguage::Zh);
        assert_eq!((listening.session_label, listening.pause_label(), listening.pause_enabled(), listening.pause_item), ("停止翻译", "暂停翻译", true, TrayPauseItem::Pause));
        let paused = TrayMenuModel::new(true, &OverlaySettings::default(), &running(PipelinePhase::Paused), false, UiLanguage::Zh);
        assert_eq!((paused.session_label, paused.pause_label(), paused.pause_enabled(), paused.pause_item), ("停止翻译", "继续翻译", true, TrayPauseItem::Resume));
    }
    #[test]
    fn tray_text_localizes_every_label_and_navigation_targets() {
        let labels = [(TrayText::OpenMainWindow, "打开主窗口", "Open Main Window"), (TrayText::OpenSettings, "打开设置…", "Open Settings…"), (TrayText::OpenHistory, "打开历史记录…", "Open History…"), (TrayText::PrivacyMode, "隐私模式（不保存历史）", "Privacy Mode (no history)"), (TrayText::ShowOverlay, "显示悬浮窗", "Show Overlay"), (TrayText::ShowOriginal, "显示原文", "Show Original"), (TrayText::ShowTranslation, "显示译文", "Show Translation"), (TrayText::ClickThrough, "点击穿透", "Click-through"), (TrayText::LockPosition, "锁定位置", "Lock Position"), (TrayText::StartTranslation, "开始翻译", "Start Translation"), (TrayText::StopTranslation, "停止翻译", "Stop Translation"), (TrayText::PauseTranslation, "暂停翻译", "Pause Translation"), (TrayText::ResumeTranslation, "继续翻译", "Resume Translation"), (TrayText::CycleTargetLanguage, "切换目标语言", "Cycle Target Language"), (TrayText::Quit, "退出", "Quit")];
        for (key, zh, en) in labels { assert_eq!((tray_text(UiLanguage::Zh, key), tray_text(UiLanguage::En, key)), (zh, en)); }
        assert_eq!((MENU_PRIVACY, MENU_CYCLE_TARGET, navigation_target(MENU_PRIVACY), navigation_target(MENU_CYCLE_TARGET), navigation_target(MENU_OPEN_SETTINGS), navigation_target(MENU_OPEN_HISTORY)), ("privacy_mode", "cycle_target_language", None, None, Some("settings"), Some("history")));
        for id in [MENU_SHOW_MAIN, MENU_TOGGLE_SESSION, MENU_SHOW_TRANSLATION, "unknown"] { assert_eq!(navigation_target(id), None); }
    }

    use std::sync::Arc;
    #[test]
    fn menu_model_navigation_and_menu_event_dispatch() {
        assert_eq!(navigation_target(MENU_OPEN_SETTINGS), Some("settings"));
        assert_eq!(navigation_target(MENU_OPEN_HISTORY), Some("history"));
        assert_eq!(navigation_target(MENU_SHOW_MAIN), None);
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::initialize(dir.path().to_path_buf(), Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app(); app.manage(state);
        let st = app.state::<AppState>();
        let model = current_menu_model(app.handle());
        assert!(!model.overlay_visible && !model.privacy_mode);
        let menu_zh = build_menu(app.handle(), &model).unwrap();
        assert!(!menu_zh.items().unwrap().is_empty());
        let mut privacy = model.clone(); privacy.privacy_mode = true; privacy.language = UiLanguage::En;
        assert!(build_menu(app.handle(), &privacy).is_ok());
        refresh(app.handle());
        // 没有托盘时直接返回
        let no_state_app = tauri::test::mock_app();
        let model_no_state = current_menu_model(no_state_app.handle());
        assert!(!model_no_state.privacy_mode && model_no_state.language == UiLanguage::default());
        // 菜单事件分发（除退出）
        let win = tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::App("index.html".into())).build().unwrap();
        let overlay = tauri::WebviewWindowBuilder::new(&app, "overlay", tauri::WebviewUrl::App("index.html".into())).build().unwrap();
        let _ = win;
        handle_menu_event(app.handle(), MENU_SHOW_OVERLAY);
        handle_menu_event(app.handle(), MENU_SHOW_ORIGINAL);
        handle_menu_event(app.handle(), MENU_SHOW_TRANSLATION);
        handle_menu_event(app.handle(), MENU_CLICK_THROUGH);
        handle_menu_event(app.handle(), MENU_LOCKED);
        handle_menu_event(app.handle(), MENU_TOGGLE_SESSION);
        handle_menu_event(app.handle(), MENU_TOGGLE_PAUSE);
        handle_menu_event(app.handle(), MENU_CYCLE_TARGET);
        handle_menu_event(app.handle(), MENU_SHOW_MAIN);
        handle_menu_event(app.handle(), MENU_OPEN_SETTINGS);
        handle_menu_event(app.handle(), MENU_OPEN_HISTORY);
        handle_menu_event(app.handle(), "unknown-id");
        // 无主窗口时导航/聚焦仅记录日志
        let empty = tauri::test::mock_app();
        focus_main_window(empty.handle());
        handle_menu_event(empty.handle(), MENU_SHOW_MAIN);
        handle_menu_event(empty.handle(), MENU_OPEN_SETTINGS);
        handle_menu_event(empty.handle(), MENU_SHOW_OVERLAY);
        handle_menu_event(empty.handle(), MENU_OPEN_HISTORY);
        assert!(!overlay.is_visible().is_err());
        let _ = st;
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn toggle_session_and_pause_spawn_paths() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::initialize(dir.path().to_path_buf(), Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app(); app.manage(state);
        toggle_session(app.handle());
        toggle_pause_with(app.handle(), "pause failed");
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        emit_session_error(app.handle(), "boom".into());
        let _ = quit_app_for_test_marker(app.handle());
    }
    fn quit_app_for_test_marker<R: Runtime>(app: &AppHandle<R>) -> bool { app.state::<AppState>().quitting.load(Ordering::SeqCst) }
}
