//! 历史记录命令：会话列表、字幕段、搜索、重命名、删除、清空与多格式导出。

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::domain::error::{AppError, AppResult};
use crate::domain::subtitle::{SessionSearchResult, SessionSummary, SubtitleSegment};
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
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<Vec<SubtitleSegment>> {
    match limit {
        Some(limit) => state
            .history
            .session_segments_page(session_id, limit, offset.unwrap_or(0)),
        None => state.history.session_segments(session_id),
    }
}

/// 用当前保存的翻译设置（含术语表与同会话前文）重译单条字幕段。
#[tauri::command]
pub async fn retranslate_segment(
    state: State<'_, AppState>,
    segment_id: i64,
) -> AppResult<SubtitleSegment> {
    let translation = state.settings.read().unwrap().translation.clone();
    state
        .pipeline
        .retranslate_segment(segment_id, &translation)
        .await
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
pub fn search_history(
    state: State<'_, AppState>,
    query: String,
) -> AppResult<Vec<SessionSearchResult>> {
    state.history.search_sessions(&query)
}

#[tauri::command]
pub fn rename_session(
    state: State<'_, AppState>,
    session_id: i64,
    title: Option<String>,
) -> AppResult<()> {
    state.history.rename_session(session_id, title.as_deref())
}

#[tauri::command]
pub fn set_session_favorite(
    state: State<'_, AppState>,
    session_id: i64,
    favorite: bool,
) -> AppResult<()> {
    state.history.set_session_favorite(session_id, favorite)
}

#[tauri::command]
pub fn delete_segment(state: State<'_, AppState>, segment_id: i64) -> AppResult<()> {
    state.history.delete_segment(segment_id)
}

/// 导出格式及其保存对话框过滤器。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ExportFormat {
    Markdown,
    Srt,
    Vtt,
}

impl ExportFormat {
    fn parse(format: &str) -> AppResult<Self> {
        match format {
            "md" => Ok(Self::Markdown),
            "srt" => Ok(Self::Srt),
            "vtt" => Ok(Self::Vtt),
            other => Err(AppError::Validation(format!("不支持的导出格式：{other}"))),
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Markdown => "md",
            Self::Srt => "srt",
            Self::Vtt => "vtt",
        }
    }

    fn filter(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Markdown => ("Markdown", &["md"]),
            Self::Srt => ("SubRip", &["srt"]),
            Self::Vtt => ("WebVTT", &["vtt"]),
        }
    }
}

#[tauri::command]
pub async fn export_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: i64,
    format: String,
) -> AppResult<Option<String>> {
    let format = ExportFormat::parse(&format)?;
    let content = match format {
        ExportFormat::Markdown => state.history.session_markdown(session_id)?,
        ExportFormat::Srt => state.history.session_srt(session_id)?,
        ExportFormat::Vtt => state.history.session_vtt(session_id)?,
    };
    let file_name = format!("shio-session-{session_id}.{}", format.extension());
    tauri::async_runtime::spawn_blocking(move || {
        save_text_with_dialog(&app, &file_name, &content, format.filter())
    })
    .await
    .map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}

/// 在阻塞线程池中打开系统保存对话框并写入导出文本（会话导出与诊断信息共用）。
pub(crate) fn save_text_with_dialog(
    app: &AppHandle,
    file_name: &str,
    content: &str,
    filter: (&str, &[&str]),
) -> AppResult<Option<String>> {
    let picked = app
        .dialog()
        .file()
        .add_filter(filter.0, filter.1)
        .set_file_name(file_name)
        .blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    std::fs::write(&path, content)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_format_parses_supported_names() {
        assert_eq!(ExportFormat::parse("md").unwrap(), ExportFormat::Markdown);
        assert_eq!(ExportFormat::parse("srt").unwrap(), ExportFormat::Srt);
        assert_eq!(ExportFormat::parse("vtt").unwrap(), ExportFormat::Vtt);
        assert_eq!(ExportFormat::Markdown.extension(), "md");
        assert_eq!(ExportFormat::Srt.filter(), ("SubRip", &["srt"][..]));
        assert_eq!(ExportFormat::Vtt.filter(), ("WebVTT", &["vtt"][..]));
        let err = ExportFormat::parse("txt").unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }
}
