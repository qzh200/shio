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
use crate::storage::history_store::{db_sidecar, export_database, open_connection, remove_database_files, validate_db_key, ExportFormat, SqliteHistoryStore};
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
type ExportFilter = (&'static str, &'static [&'static str]);
type TextExportPayload = (String, String, ExportFilter);

/// 生成带 `State<AppState>` 注入的直通命令；参数名/类型与前端调用保持一致。
macro_rules! history_cmd {
    ($name:ident($($arg:ident : $ty:ty),*) -> $ret:ty => |$state:ident| $body:expr) => {
        #[tauri::command]
        pub fn $name(state: State<'_, AppState>, $($arg: $ty),*) -> $ret { let $state = state.inner(); $body }
    };
}

history_cmd!(list_sessions_page(limit: u32, offset: u32, filter: Option<HistoryFilter>) -> AppResult<SessionPage> => |s| s.history.list_sessions_page_filtered(limit, offset, &filter.unwrap_or_default()));
history_cmd!(session_segments(session_id: i64, limit: Option<u32>, offset: Option<u32>) -> AppResult<Vec<SubtitleSegment>> => |s| match limit {
    Some(limit) => s.history.session_segments_page(session_id, limit, offset.unwrap_or(0)),
    None => s.history.session_segments(session_id),
});
history_cmd!(cancel_retranslate(session_id: i64) -> AppResult<bool> => |s| Ok(s.pipeline.cancel_retranslate(session_id)));
history_cmd!(delete_sessions(ids: Vec<i64>) -> AppResult<u32> => |s| s.history.delete_sessions(&ids));
history_cmd!(delete_segments(ids: Vec<i64>) -> AppResult<u32> => |s| s.history.delete_segments(&ids));
history_cmd!(set_sessions_tags(ids: Vec<i64>, tags: Vec<String>) -> AppResult<u32> => |s| s.history.set_sessions_tags(&ids, &tags));
history_cmd!(replace_in_session(session_id: i64, query: String, replacement: String, fields: String) -> AppResult<u32> => |s| s.history.replace_in_session(session_id, &query, &replacement, &fields));
history_cmd!(update_segment_speaker(segment_id: i64, speaker: Option<String>) -> AppResult<SubtitleSegment> => |s| s.history.update_segment_speaker(segment_id, speaker.as_deref()));
history_cmd!(list_translation_memory() -> AppResult<Vec<TranslationMemoryEntry>> => |s| s.history.list_translation_memory());
history_cmd!(delete_translation_memory(id: i64) -> AppResult<()> => |s| s.history.delete_translation_memory(id));
history_cmd!(clear_translation_memory() -> AppResult<u32> => |s| s.history.clear_translation_memory());
history_cmd!(delete_session(session_id: i64) -> AppResult<()> => |s| s.history.delete_session(session_id));
history_cmd!(clear_history() -> AppResult<()> => |s| s.history.clear_all());
history_cmd!(search_history(query: String, filter: Option<HistoryFilter>) -> AppResult<Vec<SessionSearchResult>> => |s| s.history.search_sessions_filtered(&query, &filter.unwrap_or_default()));
history_cmd!(rename_session(session_id: i64, title: Option<String>) -> AppResult<()> => |s| s.history.rename_session(session_id, title.as_deref()));
history_cmd!(set_session_favorite(session_id: i64, favorite: bool) -> AppResult<()> => |s| s.history.set_session_favorite(session_id, favorite));
history_cmd!(delete_segment(segment_id: i64) -> AppResult<()> => |s| s.history.delete_segment(segment_id));
history_cmd!(list_tags() -> AppResult<Vec<String>> => |s| s.history.list_tags());
history_cmd!(set_session_tags(session_id: i64, tags: Vec<String>) -> AppResult<Vec<String>> => |s| s.history.set_session_tags(session_id, &tags));
history_cmd!(list_bookmarks(session_id: i64) -> AppResult<Vec<Bookmark>> => |s| s.history.list_bookmarks(session_id));
history_cmd!(add_bookmark(session_id: i64, ts_ms: i64, label: String) -> AppResult<Bookmark> => |s| s.history.add_bookmark(session_id, ts_ms, &label));
history_cmd!(delete_bookmark(bookmark_id: i64) -> AppResult<()> => |s| s.history.delete_bookmark(bookmark_id));
history_cmd!(rename_speaker(session_id: i64, from: String, to: String) -> AppResult<u32> => |s| s.history.rename_speaker(session_id, &from, &to));
history_cmd!(list_voiceprints() -> AppResult<Vec<VoiceprintInfo>> => |s| s.history.list_voiceprints());
history_cmd!(register_voiceprint(name: String, segment_id: i64) -> AppResult<VoiceprintInfo> => |s| s.history.register_voiceprint(&name, segment_id));
history_cmd!(delete_voiceprint(id: i64) -> AppResult<()> => |s| s.history.delete_voiceprint(id));
history_cmd!(glossary_candidates(session_id: Option<i64>, limit: Option<u32>) -> AppResult<Vec<GlossaryCandidate>> => |s| s.history.glossary_candidates(session_id, limit));
history_cmd!(merge_sessions(session_ids: Vec<i64>, title: Option<String>) -> AppResult<i64> => |s| s.history.merge_sessions(&session_ids, title.as_deref()));
history_cmd!(split_session(session_id: i64, at_segment_id: i64) -> AppResult<i64> => |s| s.history.split_session(session_id, at_segment_id));
history_cmd!(import_subtitles(format: String, content: String) -> AppResult<i64> => |s| s.history.import_subtitles(&format, &content));
history_cmd!(usage_stats(days: u32) -> AppResult<UsageStats> => |s| s.history.usage_stats(days));
history_cmd!(session_diagnostics(session_id: i64) -> AppResult<SessionDiagnostics> => |s| s.history.session_diagnostics(session_id));
history_cmd!(prune_history() -> AppResult<u32> => |s| prune_with_settings(s));
history_cmd!(usage_report(days: u32) -> AppResult<UsageReport> => |s| {
    let settings = s.settings.read().unwrap();
    s.history.usage_report(days, settings.translation.llm.price_input_per_million, settings.translation.llm.price_output_per_million)
});
history_cmd!(last_open_session() -> AppResult<Option<SessionSummary>> => |s| s.history.last_open_session());
history_cmd!(end_open_session() -> AppResult<()> => |s| {
    if let Some(session) = s.history.last_open_session()? { s.history.end_session(session.id)?; }
    Ok(())
});

#[tauri::command]
pub async fn retranslate_segment(state: State<'_, AppState>, segment_id: i64) -> AppResult<SubtitleSegment> {
    let settings = state.settings.read().unwrap().clone(); state.pipeline.retranslate_segment(segment_id, &settings).await
}
#[tauri::command]
pub async fn retranslate_session(state: State<'_, AppState>, session_id: i64, only_failed: bool) -> AppResult<u32> {
    let settings = state.settings.read().unwrap().clone(); state.pipeline.retranslate_segments(session_id, None, only_failed, false, &settings).await
}
#[tauri::command]
pub async fn retranslate_segments(state: State<'_, AppState>, session_id: i64, segment_ids: Vec<i64>, force: bool) -> AppResult<u32> {
    if segment_ids.is_empty() { return Ok(0); }
    let settings = state.settings.read().unwrap().clone(); state.pipeline.retranslate_segments(session_id, Some(segment_ids), false, force, &settings).await
}
#[tauri::command]
pub fn update_segment(state: State<'_, AppState>, segment_id: i64, original: Option<String>, translated: Option<String>, translated_secondary: Option<String>, translated_extra: Option<Vec<String>>) -> AppResult<SubtitleSegment> {
    let normalize = |value: Option<String>| value.map(|text| text.trim().to_string()).filter(|text| !text.is_empty());
    let (translated_arg, secondary_arg) = (normalize(translated), normalize(translated_secondary));
    let updated = state.history.update_segment(
        segment_id, original.as_deref(), translated_arg.as_ref().map(|value| Some(value.as_str())), secondary_arg.as_ref().map(|value| Some(value.as_str())), translated_extra.as_deref(),
    )?;
    if state.settings.read().unwrap().translation.memory_enabled && translated_arg.is_some() {
        if let (Some(translated), Some(target_lang)) = (updated.translated.as_deref(), updated.target_lang.as_deref()) {
            if let Err(err) = state.history.remember_translation(&updated.original, target_lang, translated) { log::warn!("保存译文偏好失败：{err}"); }
        }
    }
    Ok(updated)
}
#[tauri::command]
pub async fn export_sessions(app: AppHandle, state: State<'_, AppState>, ids: Vec<i64>, format: String, variant: Option<ExportVariant>) -> AppResult<Option<String>> {
    let (format, variant) = (ExportFormat::parse(&format)?, variant.unwrap_or_default());
    let (history, handle) = (state.history.clone(), app.clone());
    tauri::async_runtime::spawn_blocking(move || export_sessions_blocking(&handle, history.as_ref(), &ids, format, variant)).await.map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}
pub(crate) fn export_sessions_to_path(history: &SqliteHistoryStore, ids: &[i64], format: ExportFormat, variant: ExportVariant, path: &Path) -> AppResult<()> {
    let entries = ids.iter().map(|id| Ok((format!("session-{id}.{}", format.extension()), history.session_export(*id, format, variant, None, None)?))).collect::<AppResult<Vec<_>>>()?;
    if entries.is_empty() { return Err(AppError::Validation("没有可导出的会话".into())); }
    write_zip(path, |zip| { for (name, content) in &entries { write_zip_text(zip, name, content)?; } Ok(()) })
}
fn export_sessions_blocking(app: &AppHandle, history: &SqliteHistoryStore, ids: &[i64], format: ExportFormat, variant: ExportVariant) -> AppResult<Option<String>> {
    let Some(path) = pick_save(app, ("ZIP", &["zip"]), format!("shio-sessions-{}.zip", timestamp_slug()))? else { return Ok(None) };
    export_sessions_to_path(history, ids, format, variant, &path)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
fn build_transcript(session: &SessionSummary, segments: &[SubtitleSegment]) -> String {
    let title = session.title.as_deref().map(str::trim).filter(|value| !value.is_empty()).unwrap_or("未命名会话");
    let mut out = format!("标题：{title}\n语言：{} → {}\n\n", session.source_lang, session.target_lang);
    for segment in segments {
        let mut line = String::new();
        if let Some(speaker) = segment.speaker.as_deref().map(str::trim).filter(|value| !value.is_empty()) { line.push_str(&format!("[{speaker}] ")); }
        line.push_str(segment.original.trim());
        for translated in [segment.translated.as_deref(), segment.translated_secondary.as_deref()].into_iter().chain(segment.translated_extra.iter().map(|item| Some(item.as_str()))) {
            if let Some(text) = translated.map(str::trim).filter(|value| !value.is_empty()) { line.push('\n'); line.push_str(text); }
        }
        let used = out.chars().count();
        if used >= SUMMARY_TRANSCRIPT_MAX_CHARS { break; }
        let remaining = SUMMARY_TRANSCRIPT_MAX_CHARS - used;
        if line.chars().count() + 1 > remaining { out.extend(line.chars().take(remaining.saturating_sub(1))); out.push('\n'); break; }
        out.push_str(&line);
        out.push('\n');
    }
    out.trim_end().to_string()
}
#[tauri::command]
pub async fn summarize_session(state: State<'_, AppState>, session_id: i64) -> AppResult<SummaryResult> {
    let settings = state.settings.read().unwrap().clone(); let session = state.history.list_sessions()?.into_iter().find(|session| session.id == session_id).ok_or_else(|| AppError::NotFound(format!("会话不存在：{session_id}")))?;
    let transcript = build_transcript(&session, &state.history.session_segments(session_id)?);
    if transcript.trim().is_empty() { return Err(AppError::Validation("该会话没有可总结的字幕内容".into())); }
    let result = summarize_transcript(&settings, &transcript).await?;
    state.history.set_session_summary(session_id, Some(&result.summary))?;
    Ok(result)
}
pub(crate) fn usage_report_export_payload(history: &SqliteHistoryStore, price_in: f32, price_out: f32, format: &str) -> AppResult<TextExportPayload> {
    let format = format.trim().to_ascii_lowercase();
    let report = history.usage_report(USAGE_REPORT_DAYS, price_in, price_out)?;
    let (content, extension, filter): (String, &'static str, ExportFilter) = match format.as_str() {
        "csv" => (usage_report_csv(&report), "csv", ("CSV", &["csv"])),
        "json" => (format!("{}\n", serde_json::to_string_pretty(&report)?), "json", ("JSON", &["json"])),
        other => return Err(AppError::Validation(format!("不支持的用量导出格式：{other}"))),
    };
    let file_name = format!("shio-usage-{}.{extension}", timestamp_slug());
    Ok((file_name, content, filter))
}
#[tauri::command]
pub async fn export_usage_report(app: AppHandle, state: State<'_, AppState>, format: String) -> AppResult<Option<String>> {
    let (price_in, price_out) = { let settings = state.settings.read().unwrap(); (settings.translation.llm.price_input_per_million, settings.translation.llm.price_output_per_million) };
    let (file_name, content, filter) = usage_report_export_payload(&state.history, price_in, price_out, &format)?;
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, &file_name, &content, filter)).await.map_err(|err| AppError::Io(format!("用量导出任务异常终止：{err}")))?
}
fn usage_report_csv(report: &UsageReport) -> String {
    let mut out = String::from("provider,requests,failures,chars,tokens_in,tokens_out,avg_latency_ms,estimated_cost\n");
    for item in &report.providers {
        out.push_str(&format!("{},{},{},{},{},{},{},{:.6}\n", item.provider.replace(',', " "), item.requests, item.failures, item.chars, item.tokens_in, item.tokens_out, item.avg_latency_ms, item.estimated_cost));
    }
    out.push_str(&format!("TOTAL,{},{},{},{},{},,{:.6}\n\n", report.total_requests, report.total_failures, report.total_chars, report.total_tokens_in, report.total_tokens_out, report.estimated_cost));
    out.push_str("date,requests,chars,cost\n");
    for day in &report.daily { out.push_str(&format!("{},{},{},{:.6}\n", day.date, day.requests, day.chars, day.cost)); }
    out
}
pub(crate) fn export_session_payload(history: &SqliteHistoryStore, session_id: i64, format: &str, variant: Option<ExportVariant>, start_ms: Option<i64>, end_ms: Option<i64>) -> AppResult<TextExportPayload> {
    let (format, variant) = (ExportFormat::parse(format)?, variant.unwrap_or_default());
    let content = history.session_export(session_id, format, variant, start_ms, end_ms)?;
    Ok((format!("shio-session-{session_id}.{}", format.extension()), content, format.filter()))
}
#[tauri::command]
pub async fn export_session(app: AppHandle, state: State<'_, AppState>, session_id: i64, format: String, variant: Option<ExportVariant>, start_ms: Option<i64>, end_ms: Option<i64>) -> AppResult<Option<String>> {
    let (file_name, content, filter) = export_session_payload(&state.history, session_id, &format, variant, start_ms, end_ms)?;
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, &file_name, &content, filter)).await.map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}
#[tauri::command]
pub async fn export_library(app: AppHandle, state: State<'_, AppState>, format: String, variant: Option<ExportVariant>) -> AppResult<Option<String>> {
    let (format, variant) = (ExportFormat::parse(&format)?, variant.unwrap_or_default());
    let (history, handle) = (state.history.clone(), app.clone());
    tauri::async_runtime::spawn_blocking(move || export_library_blocking(&handle, history.as_ref(), format, variant)).await.map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}
