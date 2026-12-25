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

use tauri::{Emitter, Manager, WindowEvent};

use crate::commands::apply_overlay_settings;
use crate::frontend_events::{
    AudioLevelPayload, PipelineErrorPayload, EVENT_AUDIO_LEVEL, EVENT_PIPELINE_ERROR,
    EVENT_PIPELINE_STATE, EVENT_SUBTITLE,
};
use crate::pipeline::{EventSink, PipelineEvent};
use crate::state::AppState;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let sink_handle = handle.clone();
            let sink: EventSink = Arc::new(move |event| {
                let result = match event {
                    PipelineEvent::Subtitle(segment) => sink_handle.emit(EVENT_SUBTITLE, &segment),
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
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if !state.quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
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
            commands::session_markdown,
            commands::export_session_markdown,
            commands::show_overlay,
            commands::hide_overlay,
            commands::toggle_overlay,
            commands::show_main_window,
            commands::set_overlay_click_through,
            commands::test_asr,
            commands::test_translation,
            commands::list_whisper_models,
            commands::download_whisper_model,
            commands::app_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Shio");
}
