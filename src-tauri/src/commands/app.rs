use crate::domain::stats::RuntimeStatsSnapshot;
use crate::state::AppState;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub fn runtime_stats(state: State<'_, AppState>) -> RuntimeStatsSnapshot {
    let (hits, misses, entries) = state.translation_cache.stats();
    state.runtime_stats.snapshot(hits, misses, entries)
}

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
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app.dialog().file().blocking_pick_folder();
        picked.and_then(|path| path.into_path().ok()).map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}
