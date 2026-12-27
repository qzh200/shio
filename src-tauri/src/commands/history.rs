//! 历史记录命令：会话分页/搜索/重命名/删除/清空、多格式导出、统计诊断、清理、备份恢复、加密切换、
//! 段编辑、标签/书签/声纹/用量、合并拆分、字幕导入、摘要与重译控制。
use crate::commands::settings::emit_changed;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use crate::domain::stats::{
    ExportVariant, GlossaryCandidate, HistoryFilter, SessionDiagnostics, SessionPage, SummaryResult, TranslationMemoryEntry, UsageReport, UsageStats,
    VoiceprintInfo,
};
use crate::domain::subtitle::{Bookmark, SessionSearchResult, SessionSummary, SubtitleSegment};
use crate::paths;
use crate::providers::llm_summary::summarize_transcript;
use crate::state::AppState;
use crate::storage::history_store::{export_database, open_connection, remove_database_files, validate_db_key, ExportFormat, HistoryStore};
use crate::storage::secrets::{self, SecretStore};
use crate::storage::sync::{decrypt_with_passphrase, encrypt_with_passphrase, has_magic, BACKUP_MAGIC};
use chrono::{Local, SecondsFormat};
use std::fs::{self, File};
use std::io::{self, Cursor, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};
const BACKUP_VERSION: u32 = 1;
const MISSING_DB_KEY: &str = "数据库密钥缺失，无法打开加密历史库";
const SUMMARY_TRANSCRIPT_MAX_CHARS: usize = 12_000;
const USAGE_REPORT_DAYS: u32 = 30;
#[tauri::command]
pub fn list_sessions_page(state: State<'_, AppState>, limit: u32, offset: u32, filter: Option<HistoryFilter>) -> AppResult<SessionPage> {
    state.history.list_sessions_page_filtered(limit, offset, &filter.unwrap_or_default())
}
#[tauri::command]
pub fn session_segments(state: State<'_, AppState>, session_id: i64, limit: Option<u32>, offset: Option<u32>) -> AppResult<Vec<SubtitleSegment>> {
    match limit {
        Some(limit) => state.history.session_segments_page(session_id, limit, offset.unwrap_or(0)),
        None => state.history.session_segments(session_id),
    }
}
#[tauri::command]
pub async fn retranslate_segment(state: State<'_, AppState>, segment_id: i64) -> AppResult<SubtitleSegment> {
    let settings = state.settings.read().unwrap().clone();
    state.pipeline.retranslate_segment(segment_id, &settings).await
}
#[tauri::command]
pub async fn retranslate_session(app: AppHandle, state: State<'_, AppState>, session_id: i64, only_failed: bool) -> AppResult<u32> {
    let _ = &app;
    let settings = state.settings.read().unwrap().clone();
    state.pipeline.retranslate_segments(session_id, None, only_failed, false, &settings).await
}
#[tauri::command]
pub async fn retranslate_segments(state: State<'_, AppState>, session_id: i64, segment_ids: Vec<i64>, force: bool) -> AppResult<u32> {
    if segment_ids.is_empty() {
        return Ok(0);
    }
    let settings = state.settings.read().unwrap().clone();
    state.pipeline.retranslate_segments(session_id, Some(segment_ids), false, force, &settings).await
}
#[tauri::command]
pub fn cancel_retranslate(state: State<'_, AppState>, session_id: i64) -> AppResult<bool> {
    Ok(state.pipeline.cancel_retranslate(session_id))
}
#[tauri::command]
pub fn update_segment(
    state: State<'_, AppState>,
    segment_id: i64,
    original: Option<String>,
    translated: Option<String>,
    translated_secondary: Option<String>,
    translated_extra: Option<Vec<String>>,
) -> AppResult<SubtitleSegment> {
    let normalize = |value: Option<String>| value.map(|text| {
        let trimmed = text.trim();
        if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
    });
    let translated_arg = normalize(translated);
    let secondary_arg = normalize(translated_secondary);
    let updated = state
        .history
        .update_segment(segment_id, original.as_deref(), translated_arg.as_ref().map(|value| value.as_deref()), secondary_arg.as_ref().map(|value| value.as_deref()), translated_extra.as_deref())?;
    let memory_enabled = state.settings.read().unwrap().translation.memory_enabled;
    if memory_enabled && translated_arg.is_some() {
        if let (Some(translated), Some(target_lang)) = (updated.translated.as_deref(), updated.target_lang.as_deref()) {
            if let Err(err) = state.history.remember_translation(&updated.original, target_lang, translated) {
                log::warn!("保存译文偏好失败：{err}");
            }
        }
    }
    Ok(updated)
}
#[tauri::command]
pub fn delete_sessions(state: State<'_, AppState>, ids: Vec<i64>) -> AppResult<u32> {
    state.history.delete_sessions(&ids)
}
#[tauri::command]
pub fn delete_segments(state: State<'_, AppState>, ids: Vec<i64>) -> AppResult<u32> {
    state.history.delete_segments(&ids)
}
#[tauri::command]
pub fn set_sessions_tags(state: State<'_, AppState>, ids: Vec<i64>, tags: Vec<String>) -> AppResult<u32> {
    state.history.set_sessions_tags(&ids, &tags)
}
#[tauri::command]
pub fn replace_in_session(state: State<'_, AppState>, session_id: i64, query: String, replacement: String, fields: String) -> AppResult<u32> {
    state.history.replace_in_session(session_id, &query, &replacement, &fields)
}
#[tauri::command]
pub fn update_segment_speaker(state: State<'_, AppState>, segment_id: i64, speaker: Option<String>) -> AppResult<SubtitleSegment> {
    state.history.update_segment_speaker(segment_id, speaker.as_deref())
}
#[tauri::command]
pub fn list_translation_memory(state: State<'_, AppState>) -> AppResult<Vec<TranslationMemoryEntry>> {
    state.history.list_translation_memory()
}
#[tauri::command]
pub fn delete_translation_memory(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.history.delete_translation_memory(id)
}
#[tauri::command]
pub fn clear_translation_memory(state: State<'_, AppState>) -> AppResult<u32> {
    state.history.clear_translation_memory()
}
#[tauri::command]
pub async fn export_sessions(
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    format: String,
    variant: Option<ExportVariant>,
) -> AppResult<Option<String>> {
    let format = ExportFormat::parse(&format)?;
    let variant = variant.unwrap_or_default();
    let history = state.history.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || export_sessions_blocking(&handle, history.as_ref(), &ids, format, variant))
        .await
        .map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}
