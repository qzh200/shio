//! 系统托盘：随设置与管线状态动态重建的菜单、页面跳转与左键单击行为。

use std::sync::atomic::Ordering;

use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::commands;
use crate::domain::settings::OverlaySettings;
use crate::domain::subtitle::{PipelinePhase, PipelineState};
use crate::frontend_events::{PipelineErrorPayload, EVENT_NAVIGATE, EVENT_PIPELINE_ERROR};
use crate::state::AppState;

const TRAY_ID: &str = "shio-tray";

const MENU_SHOW_OVERLAY: &str = "toggle_overlay";
const MENU_SHOW_ORIGINAL: &str = "toggle_overlay_original";
const MENU_CLICK_THROUGH: &str = "toggle_click_through";
const MENU_LOCKED: &str = "toggle_overlay_locked";
const MENU_TOGGLE_SESSION: &str = "toggle_session";
const MENU_TOGGLE_PAUSE: &str = "toggle_pause";
const MENU_SHOW_MAIN: &str = "show_main";
const MENU_OPEN_SETTINGS: &str = "open_settings";
const MENU_OPEN_HISTORY: &str = "open_history";
const MENU_QUIT: &str = "quit";

/// 托盘「暂停/继续」菜单项的状态。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TrayPauseItem {
    /// 空闲时禁用并显示「暂停翻译」。
    DisabledPause,
    /// 运行中显示「暂停翻译」。
    Pause,
    /// 已暂停时显示「继续翻译」。
    Resume,
}

/// 托盘菜单渲染所需的纯状态（便于单元测试）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TrayMenuModel {
    pub overlay_visible: bool,
    pub show_original: bool,
    pub click_through: bool,
    pub locked: bool,
    pub session_label: &'static str,
    pub pause_item: TrayPauseItem,
}

impl TrayMenuModel {
    pub(crate) fn new(
        overlay_visible: bool,
        overlay: &OverlaySettings,
        pipeline: &PipelineState,
    ) -> Self {
        let pause_item = if !pipeline.running {
            TrayPauseItem::DisabledPause
        } else if pipeline.phase == PipelinePhase::Paused {
            TrayPauseItem::Resume
        } else {
            TrayPauseItem::Pause
        };
        Self {
            overlay_visible,
            show_original: overlay.show_original,
            click_through: overlay.click_through,
            locked: overlay.locked,
            session_label: if pipeline.running {
                "停止翻译"
            } else {
                "开始翻译"
            },
            pause_item,
        }
    }

