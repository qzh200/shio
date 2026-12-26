pub mod audio;
pub mod commands;
pub mod domain;
pub mod frontend_events;
pub mod notifications;
pub mod paths;
pub mod pipeline;
pub mod providers;
pub mod shortcuts;
pub mod state;
pub mod storage;
pub mod tray;

use std::sync::atomic::Ordering;
use std::sync::Arc;

use tauri::{Emitter, Manager, WindowEvent};

use crate::commands::{adopt_main_window_size, apply_overlay_settings, handle_overlay_moved};
use crate::domain::settings::CloseBehavior;
use crate::frontend_events::{
    AudioLevelPayload, PipelineErrorPayload, EVENT_AUDIO_LEVEL, EVENT_PIPELINE_ERROR,
    EVENT_PIPELINE_STATE, EVENT_SUBTITLE, EVENT_SUBTITLE_INTERIM,
};
use crate::pipeline::{EventSink, PipelineEvent};
use crate::state::AppState;
use crate::storage::secrets::SystemSecretStore;

/// 日志插件：输出到 stdout 与 `data_dir/logs/shio.log`（旋转，保留一个旧文件）。
fn build_log_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_log::Builder::new()
        .targets([
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Folder {
                path: paths::log_dir(),
                file_name: Some("shio".into()),
            }),
        ])
        .level(log::LevelFilter::Info)
        .max_file_size(2 * 1024 * 1024)
        .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
        .build()
}

/// 主窗口关闭行为：退出则停止会话后退出；托盘则隐藏并按需提示一次后台驻留。
fn handle_main_close_requested(window: &tauri::Window, api: &tauri::CloseRequestApi) {
    let state = window.state::<AppState>();
    if state.quitting.load(Ordering::SeqCst) {
        return;
    }
    let close_behavior = state.settings.read().unwrap().general.close_behavior;
    match close_behavior {
        CloseBehavior::Quit => {
            api.prevent_close();
            tray::quit_app(window.app_handle());
        }
        CloseBehavior::Tray => {
            api.prevent_close();
            let _ = window.hide();
            let should_hint = !state.settings.read().unwrap().general.tray_hint_shown;
            if should_hint {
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
    }
}

/// 自启动注册时附加的参数：带该参数启动时不显示主窗口，仅驻留托盘。
const MINIMIZED_LAUNCH_ARG: &str = "--minimized";

/// 进程参数是否包含 `--minimized`。
fn launched_minimized(args: impl IntoIterator<Item = String>) -> bool {
    args.into_iter().any(|arg| arg == MINIMIZED_LAUNCH_ARG)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(build_log_plugin())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .args([MINIMIZED_LAUNCH_ARG])
                .build(),
        )
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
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
                        let emit_result = sink_handle.emit(EVENT_PIPELINE_STATE, &state);
                        tray::refresh(&sink_handle);
                        emit_result
                    }
                    PipelineEvent::Level(rms) => {
                        sink_handle.emit(EVENT_AUDIO_LEVEL, AudioLevelPayload { rms })
                    }
                    PipelineEvent::Error { phase, message } => sink_handle.emit(
                        EVENT_PIPELINE_ERROR,
                        PipelineErrorPayload { phase, message },
                    ),
                };
                if let Err(err) = result {
                    log::warn!("发送前端事件失败：{err}");
                }
            });
            let state = AppState::initialize_with_secrets(
                paths::data_dir(),
                sink,
                Arc::new(SystemSecretStore::new()),
            )?;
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
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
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
            WindowEvent::Moved(position) if window.label() == "overlay" => {
                let state = window.state::<AppState>();
                let scale_factor = window.scale_factor().unwrap_or(1.0);
                handle_overlay_moved(window.app_handle(), &state, *position, scale_factor);
            }
            WindowEvent::Resized(size) if window.label() == "main" => {
                let scale_factor = window.scale_factor().unwrap_or(1.0);
                commands::handle_main_resized(window, *size, scale_factor);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::patch_settings,
            commands::reset_settings,
            commands::reset_settings_section,
            commands::secret_status,
            commands::clear_api_key,
            commands::shortcut_status,
            commands::export_diagnostics,
            commands::check_update,
            commands::install_update,
            commands::list_audio_devices,
            commands::start_session,
            commands::stop_session,
            commands::pause_session,
            commands::resume_session,
            commands::pipeline_state,
            commands::list_sessions,
            commands::session_segments,
            commands::retranslate_segment,
            commands::delete_session,
            commands::clear_history,
            commands::search_history,
            commands::rename_session,
            commands::export_session,
            commands::set_session_favorite,
            commands::delete_segment,
            commands::show_overlay,
            commands::hide_overlay,
            commands::toggle_overlay,
            commands::toggle_overlay_show_original,
            commands::set_overlay_preset,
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
            commands::open_logs_dir,
            commands::data_stats,
            commands::app_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Shio");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimized_launch_detects_autostart_flag() {
        assert!(launched_minimized([
            "shio.exe".to_string(),
            MINIMIZED_LAUNCH_ARG.to_string()
        ]));
        assert!(!launched_minimized(["shio.exe".to_string()]));
        assert!(!launched_minimized(Vec::<String>::new()));
        assert!(!launched_minimized([
            "shio.exe".to_string(),
            "--minimized-extra".to_string()
        ]));
    }
}
