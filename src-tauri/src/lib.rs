use aws_lc_sqlcipher as _;
pub mod audio; pub mod commands; pub mod domain; pub mod frontend_events; pub mod media_import; pub mod notifications; pub mod paths; pub mod pipeline; pub mod providers;
pub mod shortcuts; pub mod state; pub mod storage; pub mod tray; #[cfg(test)] mod type_export;
use crate::commands::{adopt_main_window_size, apply_overlay_settings, handle_overlay_moved_labeled, handle_overlay_resized_labeled};
use crate::domain::settings::CloseBehavior;
use crate::frontend_events::{AudioLevelPayload, PipelineDroppedPayload, PipelineErrorPayload, RetranslateProgressPayload, EVENT_AUDIO_LEVEL, EVENT_PIPELINE_DROPPED, EVENT_PIPELINE_ERROR, EVENT_PIPELINE_STATE, EVENT_RETRANSLATE_PROGRESS, EVENT_SUBTITLE, EVENT_SUBTITLE_INTERIM};
use crate::pipeline::{EventSink, PipelineEvent};
use crate::state::AppState;
use crate::storage::secrets::SystemSecretStore;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Runtime, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
use tauri_plugin_window_state::{Builder as Ws, StateFlags};
const MINIMIZED_LAUNCH_ARG: &str = "--minimized";
macro_rules! app_commands { ($($cmd:ident)*) => { tauri::generate_handler![$(commands::$cmd),*] }; }
fn build_log_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    let folder = Target::new(TargetKind::Folder { path: paths::log_dir(), file_name: Some("shio".into()) });
    tauri_plugin_log::Builder::new().targets([Target::new(TargetKind::Stdout), folder]).level(log::LevelFilter::Info).max_file_size(2 * 1024 * 1024).rotation_strategy(RotationStrategy::KeepOne).build()
}
fn handle_main_close_core<R: Runtime>(app: &AppHandle<R>, state: &AppState, close_behavior: CloseBehavior, hide: impl FnOnce()) {
    if state.quitting.load(Ordering::SeqCst) { return; }
    match close_behavior {
        CloseBehavior::Quit => tray::quit_app(app),
        CloseBehavior::Tray => {
            hide();
            if !state.settings.read().unwrap().general.tray_hint_shown {
                notifications::notify(app, "Shio 仍在后台运行", "关闭主窗口后仍可通过托盘或全局快捷键继续翻译。");
                let mut settings = state.settings.read().unwrap().clone(); settings.general.tray_hint_shown = true;
                if let Err(err) = commands::persist_settings_emit(app, state, settings) { log::warn!("保存托盘提示状态失败：{err}"); } else { tray::refresh(app); }
            }
        }
    }
}
fn handle_main_close_requested<R: Runtime>(window: &tauri::Window<R>, api: &tauri::CloseRequestApi) {
    let state = window.state::<AppState>();
    if state.quitting.load(Ordering::SeqCst) { return; }
    let close_behavior = state.settings.read().unwrap().general.close_behavior;
    api.prevent_close();
    handle_main_close_core(window.app_handle(), &state, close_behavior, || { let _ = window.hide(); });
}
fn launched_minimized(args: impl IntoIterator<Item = String>) -> bool { args.into_iter().any(|a| a == MINIMIZED_LAUNCH_ARG) }
pub(crate) fn build_event_sink<R: Runtime>(sink_handle: AppHandle<R>) -> EventSink {
    Arc::new(move |event| {
        let result = match event {
            PipelineEvent::Subtitle(segment) => sink_handle.emit(EVENT_SUBTITLE, &segment),
            PipelineEvent::Interim(interim) => sink_handle.emit(EVENT_SUBTITLE_INTERIM, &interim),
            PipelineEvent::State(state) => {
                let result = sink_handle.emit(EVENT_PIPELINE_STATE, &state);
                let app = sink_handle.clone();
                if let Err(error) = sink_handle.run_on_main_thread(move || tray::refresh(&app)) {
                    log::warn!("无法调度托盘更新：{error}");
                }
                result
            }
            PipelineEvent::Level(rms) => { let payload = AudioLevelPayload { rms }; sink_handle.emit(EVENT_AUDIO_LEVEL, payload) }
            PipelineEvent::Error { phase, message } => sink_handle.emit(EVENT_PIPELINE_ERROR, PipelineErrorPayload { phase, message }),
            PipelineEvent::Dropped { session_id, dropped } => sink_handle.emit(EVENT_PIPELINE_DROPPED, PipelineDroppedPayload { session_id, dropped }),
            PipelineEvent::RetranslateProgress { session_id, done, total } => sink_handle.emit(EVENT_RETRANSLATE_PROGRESS, RetranslateProgressPayload { session_id, done, total }),
        };
        if let Err(err) = result { log::warn!("发送前端事件失败：{err}"); }
    })
}
pub(crate) fn handle_window_event<R: Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            if window.label() == "main" { handle_main_close_requested(window, api); }
            else if !window.state::<AppState>().quitting.load(Ordering::SeqCst) { api.prevent_close(); let _ = window.hide(); tray::refresh(window.app_handle()); }
        }
        WindowEvent::Moved(pos) if window.label() == "overlay" => {
            if let Some(state) = window.try_state::<AppState>() { handle_overlay_moved_labeled(window.app_handle(), &state, window.label(), *pos, window.scale_factor().unwrap_or(1.0)); }
        }
        WindowEvent::Resized(size) if window.label() == "overlay" => handle_overlay_resized_labeled(window, window.label(), *size, window.scale_factor().unwrap_or(1.0)),
        WindowEvent::Resized(size) if window.label() == "main" => commands::handle_main_resized(window, *size, window.scale_factor().unwrap_or(1.0)),
        _ => {}
    }
}
fn show_main<R: Runtime>(app: &AppHandle<R>) { if let Some(w) = app.get_webview_window("main") { let _ = w.show(); let _ = w.set_focus(); } }
fn append_panic_log(dir: &std::path::Path, line: &str) {
    let _ = std::fs::create_dir_all(dir);
    use std::io::Write;
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("shio-panic.log")) { let _ = file.write_all(line.as_bytes()); }
}
fn install_panic_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let line = format!("[{}] {info}\n", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
        append_panic_log(&paths::log_dir(), &line);
        default_hook(info);
    }));
}
pub fn run() {
    install_panic_hook();
    tauri::Builder::default()
        .plugin(build_log_plugin()).plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::Builder::new().args([MINIMIZED_LAUNCH_ARG]).build())
        .plugin(Ws::default().with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED).with_denylist(&["overlay"]).build())
        .plugin(tauri_plugin_updater::Builder::new().build()).plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();
            let sink: EventSink = build_event_sink(handle.clone());
            let state = AppState::initialize_with_secrets(paths::data_dir(), sink, Arc::new(SystemSecretStore::new()))?;
            let settings = state.settings.read().unwrap().clone();
            let launch_at_login = settings.general.launch_at_login;
            app.manage(state);
            let managed = handle.state::<AppState>();
            match managed.history.purge_ephemeral_sessions() { Ok(count) if count > 0 => log::info!("已清理 {count} 个临时导入会话"), Ok(_) => {}, Err(err) => log::warn!("清理临时导入会话失败：{err}") }
            tray::setup_tray(&handle)?;
            apply_overlay_settings(&handle, &settings.overlay); adopt_main_window_size(&handle, &managed);
            commands::sync_autostart(&handle, launch_at_login); shortcuts::apply_shortcuts(&handle, &managed);
            commands::spawn_auto_start_watcher(&handle);
            if !launched_minimized(std::env::args()) { show_main(&handle); }
            log::info!("Shio 启动完成，数据目录：{}", paths::data_dir().display());
            Ok(())
        })
        .on_window_event(handle_window_event)
        .invoke_handler(app_commands![
            get_settings patch_settings reset_settings reset_settings_section secret_status clear_api_key shortcut_status export_diagnostics check_update install_update list_audio_devices list_audio_processes
            start_session stop_session pause_session resume_session pipeline_state list_sessions_page session_segments retranslate_segment retranslate_session delete_session clear_history search_history rename_session export_session
            export_sessions set_session_favorite delete_segment usage_stats backup_data restore_backup session_audio_path last_open_session end_open_session set_history_encryption hide_overlay
            toggle_overlay toggle_overlay_show_original toggle_overlay_show_translation get_overlay_visible show_main_window open_overlay_settings set_overlay_click_through reset_overlay_position test_asr test_translation list_speech_models download_speech_model delete_speech_model
            engine_readiness open_data_dir open_logs_dir data_stats app_info clear_translation_cache notify_user
            retranslate_segments cancel_retranslate update_segment snap_overlay set_overlay_pin get_overlay_pin export_session_audio import_media_file cancel_media_import delete_sessions delete_segments
            list_translation_memory delete_translation_memory clear_translation_memory test_audio_capture export_live_subtitles retry_live_segments
        ])
        .run(tauri::generate_context!())
        .expect("error while running Shio");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::subtitle::{NewSegment, PipelineState};
    use tauri::test::MockRuntime;
    use tauri::{PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
    fn mock_app_with_state() -> (tempfile::TempDir, tauri::App<MockRuntime>) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::initialize(dir.path().to_path_buf(), Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app(); app.manage(state); (dir, app)
    }
    #[test]
    fn helpers_minimized_panic_log_show_main_and_close_core() {
        assert!(launched_minimized(["--minimized".to_string()]));
        assert!(launched_minimized(["a".to_string(), "--minimized".to_string()]));
        assert!(!launched_minimized(["a".to_string()]));
        assert!(!launched_minimized(Vec::<String>::new()));
        let dir = tempfile::tempdir().unwrap();
        let log_dir = dir.path().join("logs");
        append_panic_log(&log_dir, "line one\n");
        append_panic_log(&log_dir, "line two\n");
        assert_eq!(std::fs::read_to_string(log_dir.join("shio-panic.log")).unwrap(), "line one\nline two\n");
        let (_dir, app) = mock_app_with_state();
        let st = app.state::<AppState>();
        // show_main 无窗口 / 有窗口
        show_main(app.handle());
        let _main = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into())).build().unwrap();
        show_main(app.handle());
        // close core：已退出直接返回；托盘提示已显示则仅隐藏
        let called = std::cell::Cell::new(false);
        st.quitting.store(true, Ordering::SeqCst);
        handle_main_close_core(app.handle(), &st, CloseBehavior::Tray, || called.set(true));
        assert!(!called.get());
        st.quitting.store(false, Ordering::SeqCst);
        st.update_settings(|s| { let mut n = s.clone(); n.general.tray_hint_shown = true; Ok(n) }).unwrap();
        handle_main_close_core(app.handle(), &st, CloseBehavior::Tray, || called.set(true));
        assert!(called.get());
        // Quit 分支标记退出
        handle_main_close_core(app.handle(), &st, CloseBehavior::Quit, || {});
        assert!(st.quitting.load(Ordering::SeqCst));
    }
    #[test]
    fn event_sink_broadcasts_and_window_events_dispatch() {
        let (_dir, app) = mock_app_with_state();
        let st = app.state::<AppState>();
        let sink = build_event_sink(app.handle().clone());
        let session = st.history.create_session("en", "zh-CN").unwrap();
        let segment = st.history.segment(st.history.add_segment(session, NewSegment { ts_ms: 1_000, original: "hello", translated: Some("你好"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap()).unwrap();
        sink(PipelineEvent::Subtitle(segment.clone()));
        sink(PipelineEvent::Interim(crate::domain::subtitle::InterimSubtitle { session_id: 1, interim_id: 1, ts_ms: 1_000, original: "hel".into(), translated: None, detected_lang: Some("en".into()), target_lang: None, duration_ms: 300 }));
        sink(PipelineEvent::State(PipelineState { running: true, session_id: Some(1), phase: crate::domain::subtitle::PipelinePhase::Listening, ..PipelineState::idle() }));
        sink(PipelineEvent::Level(0.42));
        sink(PipelineEvent::Error { phase: "翻译".into(), message: "boom".into() });
        sink(PipelineEvent::Dropped { session_id: 1, dropped: 2 });
        sink(PipelineEvent::RetranslateProgress { session_id: 1, done: 1, total: 2 });
        // 窗口事件分发
        let main = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into())).build().unwrap();
        let overlay = WebviewWindowBuilder::new(&app, "overlay", WebviewUrl::App("index.html".into())).build().unwrap();
        let other = WebviewWindowBuilder::new(&app, "other", WebviewUrl::App("index.html".into())).build().unwrap();
        let main_window = main.as_ref().window();
        let overlay_window = overlay.as_ref().window();
        let other_window = other.as_ref().window();
        handle_window_event(&other_window, &WindowEvent::Resized(PhysicalSize::new(100, 100)));
        handle_window_event(&main_window, &WindowEvent::Moved(PhysicalPosition::new(1, 1)));
        handle_window_event(&main_window, &WindowEvent::Resized(PhysicalSize::new(1000, 700)));
        assert_eq!({ let s = st.settings.read().unwrap(); (s.general.main_window_width, s.general.main_window_height) }, (1000, 700));
        handle_window_event(&overlay_window, &WindowEvent::Moved(PhysicalPosition::new(200, 150)));
        assert_eq!({ let s = st.settings.read().unwrap(); (s.overlay.x, s.overlay.y) }, (200, 150));
        handle_window_event(&overlay_window, &WindowEvent::Resized(PhysicalSize::new(900, 400)));
        assert_eq!({ let s = st.settings.read().unwrap(); (s.overlay.width, s.overlay.height) }, (900, 400));
        // 无状态窗口的事件安全忽略
        let empty = tauri::test::mock_app();
        let empty_win = WebviewWindowBuilder::new(&empty, "overlay", WebviewUrl::App("index.html".into())).build().unwrap();
        let empty_window = empty_win.as_ref().window();
        handle_window_event(&empty_window, &WindowEvent::Moved(PhysicalPosition::new(1, 1)));
        handle_window_event(&empty_window, &WindowEvent::Resized(PhysicalSize::new(100, 100)));
        let empty_main = WebviewWindowBuilder::new(&empty, "main", WebviewUrl::App("index.html".into())).build().unwrap();
        let empty_main_window = empty_main.as_ref().window();
        handle_window_event(&empty_main_window, &WindowEvent::Resized(PhysicalSize::new(100, 100)));
    }
}
