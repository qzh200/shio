use crate::domain::stats::RuntimeStatsSnapshot;
use crate::state::AppState;
use tauri::{AppHandle, State};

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
