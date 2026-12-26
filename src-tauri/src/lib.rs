pub mod audio;
pub mod commands;
pub mod domain;
pub mod frontend_events;
pub mod paths;
pub mod pipeline;
pub mod providers;
pub mod state;
pub mod storage;
pub mod tray;

use std::sync::atomic::Ordering;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::commands::{apply_overlay_settings, handle_overlay_moved};
use crate::frontend_events::{
    AudioLevelPayload, PipelineErrorPayload, EVENT_AUDIO_LEVEL, EVENT_PIPELINE_ERROR,
    EVENT_PIPELINE_STATE, EVENT_SUBTITLE, EVENT_SUBTITLE_INTERIM,
};
use crate::pipeline::{EventSink, PipelineEvent};
use crate::state::AppState;

#[derive(Clone, Copy)]
enum ShortcutAction {
    Session,
    Overlay,
    ClickThrough,
}

/// 注册全局快捷键；单个快捷键注册失败只记录日志，不影响应用启动。
fn register_global_shortcuts(app: &AppHandle) {
    let bindings = [
        ("Ctrl+Shift+Space", ShortcutAction::Session),
        ("Ctrl+Shift+H", ShortcutAction::Overlay),
        ("Ctrl+Shift+L", ShortcutAction::ClickThrough),
    ];
    for (accelerator, action) in bindings {
        let result =
            app.global_shortcut()
                .on_shortcut(accelerator, move |app, _shortcut, event| {
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    match action {
                        ShortcutAction::Session => tray::toggle_session(app),
                        ShortcutAction::Overlay => {
                            if let Err(err) = commands::toggle_overlay(app.clone()) {
                                eprintln!("快捷键切换悬浮窗失败：{err}");
                            }
                        }
                        ShortcutAction::ClickThrough => {
                            if let Err(err) = commands::toggle_overlay_click_through(app) {
                                eprintln!("快捷键切换点击穿透失败：{err}");
                            }
                        }
                    }
                });
        if let Err(err) = result {
            eprintln!("注册全局快捷键 {accelerator} 失败：{err}");
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();
            let sink_handle = handle.clone();
            let sink: EventSink = Arc::new(move |event| {
                let result = match event {
                    PipelineEvent::Subtitle(segment) => sink_handle.emit(EVENT_SUBTITLE, &segment),
                    PipelineEvent::Interim(interim) => {
                        sink_handle.emit(EVENT_SUBTITLE_INTERIM, &interim)
                    }
                    PipelineEvent::State(state) => sink_handle.emit(EVENT_PIPELINE_STATE, &state),
                    PipelineEvent::Level(rms) => {
                        sink_handle.emit(EVENT_AUDIO_LEVEL, AudioLevelPayload { rms })
                    }
                    PipelineEvent::Error { phase, message } => sink_handle.emit(
                        EVENT_PIPELINE_ERROR,
                        PipelineErrorPayload { phase, message },
                    ),
                };
                if let Err(err) = result {
                    eprintln!("发送前端事件失败：{err}");
                }
            });
            let state = AppState::initialize(paths::data_dir(), sink)?;
            let overlay = state.settings.read().unwrap().overlay.clone();
            app.manage(state);
            tray::setup_tray(&handle)?;
            apply_overlay_settings(&handle, &overlay);
            register_global_shortcuts(&handle);
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let state = window.state::<AppState>();
                if !state.quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            WindowEvent::Moved(position) if window.label() == "overlay" => {
                let state = window.state::<AppState>();
                let scale_factor = window.scale_factor().unwrap_or(1.0);
                handle_overlay_moved(window.app_handle(), &state, *position, scale_factor);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::reset_settings,
            commands::list_audio_devices,
            commands::start_session,
            commands::stop_session,
            commands::pipeline_state,
            commands::list_sessions,
            commands::session_segments,
            commands::delete_session,
            commands::clear_history,
            commands::search_history,
            commands::rename_session,
            commands::export_session,
            commands::show_overlay,
            commands::hide_overlay,
            commands::toggle_overlay,
            commands::show_main_window,
            commands::set_overlay_click_through,
            commands::reset_overlay_position,
            commands::test_asr,
            commands::test_translation,
            commands::list_whisper_models,
            commands::download_whisper_model,
            commands::delete_whisper_model,
            commands::engine_readiness,
            commands::open_data_dir,
            commands::app_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Shio");
}
