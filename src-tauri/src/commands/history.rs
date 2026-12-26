//! 历史记录命令：会话列表、字幕段、删除、清空与 Markdown 导出。

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::domain::error::{AppError, AppResult};
use crate::domain::subtitle::{SessionSummary, SubtitleSegment};
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;

#[tauri::command]
pub fn list_sessions(state: State<'_, AppState>) -> AppResult<Vec<SessionSummary>> {
    state.history.list_sessions()
}

#[tauri::command]
pub fn session_segments(
    state: State<'_, AppState>,
    session_id: i64,
) -> AppResult<Vec<SubtitleSegment>> {
    state.history.session_segments(session_id)
}

#[tauri::command]
pub fn delete_session(state: State<'_, AppState>, session_id: i64) -> AppResult<()> {
    state.history.delete_session(session_id)
}

#[tauri::command]
pub fn clear_history(state: State<'_, AppState>) -> AppResult<()> {
    state.history.clear_all()
}

#[tauri::command]
pub fn session_markdown(state: State<'_, AppState>, session_id: i64) -> AppResult<String> {
    state.history.session_markdown(session_id)
}

#[tauri::command]
pub async fn export_session_markdown(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: i64,
) -> AppResult<Option<String>> {
    let markdown = state.history.session_markdown(session_id)?;
    let file_name = format!("shio-session-{session_id}.md");
    tauri::async_runtime::spawn_blocking(move || {
        save_markdown_with_dialog(&app, &file_name, &markdown)
    })
    .await
    .map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}

/// 在阻塞线程池中打开系统保存对话框并写入 Markdown。
fn save_markdown_with_dialog(
    app: &AppHandle,
    file_name: &str,
    markdown: &str,
) -> AppResult<Option<String>> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Markdown", &["md"])
        .set_file_name(file_name)
        .blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    std::fs::write(&path, markdown)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