    pub(crate) fn pause_label(&self) -> &'static str {
        match self.pause_item {
            TrayPauseItem::DisabledPause | TrayPauseItem::Pause => "暂停翻译",
            TrayPauseItem::Resume => "继续翻译",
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

fn build_menu(app: &AppHandle, model: &TrayMenuModel) -> tauri::Result<Menu<tauri::Wry>> {
    let show_overlay = CheckMenuItem::with_id(
        app,
        MENU_SHOW_OVERLAY,
        "显示悬浮窗",
        true,
        model.overlay_visible,
        None::<&str>,
    )?;
    let show_original = CheckMenuItem::with_id(
        app,
        MENU_SHOW_ORIGINAL,
        "显示原文",
        true,
        model.show_original,
        None::<&str>,
    )?;
    let click_through = CheckMenuItem::with_id(
        app,
        MENU_CLICK_THROUGH,
        "点击穿透",
        true,
        model.click_through,
        None::<&str>,
    )?;
    let locked = CheckMenuItem::with_id(
        app,
        MENU_LOCKED,
        "锁定位置",
        true,
        model.locked,
        None::<&str>,
    )?;
    let toggle_session = MenuItem::with_id(
        app,
        MENU_TOGGLE_SESSION,
        model.session_label,
        true,
        None::<&str>,
    )?;
    let toggle_pause = MenuItem::with_id(
        app,
        MENU_TOGGLE_PAUSE,
        model.pause_label(),
        model.pause_enabled(),
        None::<&str>,
    )?;
    let show_main = MenuItem::with_id(app, MENU_SHOW_MAIN, "打开主窗口", true, None::<&str>)?;
    let open_settings =
        MenuItem::with_id(app, MENU_OPEN_SETTINGS, "打开设置…", true, None::<&str>)?;
    let open_history =
        MenuItem::with_id(app, MENU_OPEN_HISTORY, "打开历史记录…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "退出", true, None::<&str>)?;
    let separator_a = PredefinedMenuItem::separator(app)?;
    let separator_b = PredefinedMenuItem::separator(app)?;
    let separator_c = PredefinedMenuItem::separator(app)?;
    let items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![
        &show_overlay,
        &show_original,
        &click_through,
        &locked,
        &separator_a,
        &toggle_session,
        &toggle_pause,
        &separator_b,
        &show_main,
        &open_settings,
        &open_history,
        &separator_c,
        &quit,
    ];
    Menu::with_items(app, &items)
}

fn current_menu_model(app: &AppHandle) -> TrayMenuModel {
    let overlay_visible = app
        .get_webview_window("overlay")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false);
    let Some(state) = app.try_state::<AppState>() else {
        return TrayMenuModel::new(
            overlay_visible,
            &OverlaySettings::default(),
            &PipelineState::idle(),
        );
    };
    let overlay = state.settings.read().unwrap().overlay.clone();
    let pipeline = state.pipeline.state();
    TrayMenuModel::new(overlay_visible, &overlay, &pipeline)
}

/// 按当前设置、管线状态与悬浮窗可见性重建托盘菜单；启动早期无状态时安全跳过。
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let model = current_menu_model(app);
    match build_menu(app, &model) {
        Ok(menu) => {
            if let Err(err) = tray.set_menu(Some(menu)) {
                log::warn!("刷新托盘菜单失败：{err}");
            }
        }
        Err(err) => log::warn!("构建托盘菜单失败：{err}"),
    }
}

/// 创建托盘图标与初始菜单。
pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let model = current_menu_model(app);
    let menu = build_menu(app, &model)?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                MENU_SHOW_OVERLAY => {
                    if let Err(err) = commands::toggle_overlay(app.clone()) {
                        log::warn!("托盘切换悬浮窗失败：{err}");
                    }
                }
                MENU_SHOW_ORIGINAL => {
                    if let Err(err) = commands::toggle_overlay_show_original(app.clone()) {
                        log::warn!("托盘切换原文显示失败：{err}");
                    }
                }
                MENU_CLICK_THROUGH => {
                    if let Err(err) = commands::toggle_overlay_click_through(app) {
                        log::warn!("托盘切换点击穿透失败：{err}");
                    }
                }
                MENU_LOCKED => {
                    if let Err(err) = commands::toggle_overlay_locked(app) {
                        log::warn!("托盘切换悬浮窗锁定失败：{err}");
                    }
                }
                MENU_TOGGLE_SESSION => toggle_session(app),
                MENU_TOGGLE_PAUSE => toggle_pause(app),
                MENU_SHOW_MAIN => focus_main_window(app),
                MENU_QUIT => quit_app(app),
                other => {
                    if let Some(page) = navigation_target(other) {
                        open_page(app, page);
                    }
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn focus_main_window(app: &AppHandle) {
    if let Err(err) = commands::show_main_window(app.clone()) {
        log::warn!("打开主窗口失败：{err}");
    }
}

/// 显示主窗口并通知前端切换到指定页面（`settings` / `history`）。
fn open_page(app: &AppHandle, page: &'static str) {
    match commands::show_main_window(app.clone()) {
        Ok(()) => {
            if let Err(err) = app.emit(EVENT_NAVIGATE, page) {
                log::warn!("发送页面跳转事件失败：{err}");
            }
        }
        Err(err) => log::warn!("打开主窗口失败：{err}"),
    }
}

/// 启动/停止翻译会话；托盘菜单与全局快捷键共用的后台安全入口。
pub fn toggle_session(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(err) = commands::toggle_pipeline_session(&app, &state).await {
            let message = err.to_string();
            log::error!("切换翻译会话失败：{message}");
            let main_visible = app
                .get_webview_window("main")
                .and_then(|window| window.is_visible().ok())
                .unwrap_or(false);
            if !main_visible {
                crate::notifications::notify(&app, "翻译会话启动失败", &message);
            }
            if let Err(emit_err) = app.emit(
                EVENT_PIPELINE_ERROR,
                PipelineErrorPayload {
                    phase: "会话".into(),
                    message,
                },
            ) {
                log::warn!("发送会话错误事件失败：{emit_err}");
            }
        }
    });
}

fn toggle_pause(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(err) = commands::toggle_pause_pipeline(&state).await {
            log::warn!("托盘切换暂停/继续失败：{err}");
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

/// 退出应用：停止翻译会话并退出（托盘退出与关闭行为=退出共用）。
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
        PipelineState {
            running: true,
            session_id: Some(1),
            phase,
            error: None,
        }
    }

    #[test]
    fn menu_model_reflects_overlay_flags() {
        let overlay = OverlaySettings {
            show_original: false,
            click_through: true,
            locked: true,
            ..OverlaySettings::default()
        };
        let model = TrayMenuModel::new(true, &overlay, &PipelineState::idle());
        assert!(model.overlay_visible);
        assert!(!model.show_original);
        assert!(model.click_through);
        assert!(model.locked);
        assert_eq!(model.session_label, "开始翻译");
        assert_eq!(model.pause_item, TrayPauseItem::DisabledPause);
        assert_eq!(model.pause_label(), "暂停翻译");
        assert!(!model.pause_enabled());

        let hidden = TrayMenuModel::new(false, &OverlaySettings::default(), &PipelineState::idle());
        assert!(!hidden.overlay_visible);
        assert!(hidden.show_original);
        assert!(!hidden.click_through);
        assert!(!hidden.locked);
    }

    #[test]
    fn menu_model_reflects_pipeline_phase() {
        let overlay = OverlaySettings::default();
        let idle = TrayMenuModel::new(false, &overlay, &PipelineState::idle());
        assert_eq!(idle.session_label, "开始翻译");
        assert!(!idle.pause_enabled());
        assert_eq!(idle.pause_label(), "暂停翻译");

        let listening =
            TrayMenuModel::new(true, &overlay, &running_state(PipelinePhase::Listening));
        assert_eq!(listening.session_label, "停止翻译");
        assert!(listening.pause_enabled());
        assert_eq!(listening.pause_label(), "暂停翻译");
        assert_eq!(listening.pause_item, TrayPauseItem::Pause);

        let paused = TrayMenuModel::new(true, &overlay, &running_state(PipelinePhase::Paused));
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
        assert_eq!(navigation_target("unknown"), None);
    }
}