pub fn prune_with_settings(state: &AppState) -> AppResult<u32> {
    let settings = state.settings.read().unwrap();
    state.history.prune(settings.history.retention_days, settings.history.retention_max_sessions)
}
#[tauri::command]
pub async fn backup_data(app: AppHandle, state: State<'_, AppState>, passphrase: Option<String>) -> AppResult<Option<String>> {
    let (settings, store, handle, dir) = (state.settings.read().unwrap().clone(), state.secrets.clone(), app.clone(), state.data_dir.clone());
    tauri::async_runtime::spawn_blocking(move || backup_data_blocking(&handle, &settings, store.as_ref(), passphrase.as_deref(), &dir)).await.map_err(|err| AppError::Io(format!("备份任务异常终止：{err}")))?
}
#[tauri::command]
pub async fn restore_backup(app: AppHandle, passphrase: Option<String>) -> AppResult<Option<String>> {
    let handle = app.clone();
    let dir = paths::data_dir();
    tauri::async_runtime::spawn_blocking(move || restore_backup_blocking(&handle, passphrase.as_deref(), &dir)).await.map_err(|err| AppError::Io(format!("恢复任务异常终止：{err}")))?
}
#[tauri::command]
pub fn session_audio_path(session_id: i64) -> AppResult<Option<String>> {
    let path = paths::audio_dir().join(format!("session-{session_id}.wav"));
    Ok(path.is_file().then(|| path.to_string_lossy().into_owned()))
}
pub(crate) async fn set_history_encryption_in_state(state: &AppState, enabled: bool) -> AppResult<Settings> {
    let current = state.settings.read().unwrap().clone();
    if current.history.encrypt == enabled { return Ok(secrets::redact(&current)); }
    if enabled && !state.secrets.available() { return Err(AppError::coded("keyring.unavailable", "系统凭据库不可用，无法安全保存数据库加密密钥")); }
    let source_key = if current.history.encrypt { Some(secrets::db_key(state.secrets.as_ref())?.ok_or_else(|| AppError::Storage(MISSING_DB_KEY.into()))?) } else { None };
    let target_key = if enabled { Some(load_or_create_db_key(state.secrets.as_ref())?) } else { None };
    let (migrating, task_db) = (state.data_dir.join("shio.db.migrating"), state.data_dir.join("shio.db"));
    let (task_migrating, task_source_key, task_target_key) = (migrating.clone(), source_key.clone(), target_key.clone());
    tauri::async_runtime::spawn_blocking(move || migrate_database(&task_db, &task_migrating, task_source_key.as_deref(), task_target_key.as_deref())).await.map_err(|err| AppError::Io(format!("迁移任务异常终止：{err}")))??;
    let (_, saved) = match state.update_settings(|settings| {
        let mut next = settings.clone();
        next.history.encrypt = enabled;
        Ok(next)
    }) {
        Ok(result) => result,
        Err(err) => { secure_remove_database(&migrating); return Err(err); }
    };
    if let Err(err) = state.write_settings_file(&saved) { log::warn!("回写加密设置失败：{err}"); }
    Ok(secrets::redact(&saved))
}
#[tauri::command]
pub async fn set_history_encryption(app: AppHandle, state: State<'_, AppState>, enabled: bool) -> AppResult<Settings> {
    let redacted = set_history_encryption_in_state(&state, enabled).await?;
    emit_changed(&app, &redacted);
    schedule_restart(&app);
    Ok(redacted)
}

