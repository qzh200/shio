use aws_lc_sqlcipher as _;
pub mod audio;
pub mod commands;
pub mod domain;
pub mod frontend_events;
pub mod notifications;
pub mod paths;
pub mod pipeline;
pub mod providers;
pub mod runtime_stats;
pub mod shortcuts;
pub mod state;
pub mod storage;
pub mod tray;
use crate::commands::{adopt_main_window_size, apply_overlay_settings, handle_overlay_moved, handle_overlay_resized};
use crate::domain::settings::CloseBehavior;
use crate::frontend_events::{
    AudioLevelPayload, PipelineDroppedPayload, PipelineErrorPayload, RetranslateProgressPayload,
    EVENT_AUDIO_LEVEL, EVENT_PIPELINE_DROPPED, EVENT_PIPELINE_ERROR, EVENT_PIPELINE_STATE,
    EVENT_RETRANSLATE_PROGRESS, EVENT_SUBTITLE, EVENT_SUBTITLE_INTERIM,
};
use crate::pipeline::{EventSink, PipelineEvent};
use crate::state::AppState;
use crate::storage::secrets::SystemSecretStore;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
use tauri_plugin_window_state::{Builder as Ws, StateFlags};
const MINIMIZED_LAUNCH_ARG: &str = "--minimized";
macro_rules! app_commands {
    ($($cmd:ident)*) => {
        tauri::generate_handler![$(commands::$cmd),*]
    };
}
fn build_log_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    let folder = Target::new(TargetKind::Folder {
        path: paths::log_dir(),
        file_name: Some("shio".into()),
    });
    tauri_plugin_log::Builder::new()
        .targets([Target::new(TargetKind::Stdout), folder])
        .level(log::LevelFilter::Info)
        .max_file_size(2 * 1024 * 1024)
        .rotation_strategy(RotationStrategy::KeepOne)
        .build()
}
fn handle_main_close_requested(window: &tauri::Window, api: &tauri::CloseRequestApi) {
    let state = window.state::<AppState>();
    if state.quitting.load(Ordering::SeqCst) {
        return;
    }
    match state.settings.read().unwrap().general.close_behavior {
        CloseBehavior::Quit => {
            api.prevent_close();
            tray::quit_app(window.app_handle());
        }
        CloseBehavior::Tray => {
            api.prevent_close();
            let _ = window.hide();
            if !state.settings.read().unwrap().general.tray_hint_shown {
                notifications::notify(
                    window.app_handle(),
                    "Shio 仍在后台运行",
                    "关闭主窗口后仍可通过托盘或全局快捷键继续翻译。",
                );
                let mut settings = state.settings.read().unwrap().clone();
                settings.general.tray_hint_shown = true;
                if let Err(err) = commands::persist_settings(window.app_handle(), &state, settings)
                {
                    log::warn!("保存托盘提示状态失败：{err}");
                }
            }
        }
    };
}
fn launched_minimized(args: impl IntoIterator<Item = String>) -> bool {
    args.into_iter().any(|a| a == MINIMIZED_LAUNCH_ARG)
}
fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}
fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let dir = paths::log_dir();
        let _ = std::fs::create_dir_all(&dir);
        let line = format!(
            "[{}] {info}\n",
            chrono::Local::now().format("%Y-%m-%d %H:%M:%S")
        );
        use std::io::Write;
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("shio-panic.log"))
        {
            let _ = file.write_all(line.as_bytes());
        }
        default_hook(info);
    }));
}
pub fn run() {
    install_panic_hook();
    tauri::Builder::default()
        .plugin(build_log_plugin())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .args([MINIMIZED_LAUNCH_ARG])
                .build(),
        )
        .plugin(
            Ws::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .with_denylist(&["overlay"])
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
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
                    PipelineEvent::State(state) => {
                        let result = sink_handle.emit(EVENT_PIPELINE_STATE, &state);
                        tray::refresh(&sink_handle);
                        result
                    }
                    PipelineEvent::Level(rms) => {
                        sink_handle.emit(EVENT_AUDIO_LEVEL, AudioLevelPayload { rms })
                    }
                    PipelineEvent::Error { phase, message } => sink_handle.emit(
                        EVENT_PIPELINE_ERROR,
                        PipelineErrorPayload { phase, message },
                    ),
                    PipelineEvent::Dropped { session_id, dropped } => sink_handle.emit(
                        EVENT_PIPELINE_DROPPED,
                        PipelineDroppedPayload { session_id, dropped },
                    ),
                    PipelineEvent::RetranslateProgress { session_id, done, total } => {
                        sink_handle.emit(
                            EVENT_RETRANSLATE_PROGRESS,
                            RetranslateProgressPayload { session_id, done, total },
                        )
                    }
                };
                if let Err(err) = result {
                    log::warn!("发送前端事件失败：{err}");
                }
            });
            let dir = paths::data_dir();
            let secrets = Arc::new(SystemSecretStore::new());
            let state = AppState::initialize_with_secrets(dir, sink, secrets)?;
            let settings = state.settings.read().unwrap().clone();
            let launch_at_login = settings.general.launch_at_login;
            app.manage(state);
            let managed = handle.state::<AppState>();
            tray::setup_tray(&handle)?;
            apply_overlay_settings(&handle, &settings.overlay);
            adopt_main_window_size(&handle, &managed);
            commands::sync_autostart(&handle, launch_at_login);
            shortcuts::apply_shortcuts(&handle, &managed);
            if !launched_minimized(std::env::args()) {
                show_main(&handle);
            }
            log::info!("Shio 启动完成，数据目录：{}", paths::data_dir().display());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "main" {
                    handle_main_close_requested(window, api);
                } else {
                    let state = window.state::<AppState>();
                    if !state.quitting.load(Ordering::SeqCst) {
                        api.prevent_close();
                        let _ = window.hide();
                        tray::refresh(window.app_handle());
                    }
                }
            }
            WindowEvent::Moved(pos) if window.label() == "overlay" => {
                let state = window.state::<AppState>();
                let scale = window.scale_factor().unwrap_or(1.0);
                handle_overlay_moved(window.app_handle(), &state, *pos, scale);
            }
            WindowEvent::Resized(size) if window.label() == "overlay" => {
                let scale = window.scale_factor().unwrap_or(1.0);
                handle_overlay_resized(window, *size, scale);
            }
            WindowEvent::Resized(size) if window.label() == "main" => {
                let scale = window.scale_factor().unwrap_or(1.0);
                commands::handle_main_resized(window, *size, scale);
            }
            _ => {}
        })
        .invoke_handler(app_commands![
            get_settings patch_settings reset_settings reset_settings_section secret_status clear_api_key
            shortcut_status export_diagnostics check_update install_update list_audio_devices
            list_audio_processes start_session stop_session pause_session resume_session pipeline_state
            list_sessions_page session_segments retranslate_segment retranslate_session delete_session
            clear_history search_history rename_session export_session export_library set_session_favorite
            delete_segment usage_stats session_diagnostics prune_history backup_data restore_backup
            session_audio_path last_open_session end_open_session set_history_encryption show_overlay
            hide_overlay toggle_overlay toggle_overlay_show_original toggle_overlay_show_translation
            set_overlay_preset show_main_window set_overlay_click_through reset_overlay_position test_asr
            test_translation list_speech_models download_speech_model delete_speech_model benchmark_asr
            engine_readiness open_data_dir open_logs_dir data_stats app_info import_glossary
            export_glossary clear_translation_cache detect_docker runtime_stats notify_user
            toggle_mic_mute apply_scene_preset cycle_scene_preset cycle_target_language
        ])
        .run(tauri::generate_context!())
        .expect("error while running Shio");
}
