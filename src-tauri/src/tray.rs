//! 系统托盘：菜单项与左键单击行为。

use std::sync::atomic::Ordering;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::commands;
use crate::frontend_events::{PipelineErrorPayload, EVENT_PIPELINE_ERROR};
use crate::state::AppState;

const MENU_TOGGLE_OVERLAY: &str = "toggle_overlay";
const MENU_TOGGLE_SESSION: &str = "toggle_session";
const MENU_SHOW_MAIN: &str = "show_main";
const MENU_QUIT: &str = "quit";

/// 创建托盘图标与菜单。
pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let toggle_overlay_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_OVERLAY,
        "显示/隐藏悬浮窗",
        true,
        None::<&str>,
    )?;
    let toggle_session_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_SESSION,
        "开始/停止翻译",
        true,
        None::<&str>,
    )?;
    let show_main_item = MenuItem::with_id(app, MENU_SHOW_MAIN, "打开主窗口", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "退出", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &toggle_overlay_item,
            &toggle_session_item,
            &show_main_item,
            &quit_item,
        ],
    )?;

    TrayIconBuilder::with_id("shio-tray")
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_TOGGLE_OVERLAY => {
                if let Err(err) = commands::toggle_overlay(app.clone()) {
                    eprintln!("托盘切换悬浮窗失败：{err}");
                }
            }
            MENU_TOGGLE_SESSION => toggle_session(app),
            MENU_SHOW_MAIN => focus_main_window(app),
            MENU_QUIT => quit_app(app),
            _ => {}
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
        eprintln!("打开主窗口失败：{err}");
    }
}

fn toggle_session(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(err) = commands::toggle_pipeline_session(&app, &state).await {
            if let Err(emit_err) = app.emit(
                EVENT_PIPELINE_ERROR,
                PipelineErrorPayload {
                    phase: "会话".into(),
                    message: err.to_string(),
                },
            ) {
                eprintln!("发送会话错误事件失败：{emit_err}");
            }
        }
    });
}

fn quit_app(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.quitting.store(true, Ordering::SeqCst);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        if let Err(err) = state.pipeline.stop().await {
            eprintln!("退出前停止翻译失败：{err}");
        }
        app.exit(0);
    });
}