fn pick_save(app: &AppHandle, filter: (&str, &[&str]), file_name: String) -> AppResult<Option<PathBuf>> {
    let Some(file_path) = app.dialog().file().add_filter(filter.0, filter.1).set_file_name(file_name).blocking_save_file() else { return Ok(None) };
    Ok(Some(file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?))
}
pub(crate) fn save_text_with_dialog(app: &AppHandle, file_name: &str, content: &str, filter: (&str, &[&str])) -> AppResult<Option<String>> {
    let Some(path) = pick_save(app, filter, file_name.to_string())? else { return Ok(None) };
    std::fs::write(&path, content)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
fn now_rfc3339() -> String { Local::now().to_rfc3339_opts(SecondsFormat::Secs, false) }
fn timestamp_slug() -> String { Local::now().format("%Y%m%d-%H%M%S").to_string() }
fn zip_options() -> SimpleFileOptions { SimpleFileOptions::default().compression_method(CompressionMethod::Deflated) }
fn zip_error(err: zip::result::ZipError) -> AppError { AppError::Io(format!("压缩包处理失败：{err}")) }
fn zip_file<W: Write + Seek>(zip: &mut ZipWriter<W>, name: &str, source: &mut impl Read) -> AppResult<()> {
    zip.start_file(name, zip_options()).map_err(zip_error)?;
    io::copy(source, zip)?;
    Ok(())
}
fn write_zip_text<W: Write + Seek>(zip: &mut ZipWriter<W>, name: &str, content: &str) -> AppResult<()> { zip_file(zip, name, &mut content.as_bytes()) }
fn write_zip(path: &Path, build: impl FnOnce(&mut ZipWriter<File>) -> AppResult<()>) -> AppResult<()> {
    let result: AppResult<()> = (|| { let mut zip = ZipWriter::new(File::create(path)?); build(&mut zip)?; zip.finish().map_err(zip_error)?; Ok(()) })();
    if result.is_err() { let _ = fs::remove_file(path); }
    result
}
fn build_zip_bytes(build: impl FnOnce(&mut ZipWriter<Cursor<Vec<u8>>>) -> AppResult<()>) -> AppResult<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    build(&mut zip)?;
    Ok(zip.finish().map_err(zip_error)?.into_inner())
}
fn sanitize_file_component(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        let mapped = if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { ' ' } else { ch };
        if mapped.is_whitespace() {
            if !out.is_empty() && !out.ends_with(' ') { out.push(' '); }
        } else { out.push(mapped); }
    }
    out.trim().trim_matches('.').trim().chars().take(60).collect::<String>().trim().to_string()
}
fn library_entry_name(session: &SessionSummary, extension: &str) -> String {
    match session.title.as_deref().map(sanitize_file_component).filter(|title| !title.is_empty()) {
        Some(title) => format!("session-{}-{title}.{extension}", session.id),
        None => format!("session-{}.{extension}", session.id),
    }
}
pub(crate) fn export_library_to_path(history: &SqliteHistoryStore, format: ExportFormat, variant: ExportVariant, path: &Path) -> AppResult<()> {
    let sessions = history.list_sessions()?;
    let entries = sessions.iter().map(|session| Ok((library_entry_name(session, format.extension()), history.session_export(session.id, format, variant, None, None)?))).collect::<AppResult<Vec<_>>>()?;
    let manifest_sessions: Vec<serde_json::Value> = sessions.iter().zip(entries.iter()).map(|(session, (file, _))| {
        serde_json::json!({ "id": session.id, "title": session.title, "startedAt": session.started_at, "endedAt": session.ended_at, "file": file })
    }).collect();
    let manifest = serde_json::json!({ "version": BACKUP_VERSION, "createdAt": now_rfc3339(), "format": format.extension(), "variant": variant, "sessions": manifest_sessions });
    write_zip(path, |zip| {
        write_zip_text(zip, "manifest.json", &serde_json::to_string_pretty(&manifest)?)?;
        for (name, content) in &entries { write_zip_text(zip, name, content)?; }
        Ok(())
    })
}
fn export_library_blocking(app: &AppHandle, history: &SqliteHistoryStore, format: ExportFormat, variant: ExportVariant) -> AppResult<Option<String>> {
    let Some(path) = pick_save(app, ("ZIP", &["zip"]), format!("shio-library-{}.zip", timestamp_slug()))? else { return Ok(None) };
    export_library_to_path(history, format, variant, &path)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
fn list_audio_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .map(|entries| entries.flatten().map(|entry| entry.path()).filter(|path| path.is_file() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("wav"))).collect())
        .unwrap_or_default();
    files.sort();
    files
}
pub(crate) fn backup_data_to_path(settings: &Settings, store: &dyn SecretStore, passphrase: Option<&str>, dir: &Path, path: &Path) -> AppResult<()> {
    let passphrase = passphrase.map(str::trim).filter(|value| !value.is_empty());
    let source_key = if settings.history.encrypt { Some(secrets::db_key(store)?.ok_or_else(|| AppError::Storage(MISSING_DB_KEY.into()))?) } else { None };
    let temp_db = dir.join(format!("shio-backup-{}.db.tmp", rand::random::<u64>()));
    if let Err(err) = export_database(&dir.join("shio.db"), source_key.as_deref(), &temp_db, None) { secure_remove_database(&temp_db); return Err(err); }
    let mut backup_settings = secrets::redact(settings);
    backup_settings.history.encrypt = false;
    let settings_json = serde_json::to_string_pretty(&backup_settings)?;
    let manifest = serde_json::json!({ "version": BACKUP_VERSION, "createdAt": now_rfc3339(), "encrypted": passphrase.is_some() });
    let audio_files = list_audio_files(&dir.join("audio"));
    let zip_bytes = build_zip_bytes(|zip| {
        write_zip_text(zip, "manifest.json", &serde_json::to_string_pretty(&manifest)?)?;
        write_zip_text(zip, "settings.json", &settings_json)?;
        zip_file(zip, "shio.db", &mut File::open(&temp_db)?)?;
        for file in &audio_files {
            let Some(name) = file.file_name().map(|name| name.to_string_lossy().into_owned()).filter(|name| !name.is_empty()) else { continue };
            zip_file(zip, &format!("audio/{name}"), &mut File::open(file)?)?;
        }
        Ok(())
    });
    secure_remove_database(&temp_db);
    let zip_bytes = zip_bytes?;
    let payload = match passphrase { Some(passphrase) => encrypt_with_passphrase(&BACKUP_MAGIC, passphrase, &zip_bytes)?, None => zip_bytes };
    if let Err(err) = fs::write(path, payload) { let _ = fs::remove_file(path); return Err(err.into()); }
    Ok(())
}
fn backup_data_blocking(app: &AppHandle, settings: &Settings, store: &dyn SecretStore, passphrase: Option<&str>, dir: &Path) -> AppResult<Option<String>> {
    let passphrase = passphrase.map(str::trim).filter(|value| !value.is_empty());
    let (filter, file_name) = if passphrase.is_some() { (("Shio Encrypted Backup", &["enc"][..]), format!("shio-backup-{}.zip.enc", timestamp_slug())) } else { (("ZIP", &["zip"][..]), format!("shio-backup-{}.zip", timestamp_slug())) };
    let Some(path) = pick_save(app, filter, file_name)? else { return Ok(None) };
    backup_data_to_path(settings, store, passphrase, dir, &path)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
fn read_zip_text<R: Read + Seek>(archive: &mut ZipArchive<R>, name: &str) -> AppResult<Option<String>> {
    if archive.index_for_name(name).is_none() { return Ok(None); }
    let mut text = String::new();
    archive.by_name(name).map_err(zip_error)?.read_to_string(&mut text).map_err(|err| AppError::Validation(format!("读取 {name} 失败：{err}")))?;
    Ok(Some(text))
}
fn validate_plain_database(path: &Path) -> AppResult<()> {
    let conn = open_connection(path, None)?;
    let tables: i64 = conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('sessions', 'segments')", [], |row| row.get(0)).map_err(|err| AppError::Validation(format!("备份数据库无法打开：{err}")))?;
    if tables != 2 { return Err(AppError::Validation("备份数据库缺少必要的数据表".into())); }
    conn.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get::<_, i64>(0)).map_err(|err| AppError::Validation(format!("备份数据库校验失败：{err}")))?;
    Ok(())
}
pub(crate) fn restore_backup_from_path(dir: &Path, zip_path: &Path, passphrase: Option<&str>) -> AppResult<()> {
    let data = fs::read(zip_path)?;
    let archive_bytes = if has_magic(&data, &BACKUP_MAGIC) {
        let passphrase = passphrase.map(str::trim).filter(|value| !value.is_empty()).ok_or_else(|| AppError::coded("backup.bad_passphrase", "该备份已加密，请输入备份口令"))?;
        decrypt_with_passphrase(&BACKUP_MAGIC, passphrase, &data, "backup.bad_passphrase", "备份口令错误或文件已损坏")?
    } else { data };
    let mut archive = ZipArchive::new(Cursor::new(archive_bytes)).map_err(zip_error)?;
    fs::create_dir_all(dir)?;
    let (pending_db, pending_settings, pending_audio) = (dir.join("shio.db.restore"), dir.join("settings.json.restore"), dir.join("audio.restore"));
    let (temp_db, temp_settings, temp_audio) = (dir.join("shio.db.restore.tmp"), dir.join("settings.json.restore.tmp"), dir.join("audio.restore.tmp"));
    if let Err(err) = prepare_restore(&mut archive, &pending_db, &pending_settings, &pending_audio, &temp_db, &temp_settings, &temp_audio) {
        for path in [&temp_db, &pending_db] { secure_remove_database(path); }
        for path in [&temp_settings, &pending_settings] { secure_remove_file(path); }
        for path in [&temp_audio, &pending_audio] { let _ = fs::remove_dir_all(path); }
        return Err(err);
    }
    Ok(())
}
fn restore_backup_blocking(app: &AppHandle, passphrase: Option<&str>, dir: &Path) -> AppResult<Option<String>> {
    let Some(file_path) = app.dialog().file().add_filter("Shio Backup", &["zip", "enc"]).blocking_pick_file() else { return Ok(None) };
    let zip_path = file_path.into_path().map_err(|err| AppError::Io(format!("打开路径无效：{err}")))?;
    restore_backup_from_path(dir, &zip_path, passphrase)?;
    schedule_restart(app);
    Ok(Some(zip_path.to_string_lossy().into_owned()))
}
#[allow(clippy::too_many_arguments)]
fn prepare_restore<R: Read + Seek>(archive: &mut ZipArchive<R>, pending_db: &Path, pending_settings: &Path, pending_audio: &Path, temp_db: &Path, temp_settings: &Path, temp_audio: &Path) -> AppResult<()> {
    let manifest_text = read_zip_text(archive, "manifest.json")?.ok_or_else(|| AppError::Validation("备份文件缺少 manifest.json".into()))?;
    let manifest: serde_json::Value = serde_json::from_str(&manifest_text).map_err(|err| AppError::Validation(format!("备份清单格式无效：{err}")))?;
    let version = manifest.get("version").and_then(serde_json::Value::as_u64).ok_or_else(|| AppError::Validation("备份清单缺少版本号".into()))?;
    if version != u64::from(BACKUP_VERSION) { return Err(AppError::Validation(format!("不支持的备份版本：{version}"))); }
    if manifest.get("createdAt").and_then(serde_json::Value::as_str).is_none_or(|value| value.trim().is_empty()) { return Err(AppError::Validation("备份清单缺少创建时间".into())); }
    if archive.index_for_name("shio.db").is_none() { return Err(AppError::Validation("备份文件缺少 shio.db".into())); }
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
        if entry.is_dir() { continue; }
        let Some(name) = entry.enclosed_name().map(|path| path.to_string_lossy().replace('\\', "/")) else { continue };
        let Some(file_name) = name.strip_prefix("audio/") else { continue };
        if file_name.is_empty() || file_name.contains('/') || !file_name.to_ascii_lowercase().ends_with(".wav") { continue; }
        fs::create_dir_all(temp_audio)?;
        io::copy(&mut entry, &mut File::create(temp_audio.join(file_name))?)?;
        has_audio = true;
    }
    remove_database_files(pending_db);
    let _ = fs::remove_file(pending_settings);
    let _ = fs::remove_dir_all(pending_audio);
    fs::rename(temp_db, pending_db)?;
    fs::rename(temp_settings, pending_settings)?;
    if has_audio { fs::rename(temp_audio, pending_audio)?; } else { let _ = fs::remove_dir_all(temp_audio); }
    Ok(())
}
fn secure_remove_file(path: &Path) {
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => {
            if let Ok(mut file) = fs::OpenOptions::new().write(true).open(path) {
                let (mut remaining, mut buffer) = (meta.len(), vec![0u8; 64 * 1024]);
                while remaining > 0 {
                    let chunk = remaining.min(buffer.len() as u64) as usize;
                    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut buffer[..chunk]);
                    if file.write_all(&buffer[..chunk]).is_err() { break; }
                    remaining -= chunk as u64;
                }
                let _ = file.sync_all();
            }
            if let Err(err) = fs::remove_file(path) { log::warn!("删除临时文件失败（{}）：{err}", path.display()); }
        }
        Ok(_) => {}
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => log::warn!("读取待擦除文件失败（{}）：{err}", path.display()),
    }
}
fn secure_remove_database(path: &Path) {
    for candidate in [path.to_path_buf(), db_sidecar(path, "-wal"), db_sidecar(path, "-shm")] { secure_remove_file(&candidate); }
}
fn load_or_create_db_key(store: &dyn SecretStore) -> AppResult<String> {
    if let Some(key) = secrets::db_key(store)? { validate_db_key(&key)?; return Ok(key); }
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
        let (source_count, target_count): (i64, i64) = (
            source.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0))?,
            target.query_row("SELECT COUNT(*) FROM sessions", [], |row| row.get(0))?,
        );
        if source_count != target_count { return Err(AppError::Storage(format!("加密库迁移校验失败：会话数不一致（{source_count} → {target_count}）"))); }
        Ok(())
    })();
    if verify.is_err() { secure_remove_database(migrating); }
    verify
}
fn schedule_restart(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(300)); handle.restart(); });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::stats::{ProviderUsage, UsageDay};
    #[test]
    fn format_csv_crypto_remove_transcript_and_roundtrip() {
        assert_eq!((ExportFormat::parse(" ASS ").unwrap(), ExportFormat::Ass.extension(), ExportFormat::Ass.filter(), ExportFormat::parse("docx").is_err(), validate_db_key(&"a".repeat(64)).is_ok(), validate_db_key("not-hex").is_err()), (ExportFormat::Ass, "ass", ("Advanced SubStation Alpha", &["ass"][..]), true, true, true));
        let report = UsageReport { days: 30, total_requests: 3, total_failures: 1, total_chars: 450, total_tokens_in: 1_000, total_tokens_out: 500, estimated_cost: 0.004, providers: vec![ProviderUsage { provider: "llm".into(), requests: 3, failures: 1, chars: 450, tokens_in: 1_000, tokens_out: 500, avg_latency_ms: 200, estimated_cost: 0.004 }], daily: vec![UsageDay { date: "2026-12-26".into(), requests: 3, chars: 450, cost: 0.004 }] };
        assert!(usage_report_csv(&report).contains("llm,3,1,450,1000,500,200,0.004000\nTOTAL,3,1,450,1000,500,,0.004000\n\ndate,requests,chars,cost\n2026-12-26,3,450,0.004000\n"));
        let plaintext = b"PK\x03\x04fake zip";
        let encrypted = encrypt_with_passphrase(&BACKUP_MAGIC, "backup-pass", plaintext).unwrap();
        assert!(has_magic(&encrypted, &BACKUP_MAGIC) && !has_magic(plaintext, &BACKUP_MAGIC) && decrypt_with_passphrase(&BACKUP_MAGIC, "backup-pass", &encrypted, "backup.bad_passphrase", "备份口令错误或文件已损坏").unwrap() == plaintext && decrypt_with_passphrase(&BACKUP_MAGIC, "wrong", &encrypted, "backup.bad_passphrase", "备份口令错误或文件已损坏").unwrap_err().code() == "backup.bad_passphrase");
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("secret.db"), b"secret").unwrap();
        fs::write(dir.path().join("secret.db-wal"), b"wal").unwrap();
        secure_remove_database(&dir.path().join("secret.db"));
        assert!(!dir.path().join("secret.db").exists() && !dir.path().join("secret.db-wal").exists());
        let session = SessionSummary { id: 1, started_at: "2026-12-26T10:00:00+08:00".into(), ended_at: None, source_lang: "en".into(), target_lang: "zh-CN".into(), title: Some("产品会议".into()), favorite: false, segment_count: 1, preview: None, tags: Vec::new(), summary: None };
        let segment = SubtitleSegment { id: 1, session_id: 1, ts_ms: 1_000, original: "hello".into(), translated: Some("你好".into()), translated_secondary: Some("bonjour".into()), detected_lang: Some("en".into()), target_lang: Some("zh-CN".into()), speaker: Some("说话人 1".into()), duration_ms: 500, latency_ms: 10, translated_extra: vec!["こんにちは".into()], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 };
        let many: Vec<SubtitleSegment> = (0..2000).map(|index| SubtitleSegment { id: index, original: "这是一段很长的字幕内容用于测试摘要输入上限".repeat(2), ..segment.clone() }).collect();
        assert_eq!((build_transcript(&session, std::slice::from_ref(&segment)), build_transcript(&session, &many).chars().count() <= SUMMARY_TRANSCRIPT_MAX_CHARS), ("标题：产品会议\n语言：en → zh-CN\n\n[说话人 1] hello\n你好\nbonjour\nこんにちは".to_string(), true));
        let store = SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap();
        let session = store.import_subtitles("srt", "1\n00:00:00,500 --> 00:00:01,500\nHello\n").unwrap();
        let json = store.session_export(session, ExportFormat::Json, ExportVariant::Bilingual, None, None).unwrap();
        let reimported = store.import_subtitles("json", &json).unwrap();
        let exported = store.session_export(reimported, ExportFormat::Json, ExportVariant::Bilingual, None, None).unwrap();
        assert_ne!(reimported, session);
        let (first, second) = (serde_json::from_str::<serde_json::Value>(&json).unwrap(), serde_json::from_str::<serde_json::Value>(&exported).unwrap());
        let (left, right) = (first["segments"].as_array().unwrap(), second["segments"].as_array().unwrap());
        assert_eq!(left.len(), right.len());
        for (a, b) in left.iter().zip(right) { assert_eq!((&a["original"], &a["tsMs"], &a["durationMs"]), (&b["original"], &b["tsMs"], &b["durationMs"])); }
    }

    use crate::storage::secrets::MemorySecretStore;
    use tauri::Manager;
    fn test_app(dir: &tempfile::TempDir) -> (tauri::App<tauri::test::MockRuntime>, tempfile::TempDir) {
        let state = AppState::initialize(dir.path().to_path_buf(), std::sync::Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app();
        app.manage(state);
        (app, tempfile::tempdir().unwrap())
    }
    fn seed_session(app: &tauri::App<tauri::test::MockRuntime>) -> (i64, i64, i64) {
        let st = app.state::<AppState>();
        let session = st.history.create_session("en", "zh-CN").unwrap();
        let seg = st.history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 1_000, original: "hello", translated: Some("你好"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: Some("Alice"), duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        let failed = st.history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 2_000, original: "world", translated: None, translated_secondary: None, detected_lang: Some("en"), target_lang: None, speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        (session, seg, failed)
    }
    #[test]
    fn state_commands_cover_history_crud() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = test_app(&dir);
        let st = app.state::<AppState>();
        let (session, seg, failed) = seed_session(&app);
        assert_eq!(list_sessions_page(st.clone(), 10, 0, None).unwrap().items.len(), 1);
        assert_eq!(list_sessions_page(st.clone(), 10, 0, Some(HistoryFilter { language: Some("en".into()), ..Default::default() })).unwrap().items.len(), 1);
        assert_eq!(session_segments(st.clone(), session, None, None).unwrap().len(), 2);
        assert_eq!(session_segments(st.clone(), session, Some(1), Some(0)).unwrap().len(), 1);
        assert!(!cancel_retranslate(st.clone(), session).unwrap());
        assert!(delete_segment(st.clone(), failed).is_ok());
        assert_eq!(delete_segments(st.clone(), vec![seg]).unwrap(), 1);
        let s2 = st.history.create_session("en", "zh-CN").unwrap();
        let s3 = st.history.create_session("en", "zh-CN").unwrap();
        assert_eq!(set_sessions_tags(st.clone(), vec![s2, s3], vec!["tag".into()]).unwrap(), 2);
        assert_eq!(st.history.session_segments(s2).unwrap().len(), 0);
        assert_eq!(set_session_tags(st.clone(), s2, vec!["x".into()]).unwrap(), vec!["x".to_string()]);
        assert_eq!(list_tags(st.clone()).unwrap(), vec!["tag".to_string(), "x".to_string()]);
        let seg2 = st.history.add_segment(s2, crate::domain::subtitle::NewSegment { ts_ms: 1_000, original: "abc", translated: Some("甲"), translated_secondary: None, detected_lang: None, target_lang: None, speaker: None, duration_ms: 100, latency_ms: 0, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        assert_eq!(replace_in_session(st.clone(), s2, "abc".into(), "xyz".into(), "both".into()).unwrap(), 1);
        assert_eq!(update_segment_speaker(st.clone(), seg2, Some("Bob".into())).unwrap().speaker.as_deref(), Some("Bob"));
        assert_eq!(rename_speaker(st.clone(), s2, "Bob".into(), "Carol".into()).unwrap(), 1);
        assert_eq!(rename_session(st.clone(), s2, Some("新标题".into())).unwrap(), ());
        assert_eq!(rename_session(st.clone(), s2, None).unwrap(), ());
        set_session_favorite(st.clone(), s2, true).unwrap();
        assert!(search_history(st.clone(), "abc".into(), None).unwrap().len() <= 1);
        assert!(search_history(st.clone(), "abc".into(), Some(HistoryFilter::default())).unwrap().len() <= 1);
        let bookmark = add_bookmark(st.clone(), s2, 500, "标记".into()).unwrap();
        assert_eq!(list_bookmarks(st.clone(), s2).unwrap().len(), 1);
        delete_bookmark(st.clone(), bookmark.id).unwrap();
        st.history.set_segment_embedding(seg2, &[1.0, 0.0]).unwrap();
        let vp = register_voiceprint(st.clone(), "Alice".into(), seg2).unwrap();
        assert_eq!(list_voiceprints(st.clone()).unwrap().len(), 1);
        delete_voiceprint(st.clone(), vp.id).unwrap();
        assert_eq!(glossary_candidates(st.clone(), Some(s2), Some(10)).unwrap().len(), 1);
        let merged = merge_sessions(st.clone(), vec![s2, s3], Some("合并".into())).unwrap();
        let merged_segments = st.history.session_segments(merged).unwrap();
        assert_eq!(merged_segments.len(), 1);
        let split = split_session(st.clone(), merged, merged_segments[0].id).unwrap();
        assert_eq!(st.history.session_segments(split).unwrap().len(), 1);
        let imported = import_subtitles(st.clone(), "srt".into(), "1\n00:00:01,000 --> 00:00:02,000\nHi\n".into()).unwrap();
        assert!(usage_stats(st.clone(), 30).unwrap().total_sessions >= 1);
        assert_eq!(session_diagnostics(st.clone(), imported).unwrap().segment_count, 1);
        assert_eq!(usage_report(st.clone(), 30).unwrap().days, 30);
        assert!(last_open_session(st.clone()).unwrap().is_some());
        while last_open_session(st.clone()).unwrap().is_some() { end_open_session(st.clone()).unwrap(); }
        assert!(last_open_session(st.clone()).unwrap().is_none());
        prune_history(st.clone()).unwrap();
        let translations = list_translation_memory(st.clone()).unwrap();
        assert!(translations.is_empty());
        assert!(delete_translation_memory(st.clone(), 9999).is_err());
        assert_eq!(clear_translation_memory(st.clone()).unwrap(), 0);
        delete_session(st.clone(), imported).unwrap();
        clear_history(st.clone()).unwrap();
        assert!(st.history.list_sessions().unwrap().is_empty());
        // update_segment 与内存记忆
        let (s4, seg4, _) = seed_session(&app);
        let updated = update_segment(st.clone(), seg4, Some(" hi ".into()), Some(" 嗨 ".into()), Some("  ".into()), Some(vec!["extra".into()])).unwrap();
        assert_eq!((updated.original.as_str(), updated.translated.as_deref(), updated.translated_secondary.clone(), updated.translated_extra), ("hi", Some("嗨"), None, vec!["extra".to_string()]));
        assert!(st.history.lookup_translation_memory("hi", "zh-CN").unwrap().is_some());
        let mut settings = st.settings.read().unwrap().clone(); settings.translation.memory_enabled = false;
        st.update_settings(|_| Ok(settings)).unwrap();
        update_segment(st.clone(), seg4, None, Some("再次".into()), None, None).unwrap();
        assert_eq!(st.history.lookup_translation_memory("hi", "zh-CN").unwrap().as_deref(), Some("嗨"));
        let _ = s4;
    }
    #[tokio::test]
    async fn async_commands_retranslate_summarize_and_export_payloads() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = test_app(&dir);
        let st = app.state::<AppState>();
        let (session, seg, _failed) = seed_session(&app);
        let mut settings = st.settings.read().unwrap().clone();
        settings.translation.enabled = false;
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        assert!(matches!(retranslate_segment(st.clone(), seg).await.unwrap_err(), AppError::Validation(_)));
        assert!(matches!(retranslate_segment(st.clone(), 9999).await.unwrap_err(), AppError::Validation(_)));
        assert!(matches!(retranslate_session(st.clone(), session, true).await.unwrap_err(), AppError::Validation(_)));
        assert_eq!(retranslate_segments(st.clone(), session, vec![], false).await.unwrap(), 0);
        settings.translation.enabled = true;
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        assert_eq!(retranslate_segments(st.clone(), session, vec![], false).await.unwrap(), 0);
        assert!(matches!(retranslate_segment(st.clone(), 9999).await.unwrap_err(), AppError::NotFound(_)));
        // summarize 错误路径与成功路径
        assert!(matches!(summarize_session(st.clone(), 9999).await.unwrap_err(), AppError::NotFound(_)));
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("POST")).and(wiremock::matchers::path("/v1/chat/completions"))
            .respond_with(wiremock::ResponseTemplate::new(200).set_body_json(serde_json::json!({"choices": [{"message": {"content": "{\"summary\":\"摘要内容\",\"actionItems\":[],\"keywords\":[]}"}}]}))).mount(&server).await;
        settings.translation.llm.base_url = format!("{}/v1", server.uri());
        settings.translation.llm.model = "test-model".into();
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        let result = summarize_session(st.clone(), session).await.unwrap();
        assert_eq!(result.summary, "摘要内容");
        assert_eq!(st.history.last_open_session().unwrap().and_then(|s| s.summary), Some("摘要内容".to_string()));
        // 导出 payload 辅助
        assert!(matches!(usage_report_export_payload(&st.history, 1.0, 2.0, "xml").unwrap_err(), AppError::Validation(_)));
        let (name, content, filter) = usage_report_export_payload(&st.history, 1.0, 2.0, " CSV ").unwrap();
        assert!(name.starts_with("shio-usage-") && name.ends_with(".csv") && content.starts_with("provider,") && filter.0 == "CSV");
        let (name, content, filter) = usage_report_export_payload(&st.history, 0.0, 0.0, "json").unwrap();
        assert!(name.ends_with(".json") && serde_json::from_str::<serde_json::Value>(&content).is_ok() && filter.0 == "JSON");
        assert!(matches!(export_session_payload(&st.history, session, "docx", None, None, None).unwrap_err(), AppError::Validation(_)));
        let (name, content, filter) = export_session_payload(&st.history, session, "srt", Some(ExportVariant::Bilingual), Some(0), Some(100_000)).unwrap();
        assert!(name == format!("shio-session-{session}.srt") && content.contains("hello") && filter.0 == "SubRip");
        let zip_path = dir.path().join("sessions.zip");
        export_sessions_to_path(&st.history, &[session], ExportFormat::Json, ExportVariant::Bilingual, &zip_path).unwrap();
        let mut archive = ZipArchive::new(File::open(&zip_path).unwrap()).unwrap();
        assert!(archive.by_name(&format!("session-{session}.json")).is_ok());
        assert!(matches!(export_sessions_to_path(&st.history, &[], ExportFormat::Json, ExportVariant::Bilingual, &zip_path).unwrap_err(), AppError::Validation(_)));
        assert!(export_sessions_to_path(&st.history, &[9999], ExportFormat::Json, ExportVariant::Bilingual, &zip_path).is_err());
        // 导出整库
        st.history.rename_session(session, Some("非法/名称:测试?")).unwrap();
        let library_path = dir.path().join("library.zip");
        export_library_to_path(&st.history, ExportFormat::Markdown, ExportVariant::Bilingual, &library_path).unwrap();
        let mut archive = ZipArchive::new(File::open(&library_path).unwrap()).unwrap();
        let manifest = read_zip_text(&mut archive, "manifest.json").unwrap().unwrap();
        let manifest: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        assert_eq!(manifest["version"].as_u64(), Some(1));
        let file_name = manifest["sessions"][0]["file"].as_str().unwrap();
        assert!(file_name.contains("session-") && file_name.ends_with(".md"));
        assert!(archive.by_name(file_name).is_ok());
        assert!(read_zip_text(&mut archive, "missing.json").unwrap().is_none());
        // 写 zip 失败时清理目标文件
        let bad_path = dir.path().join("missing-dir/out.zip");
        assert!(export_library_to_path(&st.history, ExportFormat::Markdown, ExportVariant::Bilingual, &bad_path).is_err());
        assert!(!bad_path.exists());
    }
    #[tokio::test]
    async fn backup_restore_roundtrip_encryption_and_failures() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = test_app(&dir);
        let st = app.state::<AppState>();
        let (session, _seg, _) = seed_session(&app);
        fs::create_dir_all(dir.path().join("audio")).unwrap();
        let wav = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00";
        fs::write(dir.path().join("audio").join(format!("session-{session}.wav")), wav).unwrap();
        let settings = st.settings.read().unwrap().clone();
        let store = MemorySecretStore::new();
        // 明文备份 + 恢复
        let plain_zip = dir.path().join("backup.zip");
        backup_data_to_path(&settings, &store, None, dir.path(), &plain_zip).unwrap();
        let mut archive = ZipArchive::new(File::open(&plain_zip).unwrap()).unwrap();
        assert!(read_zip_text(&mut archive, "manifest.json").unwrap().unwrap().contains("\"encrypted\": false"));
        assert!(read_zip_text(&mut archive, "settings.json").unwrap().unwrap().contains("\"history\""));
        let restore_dir = tempfile::tempdir().unwrap();
        restore_backup_from_path(restore_dir.path(), &plain_zip, None).unwrap();
        assert!(restore_dir.path().join("shio.db.restore").is_file());
        assert!(restore_dir.path().join("settings.json.restore").is_file());
        assert!(restore_dir.path().join("audio.restore").join(format!("session-{session}.wav")).is_file());
        let restored = SqliteHistoryStore::open(&restore_dir.path().join("shio.db.restore"), None).unwrap();
        assert_eq!(restored.list_sessions().unwrap().len(), 1);
        // 加密备份
        let enc_path = dir.path().join("backup.zip.enc");
        backup_data_to_path(&settings, &store, Some("  secret  "), dir.path(), &enc_path).unwrap();
        let raw = fs::read(&enc_path).unwrap();
        assert!(has_magic(&raw, &BACKUP_MAGIC));
        let restore_enc = tempfile::tempdir().unwrap();
        assert_eq!(restore_backup_from_path(restore_enc.path(), &enc_path, None).unwrap_err().code(), "backup.bad_passphrase");
        assert_eq!(restore_backup_from_path(restore_enc.path(), &enc_path, Some("wrong")).unwrap_err().code(), "backup.bad_passphrase");
        restore_backup_from_path(restore_enc.path(), &enc_path, Some("secret")).unwrap();
        assert!(restore_enc.path().join("shio.db.restore").is_file());
        // 失败路径：损坏的 zip、缺少 manifest、版本错误、缺创建时间、缺数据库、无效设置、无设置
        let bad_zip = dir.path().join("bad.zip"); fs::write(&bad_zip, b"not a zip").unwrap();
        assert!(matches!(restore_backup_from_path(restore_enc.path(), &bad_zip, None).unwrap_err(), AppError::Io(_)));
        let write_zip_case = |name: &str, files: &[(&str, &[u8])]| -> std::path::PathBuf {
            let path = dir.path().join(name);
            let owned: Vec<(String, Vec<u8>)> = files.iter().map(|(n, b)| (n.to_string(), b.to_vec())).collect();
            write_zip(&path, |zip| { for (n, b) in &owned { zip_file(zip, n, &mut b.as_slice())?; } Ok(()) }).unwrap();
            path
        };
        let extract_db = { let mut a = ZipArchive::new(File::open(&plain_zip).unwrap()).unwrap(); let mut out = Vec::new(); std::io::copy(&mut a.by_name("shio.db").unwrap(), &mut out).unwrap(); out };
        let no_manifest = write_zip_case("no-manifest.zip", &[("shio.db", &extract_db)]);
        assert!(restore_backup_from_path(restore_enc.path(), &no_manifest, None).unwrap_err().to_string().contains("缺少 manifest.json"));
        let bad_json = write_zip_case("bad-json.zip", &[("manifest.json", b"{bad")]);
        assert!(restore_backup_from_path(restore_enc.path(), &bad_json, None).is_err());
        let no_version = write_zip_case("no-version.zip", &[("manifest.json", br#"{"createdAt":"now"}"#)]);
        assert!(restore_backup_from_path(restore_enc.path(), &no_version, None).unwrap_err().to_string().contains("版本号"));
        let bad_version = write_zip_case("bad-version.zip", &[("manifest.json", br#"{"version":99,"createdAt":"now"}"#)]);
        assert!(restore_backup_from_path(restore_enc.path(), &bad_version, None).unwrap_err().to_string().contains("不支持的备份版本"));
        let no_created = write_zip_case("no-created.zip", &[("manifest.json", br#"{"version":1,"createdAt":"  "}"#)]);
        assert!(restore_backup_from_path(restore_enc.path(), &no_created, None).unwrap_err().to_string().contains("创建时间"));
        let no_db = write_zip_case("no-db.zip", &[("manifest.json", br#"{"version":1,"createdAt":"now"}"#)]);
        assert!(restore_backup_from_path(restore_enc.path(), &no_db, None).unwrap_err().to_string().contains("缺少 shio.db"));
        let invalid_db = write_zip_case("invalid-db.zip", &[("manifest.json", br#"{"version":1,"createdAt":"now"}"#), ("shio.db", b"not sqlite")]);
        assert!(restore_backup_from_path(restore_enc.path(), &invalid_db, None).is_err());
        let empty_db = { let p = dir.path().join("empty.db"); let _ = SqliteHistoryStore::open(&p, None).unwrap(); fs::read(&p).unwrap() };
        let invalid_settings = write_zip_case("invalid-settings.zip", &[("manifest.json", br#"{"version":1,"createdAt":"now"}"#), ("shio.db", &extract_db), ("settings.json", b"{bad")]);
        assert!(restore_backup_from_path(restore_enc.path(), &invalid_settings, None).is_err());
        let invalid_settings_values = write_zip_case("invalid-settings2.zip", &[("manifest.json", br#"{"version":1,"createdAt":"now"}"#), ("shio.db", &extract_db), ("settings.json", br#"{"overlay":{"opacity":9.0}}"#)]);
        assert!(restore_backup_from_path(restore_enc.path(), &invalid_settings_values, None).is_err());
        let no_settings = write_zip_case("no-settings.zip", &[("manifest.json", br#"{"version":1,"createdAt":"now"}"#), ("shio.db", &extract_db), ("audio/", b""), ("audio/sub/x.wav", b"x"), ("audio/y.txt", b"y"), ("other.wav", b"z"), ("audio/ok.WAV", b"ok")]);
        let restore_min = tempfile::tempdir().unwrap();
        restore_backup_from_path(restore_min.path(), &no_settings, None).unwrap();
        assert!(restore_min.path().join("settings.json.restore").is_file());
        assert!(restore_min.path().join("audio.restore").join("ok.WAV").is_file());
        assert!(!restore_min.path().join("audio.restore").join("y.txt").exists());
        let _ = empty_db;
        // 加密历史库备份：缺少密钥报错，有密钥成功
        let mut enc_settings = settings.clone(); enc_settings.history.encrypt = true;
        let empty_store = MemorySecretStore::new();
        assert!(matches!(backup_data_to_path(&enc_settings, &empty_store, None, dir.path(), &dir.path().join("x.zip")).unwrap_err(), AppError::Storage(_)));
        let key = secrets::generate_db_key();
        empty_store.set(secrets::ACCOUNT_DB_KEY, &key).unwrap();
        // 用明文数据库 + 声称加密的密钥导出会失败
        assert!(backup_data_to_path(&enc_settings, &empty_store, None, dir.path(), &dir.path().join("x.zip")).is_err());
        // 写入失败路径
        assert!(backup_data_to_path(&settings, &store, None, dir.path(), &dir.path().join("missing/out.zip")).is_err());
        // set_history_encryption 状态切换：模拟启用后重启再关闭
        let enc_dir = tempfile::tempdir().unwrap();
        let secrets_store = std::sync::Arc::new(MemorySecretStore::new());
        let sink: crate::pipeline::EventSink = std::sync::Arc::new(|_| {});
        let state1 = AppState::initialize_with_secrets(enc_dir.path().to_path_buf(), sink.clone(), secrets_store.clone()).unwrap();
        state1.history.create_session("en", "zh-CN").unwrap();
        assert!(!set_history_encryption_in_state(&state1, false).await.unwrap().history.encrypt);
        let saved = set_history_encryption_in_state(&state1, true).await.unwrap();
        assert!(saved.history.encrypt);
        assert!(secrets::db_key(secrets_store.as_ref()).unwrap().is_some());
        assert!(enc_dir.path().join("shio.db").is_file());
        drop(state1);
        let state2 = AppState::initialize_with_secrets(enc_dir.path().to_path_buf(), sink.clone(), secrets_store.clone()).unwrap();
        assert_eq!(state2.history.list_sessions().unwrap().len(), 1);
        let saved = set_history_encryption_in_state(&state2, false).await.unwrap();
        assert!(!saved.history.encrypt);
        drop(state2);
        let state3 = AppState::initialize_with_secrets(enc_dir.path().to_path_buf(), sink.clone(), secrets_store.clone()).unwrap();
        assert_eq!(state3.history.list_sessions().unwrap().len(), 1);
        drop(state3);
        // 启用后密钥缺失：关闭加密报错
        let state1 = AppState::initialize_with_secrets(enc_dir.path().to_path_buf(), sink.clone(), secrets_store.clone()).unwrap();
        set_history_encryption_in_state(&state1, true).await.unwrap();
        drop(state1);
        let state2 = AppState::initialize_with_secrets(enc_dir.path().to_path_buf(), sink, secrets_store.clone()).unwrap();
        secrets_store.delete(secrets::ACCOUNT_DB_KEY).unwrap();
        assert!(matches!(set_history_encryption_in_state(&state2, false).await.unwrap_err(), AppError::Storage(_)));
    }
}
