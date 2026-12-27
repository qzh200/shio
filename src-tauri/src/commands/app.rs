use crate::domain::stats::RuntimeStatsSnapshot;
use crate::state::AppState;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub fn runtime_stats(state: State<'_, AppState>) -> RuntimeStatsSnapshot { let (hits, misses, entries) = state.translation_cache.stats(); state.runtime_stats.snapshot(hits, misses, entries) }
#[tauri::command]
pub fn notify_user(app: AppHandle, title: String, body: String) {
    crate::notifications::notify(&app, &title, &body);
}
#[tauri::command]
pub fn toggle_mic_mute(state: State<'_, AppState>) -> bool {
    let muted = state.runtime_stats.toggle_mic_muted();
    log::info!("麦克风静音状态：{}", if muted { "已静音" } else { "未静音" });
    muted
}
/// 选择同步目录等场景使用的文件夹选择器；取消或路径无效时返回 `None`。
#[tauri::command]
pub async fn pick_directory(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder().and_then(|path| path.into_path().ok()).map(|path| path.to_string_lossy().into_owned())).await.ok().flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::AppState;
    use tauri::Manager;
    #[test]
    fn mock_app_state_commands_work() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::initialize(dir.path().to_path_buf(), std::sync::Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app();
        app.manage(state);
        let st = app.state::<AppState>();
        let snapshot = runtime_stats(st.clone());
        assert_eq!(snapshot.dropped_segments, 0);
        assert!(toggle_mic_mute(st.clone()));
        assert!(runtime_stats(st.clone()).mic_muted);
        assert!(!toggle_mic_mute(st.clone()));
        assert!(!runtime_stats(st).mic_muted);
        let _ = app.handle();
    }
}
