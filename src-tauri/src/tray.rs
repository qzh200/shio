use crate::commands as cmd;
use crate::domain::error::AppResult;
use crate::domain::settings::{OverlaySettings, UiLanguage};
use crate::domain::subtitle::{PipelinePhase, PipelineState};
use crate::frontend_events::{PipelineErrorPayload, EVENT_NAVIGATE, EVENT_PIPELINE_ERROR};
use crate::state::AppState;
use std::sync::atomic::Ordering;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
type Check = CheckMenuItem<tauri::Wry>;
type Item = MenuItem<tauri::Wry>;
const TRAY_ID: &str = "shio-tray";
const MENU_SHOW_OVERLAY: &str = "toggle_overlay";
const MENU_SHOW_ORIGINAL: &str = "toggle_overlay_original";
const MENU_SHOW_TRANSLATION: &str = "toggle_overlay_translation";
const MENU_CLICK_THROUGH: &str = "toggle_click_through";
const MENU_LOCKED: &str = "toggle_overlay_locked";
const MENU_TOGGLE_SESSION: &str = "toggle_session";
const MENU_TOGGLE_PAUSE: &str = "toggle_pause";
const MENU_SHOW_MAIN: &str = "show_main";
const MENU_OPEN_SETTINGS: &str = "open_settings";
const MENU_OPEN_HISTORY: &str = "open_history";
const MENU_PRIVACY: &str = "privacy_mode";
const MENU_CYCLE_TARGET: &str = "cycle_target_language";
const MENU_QUIT: &str = "quit";
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayText {
    OpenMainWindow,
    OpenSettings,
    OpenHistory,
    PrivacyMode,
    ShowOverlay,
    ShowOriginal,
    ShowTranslation,
    ClickThrough,
    LockPosition,
    StartTranslation,
    StopTranslation,
    PauseTranslation,
    ResumeTranslation,
    CycleTargetLanguage,
    Quit,
}
fn tray_text(language: UiLanguage, key: TrayText) -> &'static str {
    match (language, key) {
        (UiLanguage::Zh, TrayText::OpenMainWindow) => "打开主窗口",
        (UiLanguage::En, TrayText::OpenMainWindow) => "Open Main Window",
        (UiLanguage::Zh, TrayText::OpenSettings) => "打开设置…",
        (UiLanguage::En, TrayText::OpenSettings) => "Open Settings…",
        (UiLanguage::Zh, TrayText::OpenHistory) => "打开历史记录…",
        (UiLanguage::En, TrayText::OpenHistory) => "Open History…",
        (UiLanguage::Zh, TrayText::PrivacyMode) => "隐私模式（不保存历史）",
        (UiLanguage::En, TrayText::PrivacyMode) => "Privacy Mode (no history)",
        (UiLanguage::Zh, TrayText::ShowOverlay) => "显示悬浮窗",
        (UiLanguage::En, TrayText::ShowOverlay) => "Show Overlay",
        (UiLanguage::Zh, TrayText::ShowOriginal) => "显示原文",
        (UiLanguage::En, TrayText::ShowOriginal) => "Show Original",
        (UiLanguage::Zh, TrayText::ShowTranslation) => "显示译文",
        (UiLanguage::En, TrayText::ShowTranslation) => "Show Translation",
        (UiLanguage::Zh, TrayText::ClickThrough) => "点击穿透",
        (UiLanguage::En, TrayText::ClickThrough) => "Click-through",
        (UiLanguage::Zh, TrayText::LockPosition) => "锁定位置",
        (UiLanguage::En, TrayText::LockPosition) => "Lock Position",
        (UiLanguage::Zh, TrayText::StartTranslation) => "开始翻译",
        (UiLanguage::En, TrayText::StartTranslation) => "Start Translation",
        (UiLanguage::Zh, TrayText::StopTranslation) => "停止翻译",
        (UiLanguage::En, TrayText::StopTranslation) => "Stop Translation",
        (UiLanguage::Zh, TrayText::PauseTranslation) => "暂停翻译",
        (UiLanguage::En, TrayText::PauseTranslation) => "Pause Translation",
        (UiLanguage::Zh, TrayText::ResumeTranslation) => "继续翻译",
        (UiLanguage::En, TrayText::ResumeTranslation) => "Resume Translation",
        (UiLanguage::Zh, TrayText::CycleTargetLanguage) => "切换目标语言",
        (UiLanguage::En, TrayText::CycleTargetLanguage) => "Cycle Target Language",
        (UiLanguage::Zh, TrayText::Quit) => "退出",
        (UiLanguage::En, TrayText::Quit) => "Quit",
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TrayPauseItem {
    DisabledPause,
    Pause,
    Resume,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TrayMenuModel {
    pub overlay_visible: bool,
    pub show_original: bool,
    pub show_translation: bool,
    pub click_through: bool,
    pub locked: bool,
    pub privacy_mode: bool,
    pub language: UiLanguage,
    pub session_label: &'static str,
    pub pause_item: TrayPauseItem,
}
impl TrayMenuModel {
    pub(crate) fn new(v: bool, o: &OverlaySettings, p: &PipelineState, privacy_mode: bool, language: UiLanguage) -> Self {
        let pause_item = match (p.running, p.phase == PipelinePhase::Paused) {
            (false, _) => TrayPauseItem::DisabledPause,
            (true, true) => TrayPauseItem::Resume,
            (true, false) => TrayPauseItem::Pause,
        };
        let session_label = tray_text(language, if p.running { TrayText::StopTranslation } else { TrayText::StartTranslation });
        Self { overlay_visible: v, show_original: o.show_original, show_translation: o.show_translation, click_through: o.click_through, locked: o.locked, privacy_mode, language, session_label, pause_item }
    }
    pub(crate) fn pause_label(&self) -> &'static str {
        match self.pause_item {
            TrayPauseItem::Resume => tray_text(self.language, TrayText::ResumeTranslation),
            _ => tray_text(self.language, TrayText::PauseTranslation),
        }
    }
    pub(crate) fn pause_enabled(&self) -> bool {
        !matches!(self.pause_item, TrayPauseItem::DisabledPause)
    }
}
fn navigation_target(menu_id: &str) -> Option<&'static str> {
    match menu_id {
        MENU_OPEN_SETTINGS => Some("settings"),
        MENU_OPEN_HISTORY => Some("history"),
        _ => None,
    }
}
fn check_item(app: &AppHandle, id: &str, text: &str, on: bool) -> tauri::Result<Check> {
    CheckMenuItem::with_id(app, id, text, true, on, None::<&str>)
}
fn menu_item(app: &AppHandle, id: &str, text: &str, on: bool) -> tauri::Result<Item> {
    MenuItem::with_id(app, id, text, on, None::<&str>)
}
fn build_menu(app: &AppHandle, m: &TrayMenuModel) -> tauri::Result<Menu<tauri::Wry>> {
    let l = m.language;
    let show_overlay = check_item(app, MENU_SHOW_OVERLAY, tray_text(l, TrayText::ShowOverlay), m.overlay_visible)?;
    let show_original = check_item(app, MENU_SHOW_ORIGINAL, tray_text(l, TrayText::ShowOriginal), m.show_original)?;
    let show_translation = check_item(app, MENU_SHOW_TRANSLATION, tray_text(l, TrayText::ShowTranslation), m.show_translation)?;
    let click_through = check_item(app, MENU_CLICK_THROUGH, tray_text(l, TrayText::ClickThrough), m.click_through)?;
    let locked = check_item(app, MENU_LOCKED, tray_text(l, TrayText::LockPosition), m.locked)?;
    let toggle_session = menu_item(app, MENU_TOGGLE_SESSION, m.session_label, true)?;
    let toggle_pause = menu_item(app, MENU_TOGGLE_PAUSE, m.pause_label(), m.pause_enabled())?;
    let cycle_target = menu_item(app, MENU_CYCLE_TARGET, tray_text(l, TrayText::CycleTargetLanguage), true)?;
    let show_main = menu_item(app, MENU_SHOW_MAIN, tray_text(l, TrayText::OpenMainWindow), true)?;
    let open_settings = menu_item(app, MENU_OPEN_SETTINGS, tray_text(l, TrayText::OpenSettings), true)?;
    let open_history = menu_item(app, MENU_OPEN_HISTORY, tray_text(l, TrayText::OpenHistory), true)?;
    let privacy = menu_item(app, MENU_PRIVACY, tray_text(l, TrayText::PrivacyMode), false)?;
    let quit = menu_item(app, MENU_QUIT, tray_text(l, TrayText::Quit), true)?;
    let s0 = PredefinedMenuItem::separator(app)?;
    let s1 = PredefinedMenuItem::separator(app)?;
    let s2 = PredefinedMenuItem::separator(app)?;
    let s3 = PredefinedMenuItem::separator(app)?;
    let items: Vec<&dyn IsMenuItem<tauri::Wry>> = if m.privacy_mode {
        vec![&privacy, &s0, &show_overlay, &show_original, &show_translation, &click_through, &locked, &s1, &toggle_session, &toggle_pause, &cycle_target, &s2, &show_main, &open_settings, &open_history, &s3, &quit]
    } else {
        vec![&show_overlay, &show_original, &show_translation, &click_through, &locked, &s1, &toggle_session, &toggle_pause, &cycle_target, &s2, &show_main, &open_settings, &open_history, &s3, &quit]
    };
    Menu::with_items(app, &items)
}
fn current_menu_model(app: &AppHandle) -> TrayMenuModel {
    let visible = app.get_webview_window("overlay").and_then(|w| w.is_visible().ok()).unwrap_or(false);
    let Some(state) = app.try_state::<AppState>() else {
        let overlay = OverlaySettings::default();
        let pipeline = PipelineState::idle();
        return TrayMenuModel::new(visible, &overlay, &pipeline, false, UiLanguage::default());
    };
    let settings = state.settings.read().unwrap();
    let pipeline = state.pipeline.state();
    TrayMenuModel::new(visible, &settings.overlay, &pipeline, !settings.history.enabled, settings.general.language)
}
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    match build_menu(app, &current_menu_model(app)) {
        Ok(menu) => {
            if let Err(err) = tray.set_menu(Some(menu)) {
                log::warn!("刷新托盘菜单失败：{err}");
            }
        }
        Err(err) => log::warn!("构建托盘菜单失败：{err}"),
    }
}
fn we<T>(r: AppResult<T>, what: &str) {
    if let Err(err) = r {
        log::warn!("{what}：{err}");
    }
}
pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_menu(app, &current_menu_model(app))?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                MENU_SHOW_OVERLAY => we(cmd::toggle_overlay(app.clone()), "托盘切换悬浮窗失败"),
                MENU_SHOW_ORIGINAL => we(cmd::toggle_overlay_show_original(app.clone()), "托盘切换原文显示失败"),
                MENU_SHOW_TRANSLATION => {
                    we(cmd::toggle_overlay_show_translation(app.clone()), "托盘切换译文显示失败");
                    refresh(app);
                }
                MENU_CLICK_THROUGH => we(cmd::toggle_overlay_click_through(app), "托盘切换点击穿透失败"),
                MENU_LOCKED => we(cmd::toggle_overlay_locked(app), "托盘切换悬浮窗锁定失败"),
                MENU_TOGGLE_SESSION => toggle_session(app),
                MENU_TOGGLE_PAUSE => toggle_pause_with(app, "托盘切换暂停/继续失败"),
                MENU_CYCLE_TARGET => we(cmd::cycle_target_language(app.clone(), app.state::<AppState>()), "托盘切换目标语言失败"),
                MENU_SHOW_MAIN => focus_main_window(app),
                MENU_QUIT => quit_app(app),
                other => {
                    if let Some(page) = navigation_target(other) {
                        match cmd::show_main_window(app.clone()) {
                            Ok(()) => {
                                if let Err(err) = app.emit(EVENT_NAVIGATE, page) {
                                    log::warn!("发送页面跳转事件失败：{err}");
                                }
                            }
                            Err(err) => log::warn!("打开主窗口失败：{err}"),
                        }
                    }
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                focus_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}
fn focus_main_window(app: &AppHandle) {
    we(cmd::show_main_window(app.clone()), "打开主窗口失败");
}
pub fn toggle_session(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(err) = cmd::toggle_pipeline_session(&app, &state).await {
            let message = err.to_string();
            log::error!("切换翻译会话失败：{message}");
            let shown = app.get_webview_window("main").and_then(|w| w.is_visible().ok()).unwrap_or(false);
            if !shown {
                crate::notifications::notify(&app, "翻译会话启动失败", &message);
            }
            emit_session_error(&app, message);
        }
    });
}
fn emit_session_error(app: &AppHandle, message: String) {
    let payload = PipelineErrorPayload { phase: "会话".into(), message };
    if let Err(err) = app.emit(EVENT_PIPELINE_ERROR, payload) {
        log::warn!("发送会话错误事件失败：{err}");
    }
}
pub(crate) fn toggle_pause_with(app: &AppHandle, label: &'static str) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(err) = cmd::toggle_pause_pipeline(&state).await {
            log::warn!("{label}：{err}");
            emit_session_error(&app, err.to_string());
        }
    });
}
pub(crate) fn quit_app(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.quitting.store(true, Ordering::SeqCst);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(err) = state.pipeline.stop().await {
            log::warn!("退出前停止翻译失败：{err}");
        }
        app.exit(0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn running_state(phase: PipelinePhase) -> PipelineState {
        PipelineState { running: true, session_id: Some(1), phase, error: None }
    }

    #[test]
    fn menu_model_reflects_overlay_flags_including_show_translation() {
        let overlay = OverlaySettings { show_original: false, show_translation: false, click_through: true, locked: true, ..OverlaySettings::default() };
        let model = TrayMenuModel::new(true, &overlay, &PipelineState::idle(), false, UiLanguage::Zh);
        assert!(model.overlay_visible);
        assert!(!model.show_original);
        assert!(!model.show_translation);
        assert!(model.click_through);
        assert!(model.locked);
        assert!(!model.privacy_mode);
        assert_eq!(model.session_label, "开始翻译");
        assert_eq!(model.pause_item, TrayPauseItem::DisabledPause);
        assert_eq!(model.pause_label(), "暂停翻译");
        assert!(!model.pause_enabled());

        let hidden = TrayMenuModel::new(false, &OverlaySettings::default(), &PipelineState::idle(), false, UiLanguage::Zh);
        assert!(!hidden.overlay_visible);
        assert!(hidden.show_original);
        assert!(hidden.show_translation);
        assert!(!hidden.click_through);
        assert!(!hidden.locked);
    }

    #[test]
    fn menu_model_shows_privacy_mode_when_history_disabled() {
        let model = TrayMenuModel::new(true, &OverlaySettings::default(), &PipelineState::idle(), true, UiLanguage::Zh);
        assert!(model.privacy_mode);
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::PrivacyMode), "隐私模式（不保存历史）");
        assert_eq!(tray_text(UiLanguage::En, TrayText::PrivacyMode), "Privacy Mode (no history)");
        assert_eq!(MENU_PRIVACY, "privacy_mode");
        assert_eq!(navigation_target(MENU_PRIVACY), None);
    }

    #[test]
    fn tray_text_localizes_every_label_and_cycle_target_item() {
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::OpenMainWindow), "打开主窗口");
        assert_eq!(tray_text(UiLanguage::En, TrayText::OpenMainWindow), "Open Main Window");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::OpenSettings), "打开设置…");
        assert_eq!(tray_text(UiLanguage::En, TrayText::OpenSettings), "Open Settings…");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::OpenHistory), "打开历史记录…");
        assert_eq!(tray_text(UiLanguage::En, TrayText::OpenHistory), "Open History…");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::ShowOverlay), "显示悬浮窗");
        assert_eq!(tray_text(UiLanguage::En, TrayText::ShowOverlay), "Show Overlay");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::ShowOriginal), "显示原文");
        assert_eq!(tray_text(UiLanguage::En, TrayText::ShowOriginal), "Show Original");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::ShowTranslation), "显示译文");
        assert_eq!(tray_text(UiLanguage::En, TrayText::ShowTranslation), "Show Translation");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::ClickThrough), "点击穿透");
        assert_eq!(tray_text(UiLanguage::En, TrayText::ClickThrough), "Click-through");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::LockPosition), "锁定位置");
        assert_eq!(tray_text(UiLanguage::En, TrayText::LockPosition), "Lock Position");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::StartTranslation), "开始翻译");
        assert_eq!(tray_text(UiLanguage::En, TrayText::StartTranslation), "Start Translation");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::StopTranslation), "停止翻译");
        assert_eq!(tray_text(UiLanguage::En, TrayText::StopTranslation), "Stop Translation");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::PauseTranslation), "暂停翻译");
        assert_eq!(tray_text(UiLanguage::En, TrayText::PauseTranslation), "Pause Translation");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::ResumeTranslation), "继续翻译");
        assert_eq!(tray_text(UiLanguage::En, TrayText::ResumeTranslation), "Resume Translation");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::CycleTargetLanguage), "切换目标语言");
        assert_eq!(tray_text(UiLanguage::En, TrayText::CycleTargetLanguage), "Cycle Target Language");
        assert_eq!(tray_text(UiLanguage::Zh, TrayText::Quit), "退出");
        assert_eq!(tray_text(UiLanguage::En, TrayText::Quit), "Quit");
        assert_eq!(MENU_CYCLE_TARGET, "cycle_target_language");
        assert_eq!(navigation_target(MENU_CYCLE_TARGET), None);
    }

    #[test]
    fn menu_model_localizes_session_and_pause_labels() {
        let overlay = OverlaySettings::default();
        let idle = TrayMenuModel::new(false, &overlay, &PipelineState::idle(), false, UiLanguage::En);
        assert_eq!(idle.session_label, "Start Translation");
        assert_eq!(idle.pause_label(), "Pause Translation");
        let paused = TrayMenuModel::new(true, &overlay, &running_state(PipelinePhase::Paused), false, UiLanguage::En);
        assert_eq!(paused.session_label, "Stop Translation");
        assert_eq!(paused.pause_label(), "Resume Translation");
    }

    #[test]
    fn menu_model_reflects_pipeline_phase() {
        let overlay = OverlaySettings::default();
        let idle = TrayMenuModel::new(false, &overlay, &PipelineState::idle(), false, UiLanguage::Zh);
        assert_eq!(idle.session_label, "开始翻译");
        assert!(!idle.pause_enabled());

        let listening = TrayMenuModel::new(true, &overlay, &running_state(PipelinePhase::Listening), false, UiLanguage::Zh);
        assert_eq!(listening.session_label, "停止翻译");
        assert!(listening.pause_enabled());
        assert_eq!(listening.pause_label(), "暂停翻译");
        assert_eq!(listening.pause_item, TrayPauseItem::Pause);

        let paused = TrayMenuModel::new(true, &overlay, &running_state(PipelinePhase::Paused), false, UiLanguage::Zh);
        assert_eq!(paused.session_label, "停止翻译");
        assert!(paused.pause_enabled());
        assert_eq!(paused.pause_label(), "继续翻译");
        assert_eq!(paused.pause_item, TrayPauseItem::Resume);
    }

    #[test]
    fn menu_navigation_targets_match_frontend_pages() {
        assert_eq!(navigation_target(MENU_OPEN_SETTINGS), Some("settings"));
        assert_eq!(navigation_target(MENU_OPEN_HISTORY), Some("history"));
        assert_eq!(navigation_target(MENU_SHOW_MAIN), None);
        assert_eq!(navigation_target(MENU_TOGGLE_SESSION), None);
        assert_eq!(navigation_target(MENU_SHOW_TRANSLATION), None);
        assert_eq!(navigation_target("unknown"), None);
    }
}