fn export_sessions_blocking(app: &AppHandle, history: &dyn HistoryStore, ids: &[i64], format: ExportFormat, variant: ExportVariant) -> AppResult<Option<String>> {
    let picked = app.dialog().file().add_filter("ZIP", &["zip"]).set_file_name(format!("shio-sessions-{}.zip", timestamp_slug())).blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    let mut entries = Vec::new();
    for id in ids {
        let content = history.session_export(*id, format, variant, None, None)?;
        entries.push((format!("session-{id}.{}", format.extension()), content));
    }
    if entries.is_empty() {
        return Err(AppError::Validation("没有可导出的会话".into()));
    }
    write_zip(&path, |zip| {
        for (name, content) in &entries {
            write_zip_text(zip, name, content)?;
        }
        Ok(())
    })?;
    Ok(Some(path.to_string_lossy().into_owned()))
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
pub fn search_history(state: State<'_, AppState>, query: String, filter: Option<HistoryFilter>) -> AppResult<Vec<SessionSearchResult>> {
    state.history.search_sessions_filtered(&query, &filter.unwrap_or_default())
}
#[tauri::command]
pub fn rename_session(state: State<'_, AppState>, session_id: i64, title: Option<String>) -> AppResult<()> {
    state.history.rename_session(session_id, title.as_deref())
}
#[tauri::command]
pub fn set_session_favorite(state: State<'_, AppState>, session_id: i64, favorite: bool) -> AppResult<()> {
    state.history.set_session_favorite(session_id, favorite)
}
#[tauri::command]
pub fn delete_segment(state: State<'_, AppState>, segment_id: i64) -> AppResult<()> {
    state.history.delete_segment(segment_id)
}
#[tauri::command]
pub fn list_tags(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    state.history.list_tags()
}
#[tauri::command]
pub fn set_session_tags(state: State<'_, AppState>, session_id: i64, tags: Vec<String>) -> AppResult<Vec<String>> {
    state.history.set_session_tags(session_id, &tags)
}
#[tauri::command]
pub fn list_bookmarks(state: State<'_, AppState>, session_id: i64) -> AppResult<Vec<Bookmark>> {
    state.history.list_bookmarks(session_id)
}
#[tauri::command]
pub fn add_bookmark(state: State<'_, AppState>, session_id: i64, ts_ms: i64, label: String) -> AppResult<Bookmark> {
    state.history.add_bookmark(session_id, ts_ms, &label)
}
#[tauri::command]
pub fn delete_bookmark(state: State<'_, AppState>, bookmark_id: i64) -> AppResult<()> {
    state.history.delete_bookmark(bookmark_id)
}
#[tauri::command]
pub fn rename_speaker(state: State<'_, AppState>, session_id: i64, from: String, to: String) -> AppResult<u32> {
    state.history.rename_speaker(session_id, &from, &to)
}
#[tauri::command]
pub fn list_voiceprints(state: State<'_, AppState>) -> AppResult<Vec<VoiceprintInfo>> {
    state.history.list_voiceprints()
}
#[tauri::command]
pub fn register_voiceprint(state: State<'_, AppState>, name: String, segment_id: i64) -> AppResult<VoiceprintInfo> {
    state.history.register_voiceprint(&name, segment_id)
}
#[tauri::command]
pub fn delete_voiceprint(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.history.delete_voiceprint(id)
}
#[tauri::command]
pub fn glossary_candidates(state: State<'_, AppState>, session_id: Option<i64>, limit: Option<u32>) -> AppResult<Vec<GlossaryCandidate>> {
    state.history.glossary_candidates(session_id, limit)
}
#[tauri::command]
pub fn merge_sessions(state: State<'_, AppState>, session_ids: Vec<i64>, title: Option<String>) -> AppResult<i64> {
    state.history.merge_sessions(&session_ids, title.as_deref())
}
#[tauri::command]
pub fn split_session(state: State<'_, AppState>, session_id: i64, at_segment_id: i64) -> AppResult<i64> {
    state.history.split_session(session_id, at_segment_id)
}
#[tauri::command]
pub fn import_subtitles(state: State<'_, AppState>, format: String, content: String) -> AppResult<i64> {
    state.history.import_subtitles(&format, &content)
}
#[tauri::command]
pub async fn summarize_session(state: State<'_, AppState>, session_id: i64) -> AppResult<SummaryResult> {
    let settings = state.settings.read().unwrap().clone();
    let session = state
        .history
        .list_sessions()?
        .into_iter()
        .find(|session| session.id == session_id)
        .ok_or_else(|| AppError::NotFound(format!("会话不存在：{session_id}")))?;
    let segments = state.history.session_segments(session_id)?;
    let transcript = build_transcript(&session, &segments);
    if transcript.trim().is_empty() {
        return Err(AppError::Validation("该会话没有可总结的字幕内容".into()));
    }
    let result = summarize_transcript(&settings, &transcript).await?;
    state.history.set_session_summary(session_id, Some(&result.summary))?;
    Ok(result)
}
fn build_transcript(session: &SessionSummary, segments: &[SubtitleSegment]) -> String {
    let title = session.title.as_deref().map(str::trim).filter(|value| !value.is_empty()).unwrap_or("未命名会话");
    let mut out = format!("标题：{title}\n语言：{} → {}\n\n", session.source_lang, session.target_lang);
    for segment in segments {
        let mut line = String::new();
        if let Some(speaker) = segment.speaker.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
            line.push_str(&format!("[{speaker}] "));
        }
        line.push_str(segment.original.trim());
        for translated in [segment.translated.as_deref(), segment.translated_secondary.as_deref()].into_iter().chain(segment.translated_extra.iter().map(|item| Some(item.as_str()))) {
            if let Some(text) = translated.map(str::trim).filter(|value| !value.is_empty()) {
                line.push('\n');
                line.push_str(text);
            }
        }
        let used = out.chars().count();
        if used >= SUMMARY_TRANSCRIPT_MAX_CHARS {
            break;
        }
        let remaining = SUMMARY_TRANSCRIPT_MAX_CHARS - used;
        if line.chars().count() + 1 > remaining {
            out.extend(line.chars().take(remaining.saturating_sub(1)));
            out.push('\n');
            break;
        }
        out.push_str(&line);
        out.push('\n');
    }
    out.trim_end().to_string()
}
#[tauri::command]
pub fn usage_report(state: State<'_, AppState>, days: u32) -> AppResult<UsageReport> {
    let (price_in, price_out) = {
        let settings = state.settings.read().unwrap();
        (settings.translation.llm.price_input_per_million, settings.translation.llm.price_output_per_million)
    };
    state.history.usage_report(days, price_in, price_out)
}
#[tauri::command]
pub async fn export_usage_report(app: AppHandle, state: State<'_, AppState>, format: String) -> AppResult<Option<String>> {
    let format = format.trim().to_ascii_lowercase();
    let (price_in, price_out) = {
        let settings = state.settings.read().unwrap();
        (settings.translation.llm.price_input_per_million, settings.translation.llm.price_output_per_million)
    };
    let report = state.history.usage_report(USAGE_REPORT_DAYS, price_in, price_out)?;
    let (content, extension, filter): (String, &'static str, (&'static str, &'static [&'static str])) = match format.as_str() {
        "csv" => (usage_report_csv(&report), "csv", ("CSV", &["csv"])),
        "json" => (format!("{}\n", serde_json::to_string_pretty(&report)?), "json", ("JSON", &["json"])),
        other => return Err(AppError::Validation(format!("不支持的用量导出格式：{other}"))),
    };
    let file_name = format!("shio-usage-{}.{extension}", timestamp_slug());
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, &file_name, &content, filter))
        .await
        .map_err(|err| AppError::Io(format!("用量导出任务异常终止：{err}")))?
}
fn usage_report_csv(report: &UsageReport) -> String {
    let mut out = String::from("provider,requests,failures,chars,tokens_in,tokens_out,avg_latency_ms,estimated_cost\n");
    for item in &report.providers {
        out.push_str(&format!(
            "{},{},{},{},{},{},{},{:.6}\n",
            item.provider.replace(',', " "),
            item.requests,
            item.failures,
            item.chars,
            item.tokens_in,
            item.tokens_out,
            item.avg_latency_ms,
            item.estimated_cost
        ));
    }
    out.push_str(&format!(
        "TOTAL,{},{},{},{},{},,{:.6}\n\n",
        report.total_requests, report.total_failures, report.total_chars, report.total_tokens_in, report.total_tokens_out, report.estimated_cost
    ));
    out.push_str("date,requests,chars,cost\n");
    for day in &report.daily {
        out.push_str(&format!("{},{},{},{:.6}\n", day.date, day.requests, day.chars, day.cost));
    }
    out
}
#[tauri::command]
pub async fn export_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: i64,
    format: String,
    variant: Option<ExportVariant>,
    start_ms: Option<i64>,
    end_ms: Option<i64>,
) -> AppResult<Option<String>> {
    let format = ExportFormat::parse(&format)?;
    let variant = variant.unwrap_or_default();
    let content = state.history.session_export(session_id, format, variant, start_ms, end_ms)?;
    let file_name = format!("shio-session-{session_id}.{}", format.extension());
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, &file_name, &content, format.filter()))
        .await
        .map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}
#[tauri::command]
pub async fn export_library(app: AppHandle, state: State<'_, AppState>, format: String, variant: Option<ExportVariant>) -> AppResult<Option<String>> {
    let format = ExportFormat::parse(&format)?;
    let variant = variant.unwrap_or_default();
    let history = state.history.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || export_library_blocking(&handle, history.as_ref(), format, variant))
        .await
        .map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}
#[tauri::command]
pub fn usage_stats(state: State<'_, AppState>, days: u32) -> AppResult<UsageStats> {
    state.history.usage_stats(days)
}
#[tauri::command]
pub fn session_diagnostics(state: State<'_, AppState>, session_id: i64) -> AppResult<SessionDiagnostics> {
    state.history.session_diagnostics(session_id)
}
#[tauri::command]
pub fn prune_history(state: State<'_, AppState>) -> AppResult<u32> {
    prune_with_settings(&state)
}
pub fn prune_with_settings(state: &AppState) -> AppResult<u32> {
    let (retention_days, retention_max_sessions) = {
        let settings = state.settings.read().unwrap();
        (settings.history.retention_days, settings.history.retention_max_sessions)
    };
    state.history.prune(retention_days, retention_max_sessions)
}
#[tauri::command]
pub async fn backup_data(app: AppHandle, state: State<'_, AppState>, passphrase: Option<String>) -> AppResult<Option<String>> {
    let settings = state.settings.read().unwrap().clone();
    let store = state.secrets.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || backup_data_blocking(&handle, &settings, store.as_ref(), passphrase.as_deref()))
        .await
        .map_err(|err| AppError::Io(format!("备份任务异常终止：{err}")))?
}
#[tauri::command]
pub async fn restore_backup(app: AppHandle, passphrase: Option<String>) -> AppResult<Option<String>> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || restore_backup_blocking(&handle, passphrase.as_deref()))
        .await
        .map_err(|err| AppError::Io(format!("恢复任务异常终止：{err}")))?
}
#[tauri::command]
pub fn session_audio_path(state: State<'_, AppState>, session_id: i64) -> AppResult<Option<String>> {
    let _ = &state;
    let path = paths::audio_dir().join(format!("session-{session_id}.wav"));
    Ok(path.is_file().then(|| path.to_string_lossy().into_owned()))
}
#[tauri::command]
pub fn last_open_session(state: State<'_, AppState>) -> AppResult<Option<SessionSummary>> {
    state.history.last_open_session()
}
#[tauri::command]
pub fn end_open_session(state: State<'_, AppState>) -> AppResult<()> {
    if let Some(session) = state.history.last_open_session()? {
        state.history.end_session(session.id)?;
    }
    Ok(())
}
#[tauri::command]
pub async fn set_history_encryption(app: AppHandle, state: State<'_, AppState>, enabled: bool) -> AppResult<Settings> {
    let current = state.settings.read().unwrap().clone();
    if current.history.encrypt == enabled {
        return Ok(secrets::redact(&current));
    }
    if enabled && !state.secrets.available() {
        return Err(AppError::coded("keyring.unavailable", "系统凭据库不可用，无法安全保存数据库加密密钥"));
    }
    let source_key = if current.history.encrypt {
        Some(secrets::db_key(state.secrets.as_ref())?.ok_or_else(|| AppError::Storage(MISSING_DB_KEY.into()))?)
    } else {
        None
    };
    let target_key = if enabled {
        Some(load_or_create_db_key(state.secrets.as_ref())?)
    } else {
        None
    };
    let migrating = paths::data_dir().join("shio.db.migrating");
    let task_db = paths::db_path();
    let task_migrating = migrating.clone();
    let task_source_key = source_key.clone();
    let task_target_key = target_key.clone();
    tauri::async_runtime::spawn_blocking(move || migrate_database(&task_db, &task_migrating, task_source_key.as_deref(), task_target_key.as_deref()))
        .await
        .map_err(|err| AppError::Io(format!("迁移任务异常终止：{err}")))??;
    let (_, saved) = match state.update_settings(|settings| {
        let mut next = settings.clone();
        next.history.encrypt = enabled;
        Ok(next)
    }) {
        Ok(result) => result,
        Err(err) => {
            secure_remove_database(&migrating);
            return Err(err);
        }
    };
    if let Err(err) = state.write_settings_file(&saved) {
        log::warn!("回写加密设置失败：{err}");
    }
    let redacted = secrets::redact(&saved);
    emit_changed(&app, &redacted);
    schedule_restart(&app);
    Ok(redacted)
}
pub(crate) fn save_text_with_dialog(app: &AppHandle, file_name: &str, content: &str, filter: (&str, &[&str])) -> AppResult<Option<String>> {
    let picked = app.dialog().file().add_filter(filter.0, filter.1).set_file_name(file_name).blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    std::fs::write(&path, content)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
fn now_rfc3339() -> String {
    Local::now().to_rfc3339_opts(SecondsFormat::Secs, false)
}
fn timestamp_slug() -> String {
    Local::now().format("%Y%m%d-%H%M%S").to_string()
}
fn zip_options() -> SimpleFileOptions {
    SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)
}
fn zip_error(err: zip::result::ZipError) -> AppError {
    AppError::Io(format!("压缩包处理失败：{err}"))
}
fn write_zip_text<W: Write + Seek>(zip: &mut ZipWriter<W>, name: &str, content: &str) -> AppResult<()> {
    zip.start_file(name, zip_options()).map_err(zip_error)?;
    zip.write_all(content.as_bytes())?;
    Ok(())
}
fn write_zip(path: &Path, build: impl FnOnce(&mut ZipWriter<File>) -> AppResult<()>) -> AppResult<()> {
    let result: AppResult<()> = (|| {
        let file = File::create(path)?;
        let mut zip = ZipWriter::new(file);
        build(&mut zip)?;
        zip.finish().map_err(zip_error)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}
fn build_zip_bytes(build: impl FnOnce(&mut ZipWriter<Cursor<Vec<u8>>>) -> AppResult<()>) -> AppResult<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    build(&mut zip)?;
    let cursor = zip.finish().map_err(zip_error)?;
    Ok(cursor.into_inner())
}
fn sanitize_file_component(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        let mapped = if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { ' ' } else { ch };
        if mapped.is_whitespace() {
            if !out.is_empty() && !out.ends_with(' ') {
                out.push(' ');
            }
        } else {
            out.push(mapped);
        }
    }
    out.trim().trim_matches('.').trim().chars().take(60).collect::<String>().trim().to_string()
}
fn library_entry_name(session: &SessionSummary, extension: &str) -> String {
    match session.title.as_deref().map(sanitize_file_component).filter(|title| !title.is_empty()) {
        Some(title) => format!("session-{}-{title}.{extension}", session.id),
        None => format!("session-{}.{extension}", session.id),
    }
}
fn export_library_blocking(app: &AppHandle, history: &dyn HistoryStore, format: ExportFormat, variant: ExportVariant) -> AppResult<Option<String>> {
    let picked = app.dialog().file().add_filter("ZIP", &["zip"]).set_file_name(format!("shio-library-{}.zip", timestamp_slug())).blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    let sessions = history.list_sessions()?;
    let mut entries = Vec::with_capacity(sessions.len());
    for session in &sessions {
        entries.push((library_entry_name(session, format.extension()), history.session_export(session.id, format, variant, None, None)?));
    }
    let manifest_sessions: Vec<serde_json::Value> = sessions
        .iter()
        .zip(entries.iter())
        .map(|(session, (file, _))| {
            serde_json::json!({
                "id": session.id,
                "title": session.title,
                "startedAt": session.started_at,
                "endedAt": session.ended_at,
                "file": file,
            })
        })
        .collect();
    let manifest = serde_json::json!({
        "version": BACKUP_VERSION,
        "createdAt": now_rfc3339(),
        "format": format.extension(),
        "variant": variant,
        "sessions": manifest_sessions,
    });
    write_zip(&path, |zip| {
        write_zip_text(zip, "manifest.json", &serde_json::to_string_pretty(&manifest)?)?;
        for (name, content) in &entries {
            write_zip_text(zip, name, content)?;
        }
        Ok(())
    })?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
fn list_audio_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.is_file() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("wav")))
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
}
fn backup_data_blocking(app: &AppHandle, settings: &Settings, store: &dyn SecretStore, passphrase: Option<&str>) -> AppResult<Option<String>> {
    let passphrase = passphrase.map(str::trim).filter(|value| !value.is_empty());
    let mut dialog = app.dialog().file();
    dialog = if passphrase.is_some() {
        dialog.add_filter("Shio Encrypted Backup", &["enc"]).set_file_name(format!("shio-backup-{}.zip.enc", timestamp_slug()))
    } else {
        dialog.add_filter("ZIP", &["zip"]).set_file_name(format!("shio-backup-{}.zip", timestamp_slug()))
    };
    let picked = dialog.blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    let source_key = if settings.history.encrypt {
        Some(secrets::db_key(store)?.ok_or_else(|| AppError::Storage(MISSING_DB_KEY.into()))?)
    } else {
        None
    };
    let temp_db = paths::data_dir().join(format!("shio-backup-{}.db.tmp", rand::random::<u64>()));
    if let Err(err) = export_database(&paths::db_path(), source_key.as_deref(), &temp_db, None) {
        secure_remove_database(&temp_db);
        return Err(err);
    }
    let mut backup_settings = secrets::redact(settings);
    backup_settings.history.encrypt = false;
    let settings_json = serde_json::to_string_pretty(&backup_settings)?;
    let manifest = serde_json::json!({ "version": BACKUP_VERSION, "createdAt": now_rfc3339(), "encrypted": passphrase.is_some() });
    let audio_files = list_audio_files(&paths::audio_dir());
    let zip_bytes = build_zip_bytes(|zip| {
        write_zip_text(zip, "manifest.json", &serde_json::to_string_pretty(&manifest)?)?;
        write_zip_text(zip, "settings.json", &settings_json)?;
        zip.start_file("shio.db", zip_options()).map_err(zip_error)?;
        let mut db_file = File::open(&temp_db)?;
        io::copy(&mut db_file, zip)?;
        for file in &audio_files {
            let Some(name) = file.file_name().map(|name| name.to_string_lossy().into_owned()) else {
                continue;
            };
            if name.is_empty() {
                continue;
            }
            zip.start_file(format!("audio/{name}"), zip_options()).map_err(zip_error)?;
            let mut source = File::open(file)?;
            io::copy(&mut source, zip)?;
        }
        Ok(())
    });
    secure_remove_database(&temp_db);
    let zip_bytes = zip_bytes?;
    let payload = match passphrase {
        Some(passphrase) => encrypt_with_passphrase(&BACKUP_MAGIC, passphrase, &zip_bytes)?,
        None => zip_bytes,
    };
    if let Err(err) = fs::write(&path, payload) {
        let _ = fs::remove_file(&path);
        return Err(err.into());
    }
    Ok(Some(path.to_string_lossy().into_owned()))
}
fn read_zip_text<R: Read + Seek>(archive: &mut ZipArchive<R>, name: &str) -> AppResult<Option<String>> {
    if archive.index_for_name(name).is_none() {
        return Ok(None);
    }
    let mut entry = archive.by_name(name).map_err(zip_error)?;
    let mut text = String::new();
    entry.read_to_string(&mut text).map_err(|err| AppError::Validation(format!("读取 {name} 失败：{err}")))?;
    Ok(Some(text))
}
fn validate_plain_database(path: &Path) -> AppResult<()> {
    let conn = open_connection(path, None)?;
    let tables: i64 = conn
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('sessions', 'segments')", [], |row| row.get(0))
        .map_err(|err| AppError::Validation(format!("备份数据库无法打开：{err}")))?;
    if tables != 2 {
        return Err(AppError::Validation("备份数据库缺少必要的数据表".into()));
    }
    conn.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get::<_, i64>(0)).map_err(|err| AppError::Validation(format!("备份数据库校验失败：{err}")))?;
    Ok(())
}
fn restore_backup_blocking(app: &AppHandle, passphrase: Option<&str>) -> AppResult<Option<String>> {
    let picked = app.dialog().file().add_filter("Shio Backup", &["zip", "enc"]).blocking_pick_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let zip_path = file_path.into_path().map_err(|err| AppError::Io(format!("打开路径无效：{err}")))?;
    let data = fs::read(&zip_path)?;
    let archive_bytes = if has_magic(&data, &BACKUP_MAGIC) {
        let passphrase = passphrase
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| AppError::coded("backup.bad_passphrase", "该备份已加密，请输入备份口令"))?;
        decrypt_with_passphrase(&BACKUP_MAGIC, passphrase, &data, "backup.bad_passphrase", "备份口令错误或文件已损坏")?
    } else {
        data
    };
    let mut archive = ZipArchive::new(Cursor::new(archive_bytes)).map_err(zip_error)?;
    let dir = paths::data_dir();
    fs::create_dir_all(&dir)?;
    let pending_db = dir.join("shio.db.restore");
    let pending_settings = dir.join("settings.json.restore");
    let pending_audio = dir.join("audio.restore");
    let temp_db = dir.join("shio.db.restore.tmp");
    let temp_settings = dir.join("settings.json.restore.tmp");
    let temp_audio = dir.join("audio.restore.tmp");
    if let Err(err) = prepare_restore(&mut archive, &pending_db, &pending_settings, &pending_audio, &temp_db, &temp_settings, &temp_audio) {
        secure_remove_database(&temp_db);
        secure_remove_file(&temp_settings);
        secure_remove_database(&pending_db);
        secure_remove_file(&pending_settings);
        let _ = fs::remove_dir_all(&temp_audio);
        let _ = fs::remove_dir_all(&pending_audio);
        return Err(err);
    }
    schedule_restart(app);
    Ok(Some(zip_path.to_string_lossy().into_owned()))
}
#[allow(clippy::too_many_arguments)]
fn prepare_restore<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    pending_db: &Path,
    pending_settings: &Path,
    pending_audio: &Path,
    temp_db: &Path,
    temp_settings: &Path,
    temp_audio: &Path,
) -> AppResult<()> {
    let manifest_text = read_zip_text(archive, "manifest.json")?.ok_or_else(|| AppError::Validation("备份文件缺少 manifest.json".into()))?;
    let manifest: serde_json::Value = serde_json::from_str(&manifest_text).map_err(|err| AppError::Validation(format!("备份清单格式无效：{err}")))?;
    let version = manifest.get("version").and_then(serde_json::Value::as_u64).ok_or_else(|| AppError::Validation("备份清单缺少版本号".into()))?;
    if version != u64::from(BACKUP_VERSION) {
        return Err(AppError::Validation(format!("不支持的备份版本：{version}")));
    }
    if manifest.get("createdAt").and_then(serde_json::Value::as_str).is_none_or(|value| value.trim().is_empty()) {
        return Err(AppError::Validation("备份清单缺少创建时间".into()));
    }
    if archive.index_for_name("shio.db").is_none() {
        return Err(AppError::Validation("备份文件缺少 shio.db".into()));
    }
    remove_database_files(temp_db);
    {
        let mut entry = archive.by_name("shio.db").map_err(zip_error)?;
        let mut out = File::create(temp_db)?;
        io::copy(&mut entry, &mut out)?;
        out.flush()?;
    }
    validate_plain_database(temp_db)?;
    let settings_json = match read_zip_text(archive, "settings.json")? {
        Some(text) => {
            let mut parsed: Settings = serde_json::from_str(&text).map_err(|err| AppError::Validation(format!("备份中的设置文件无效：{err}")))?;
            parsed.history.encrypt = false;
            parsed.validate()?;
            serde_json::to_string_pretty(&parsed)?
        }
        None => serde_json::to_string_pretty(&Settings::default())?,
    };
    fs::write(temp_settings, settings_json)?;
    let _ = fs::remove_dir_all(temp_audio);
    let mut has_audio = false;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(zip_error)?;
        if entry.is_dir() {
            continue;
        }
        let Some(name) = entry.enclosed_name().map(|path| path.to_string_lossy().replace('\\', "/")) else {
            continue;
        };
        let Some(file_name) = name.strip_prefix("audio/") else {
            continue;
        };
        if file_name.is_empty() || file_name.contains('/') || !file_name.to_ascii_lowercase().ends_with(".wav") {
            continue;
        }
        fs::create_dir_all(temp_audio)?;
        let mut out = File::create(temp_audio.join(file_name))?;
        io::copy(&mut entry, &mut out)?;
        has_audio = true;
    }
    remove_database_files(pending_db);
    let _ = fs::remove_file(pending_settings);
    let _ = fs::remove_dir_all(pending_audio);
    fs::rename(temp_db, pending_db)?;
    fs::rename(temp_settings, pending_settings)?;
    if has_audio {
        fs::rename(temp_audio, pending_audio)?;
    } else {
        let _ = fs::remove_dir_all(temp_audio);
    }
    Ok(())
}
fn secure_remove_file(path: &Path) {
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => {
            let length = meta.len();
            if let Ok(mut file) = fs::OpenOptions::new().write(true).open(path) {
                let mut remaining = length;
                let mut buffer = vec![0u8; 64 * 1024];
                while remaining > 0 {
                    let chunk = remaining.min(buffer.len() as u64) as usize;
                    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut buffer[..chunk]);
                    if file.write_all(&buffer[..chunk]).is_err() {
                        break;
                    }
                    remaining -= chunk as u64;
                }
                let _ = file.sync_all();
            }
            if let Err(err) = fs::remove_file(path) {
                log::warn!("删除临时文件失败（{}）：{err}", path.display());
            }
        }
        Ok(_) => {}
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => log::warn!("读取待擦除文件失败（{}）：{err}", path.display()),
    }
}
fn secure_remove_database(path: &Path) {
    secure_remove_file(path);
    for suffix in ["-wal", "-shm"] {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        secure_remove_file(&PathBuf::from(name));
    }
}
fn load_or_create_db_key(store: &dyn SecretStore) -> AppResult<String> {
    if let Some(key) = secrets::db_key(store)? {
        validate_db_key(&key)?;
        return Ok(key);
    }
    let key = secrets::generate_db_key();
    store.set(secrets::ACCOUNT_DB_KEY, &key)?;
    Ok(key)
}
fn migrate_database(db_path: &Path, migrating: &Path, source_key: Option<&str>, target_key: Option<&str>) -> AppResult<()> {
    secure_remove_database(migrating);
    export_database(db_path, source_key, migrating, target_key)?;
    let verify: AppResult<()> = (|| {
        let source = open_connection(db_path, source_key)?;
        let target = open_connection(migrating, target_key)?;
        let source_count: i64 = source.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0))?;
        let target_count: i64 = target.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0))?;
        if source_count != target_count {
            return Err(AppError::Storage(format!("加密库迁移校验失败：会话数不一致（{source_count} → {target_count}）")));
        }
        Ok(())
    })();
    if verify.is_err() {
        secure_remove_database(migrating);
    }
    verify
}
fn schedule_restart(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        handle.restart();
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::stats::{ProviderUsage, UsageDay};
    use crate::storage::history_store::{HistoryStore, SqliteHistoryStore};

    #[test]
    fn export_format_parses_supported_names() {
        assert_eq!(ExportFormat::parse("md").unwrap(), ExportFormat::Markdown);
        assert_eq!(ExportFormat::parse("srt").unwrap(), ExportFormat::Srt);
        assert_eq!(ExportFormat::parse("vtt").unwrap(), ExportFormat::Vtt);
        assert_eq!(ExportFormat::parse("ass").unwrap(), ExportFormat::Ass);
        assert_eq!(ExportFormat::parse("txt").unwrap(), ExportFormat::Txt);
        assert_eq!(ExportFormat::parse("json").unwrap(), ExportFormat::Json);
        assert_eq!(ExportFormat::parse(" ASS ").unwrap(), ExportFormat::Ass);
        assert_eq!(ExportFormat::Markdown.extension(), "md");
        assert_eq!(ExportFormat::Srt.extension(), "srt");
        assert_eq!(ExportFormat::Vtt.extension(), "vtt");
        assert_eq!(ExportFormat::Ass.extension(), "ass");
        assert_eq!(ExportFormat::Txt.extension(), "txt");
        assert_eq!(ExportFormat::Json.extension(), "json");
        assert_eq!(ExportFormat::Markdown.filter(), ("Markdown", &["md"][..]));
        assert_eq!(ExportFormat::Srt.filter(), ("SubRip", &["srt"][..]));
        assert_eq!(ExportFormat::Vtt.filter(), ("WebVTT", &["vtt"][..]));
        assert_eq!(ExportFormat::Ass.filter(), ("Advanced SubStation Alpha", &["ass"][..]));
        assert_eq!(ExportFormat::Txt.filter(), ("Plain Text", &["txt"][..]));
        assert_eq!(ExportFormat::Json.filter(), ("JSON", &["json"][..]));
        let err = ExportFormat::parse("docx").unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(validate_db_key(&"a".repeat(64)).is_ok());
        assert!(validate_db_key("not-hex").is_err());
        assert!(validate_db_key(&"z".repeat(64)).is_err());
        assert!(validate_db_key(&"a".repeat(63)).is_err());
    }

    #[test]
    fn usage_report_csv_contains_provider_totals_and_daily_rows() {
        let report = UsageReport {
            days: 30,
            total_requests: 3,
            total_failures: 1,
            total_chars: 450,
            total_tokens_in: 1_000,
            total_tokens_out: 500,
            estimated_cost: 0.004,
            providers: vec![ProviderUsage {
                provider: "llm".into(),
                requests: 3,
                failures: 1,
                chars: 450,
                tokens_in: 1_000,
                tokens_out: 500,
                avg_latency_ms: 200,
                estimated_cost: 0.004,
            }],
            daily: vec![UsageDay { date: "2026-12-26".into(), requests: 3, chars: 450, cost: 0.004 }],
        };
        let csv = usage_report_csv(&report);
        assert!(csv.starts_with("provider,requests,failures,chars,tokens_in,tokens_out,avg_latency_ms,estimated_cost\n"));
        assert!(csv.contains("llm,3,1,450,1000,500,200,0.004000\n"));
        assert!(csv.contains("TOTAL,3,1,450,1000,500,,0.004000\n"));
        assert!(csv.contains("date,requests,chars,cost\n2026-12-26,3,450,0.004000\n"));
    }

    #[test]
    fn encrypted_backup_roundtrip_and_wrong_passphrase_error() {
        let plaintext = b"PK\x03\x04fake zip bytes for crypto test";
        let encrypted = encrypt_with_passphrase(&BACKUP_MAGIC, "backup-pass", plaintext).unwrap();
        assert!(has_magic(&encrypted, &BACKUP_MAGIC));
        let decrypted = decrypt_with_passphrase(&BACKUP_MAGIC, "backup-pass", &encrypted, "backup.bad_passphrase", "备份口令错误或文件已损坏").unwrap();
        assert_eq!(decrypted, plaintext);
        let err = decrypt_with_passphrase(&BACKUP_MAGIC, "wrong", &encrypted, "backup.bad_passphrase", "备份口令错误或文件已损坏").unwrap_err();
        assert_eq!(err.code(), "backup.bad_passphrase");
        assert!(!has_magic(plaintext, &BACKUP_MAGIC), "明文 ZIP 不应被误判为加密备份");
    }

    #[test]
    fn secure_remove_file_overwrites_and_deletes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secret.db");
        fs::write(&path, b"plaintext-secret-bytes").unwrap();
        secure_remove_file(&path);
        assert!(!path.exists());
        secure_remove_file(&path);
        assert!(!path.exists(), "重复擦除不报错");
    }

    #[test]
    fn build_transcript_includes_speaker_translations_and_caps_length() {
        let session = SessionSummary {
            id: 1,
            started_at: "2026-12-26T10:00:00+08:00".into(),
            ended_at: None,
            source_lang: "en".into(),
            target_lang: "zh-CN".into(),
            title: Some("产品会议".into()),
            favorite: false,
            segment_count: 1,
            preview: None,
            tags: Vec::new(),
            summary: None,
        };
        let segment = SubtitleSegment {
            id: 1,
            session_id: 1,
            ts_ms: 1_000,
            original: "hello".into(),
            translated: Some("你好".into()),
            translated_secondary: Some("bonjour".into()),
            detected_lang: Some("en".into()),
            target_lang: Some("zh-CN".into()),
            speaker: Some("说话人 1".into()),
            duration_ms: 500,
            latency_ms: 10,
            translated_extra: vec!["こんにちは".into()],
            edited: false,
            translation_skipped: false,
            asr_ms: 0,
            translate_ms: 0,
        };
        let transcript = build_transcript(&session, std::slice::from_ref(&segment));
        assert!(transcript.starts_with("标题：产品会议\n语言：en → zh-CN\n\n"));
        assert!(transcript.contains("[说话人 1] hello\n你好\nbonjour\nこんにちは"));
        let many: Vec<SubtitleSegment> = (0..2000)
            .map(|index| SubtitleSegment { id: index, original: "这是一段很长的字幕内容用于测试摘要输入上限".repeat(2), ..segment.clone() })
            .collect();
        let capped = build_transcript(&session, &many);
        assert!(capped.chars().count() <= SUMMARY_TRANSCRIPT_MAX_CHARS, "摘要输入应限制在 {SUMMARY_TRANSCRIPT_MAX_CHARS} 字符以内");
        assert!(capped.chars().count() > SUMMARY_TRANSCRIPT_MAX_CHARS - 200);
    }

    #[test]
    fn import_subtitles_and_export_json_roundtrip_through_commands_layer() {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap();
        let srt = "1\n00:00:00,500 --> 00:00:01,500\nHello\n\n2\n00:00:02,000 --> 00:00:03,000\nWorld\n";
        let session = store.import_subtitles("srt", srt).unwrap();
        let json = store.session_export(session, ExportFormat::Json, ExportVariant::Bilingual, None, None).unwrap();
        let reimported = store.import_subtitles("json", &json).unwrap();
        assert_ne!(reimported, session);
        let exported = store.session_export(reimported, ExportFormat::Json, ExportVariant::Bilingual, None, None).unwrap();
        let first: serde_json::Value = serde_json::from_str(&json).unwrap();
        let second: serde_json::Value = serde_json::from_str(&exported).unwrap();
        assert_eq!(first["segments"].as_array().unwrap().len(), second["segments"].as_array().unwrap().len());
        for (left, right) in first["segments"].as_array().unwrap().iter().zip(second["segments"].as_array().unwrap()) {
            assert_eq!(left["original"], right["original"]);
            assert_eq!(left["tsMs"], right["tsMs"]);
            assert_eq!(left["durationMs"], right["durationMs"]);
        }
    }
}
