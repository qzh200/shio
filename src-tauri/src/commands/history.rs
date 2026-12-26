//! 历史记录命令：会话分页/搜索/重命名/删除/清空、多格式导出、统计诊断、清理、备份恢复与加密切换。
use crate::commands::settings::emit_changed;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use crate::domain::stats::{SessionDiagnostics, SessionPage, UsageStats};
use crate::domain::subtitle::{SessionSearchResult, SessionSummary, SubtitleSegment};
use crate::paths;
use crate::state::AppState;
use crate::storage::history_store::{export_database, open_connection, remove_database_files, validate_db_key, HistoryStore};
use crate::storage::secrets::{self, SecretStore};
use chrono::{Local, SecondsFormat};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};
const BACKUP_VERSION: u32 = 1;
const MISSING_DB_KEY: &str = "数据库密钥缺失，无法打开加密历史库";
#[tauri::command]
pub fn list_sessions_page(state: State<'_, AppState>, limit: u32, offset: u32) -> AppResult<SessionPage> {
    state.history.list_sessions_page(limit, offset)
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
    state.pipeline.retranslate_session(session_id, only_failed, &settings).await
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
pub fn search_history(state: State<'_, AppState>, query: String) -> AppResult<Vec<SessionSearchResult>> {
    state.history.search_sessions(&query)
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
    fn content(self, history: &dyn HistoryStore, session_id: i64) -> AppResult<String> {
        match self {
            Self::Markdown => history.session_markdown(session_id),
            Self::Srt => history.session_srt(session_id),
            Self::Vtt => history.session_vtt(session_id),
        }
    }
}
#[tauri::command]
pub async fn export_session(app: AppHandle, state: State<'_, AppState>, session_id: i64, format: String) -> AppResult<Option<String>> {
    let format = ExportFormat::parse(&format)?;
    let content = format.content(state.history.as_ref(), session_id)?;
    let file_name = format!("shio-session-{session_id}.{}", format.extension());
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, &file_name, &content, format.filter())).await.map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}
#[tauri::command]
pub async fn export_library(app: AppHandle, state: State<'_, AppState>, format: String) -> AppResult<Option<String>> {
    let format = ExportFormat::parse(&format)?;
    let history = state.history.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || export_library_blocking(&handle, history.as_ref(), format)).await.map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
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
pub async fn backup_data(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<String>> {
    let settings = state.settings.read().unwrap().clone();
    let store = state.secrets.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || backup_data_blocking(&handle, &settings, store.as_ref())).await.map_err(|err| AppError::Io(format!("备份任务异常终止：{err}")))?
}
#[tauri::command]
pub async fn restore_backup(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<String>> {
    let _ = &state;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || restore_backup_blocking(&handle)).await.map_err(|err| AppError::Io(format!("恢复任务异常终止：{err}")))?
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
            remove_database_files(&migrating);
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
fn write_zip_text(zip: &mut ZipWriter<File>, name: &str, content: &str) -> AppResult<()> {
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
fn export_library_blocking(app: &AppHandle, history: &dyn HistoryStore, format: ExportFormat) -> AppResult<Option<String>> {
    let picked = app.dialog().file().add_filter("ZIP", &["zip"]).set_file_name(format!("shio-library-{}.zip", timestamp_slug())).blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    let sessions = history.list_sessions()?;
    let mut entries = Vec::with_capacity(sessions.len());
    for session in &sessions {
        entries.push((library_entry_name(session, format.extension()), format.content(history, session.id)?));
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
fn backup_data_blocking(app: &AppHandle, settings: &Settings, store: &dyn SecretStore) -> AppResult<Option<String>> {
    let picked = app.dialog().file().add_filter("ZIP", &["zip"]).set_file_name(format!("shio-backup-{}.zip", timestamp_slug())).blocking_save_file();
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
        let _ = fs::remove_file(&temp_db);
        return Err(err);
    }
    let mut backup_settings = secrets::redact(settings);
    backup_settings.history.encrypt = false;
    let settings_json = serde_json::to_string_pretty(&backup_settings)?;
    let manifest = serde_json::json!({ "version": BACKUP_VERSION, "createdAt": now_rfc3339() });
    let audio_files = list_audio_files(&paths::audio_dir());
    let result = write_zip(&path, |zip| {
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
    let _ = fs::remove_file(&temp_db);
    result?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
fn read_zip_text(archive: &mut ZipArchive<File>, name: &str) -> AppResult<Option<String>> {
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
fn restore_backup_blocking(app: &AppHandle) -> AppResult<Option<String>> {
    let picked = app.dialog().file().add_filter("ZIP", &["zip"]).blocking_pick_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let zip_path = file_path.into_path().map_err(|err| AppError::Io(format!("打开路径无效：{err}")))?;
    let dir = paths::data_dir();
    fs::create_dir_all(&dir)?;
    let pending_db = dir.join("shio.db.restore");
    let pending_settings = dir.join("settings.json.restore");
    let pending_audio = dir.join("audio.restore");
    let temp_db = dir.join("shio.db.restore.tmp");
    let temp_settings = dir.join("settings.json.restore.tmp");
    let temp_audio = dir.join("audio.restore.tmp");
    if let Err(err) = prepare_restore(&zip_path, &pending_db, &pending_settings, &pending_audio, &temp_db, &temp_settings, &temp_audio) {
        for file in [&temp_db, &temp_settings, &pending_db, &pending_settings] {
            let _ = fs::remove_file(file);
        }
        let _ = fs::remove_dir_all(&temp_audio);
        let _ = fs::remove_dir_all(&pending_audio);
        return Err(err);
    }
    schedule_restart(app);
    Ok(Some(zip_path.to_string_lossy().into_owned()))
}
#[allow(clippy::too_many_arguments)]
fn prepare_restore(zip_path: &Path, pending_db: &Path, pending_settings: &Path, pending_audio: &Path, temp_db: &Path, temp_settings: &Path, temp_audio: &Path) -> AppResult<()> {
    let mut archive = ZipArchive::new(File::open(zip_path)?).map_err(zip_error)?;
    let manifest_text = read_zip_text(&mut archive, "manifest.json")?.ok_or_else(|| AppError::Validation("备份文件缺少 manifest.json".into()))?;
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
    let settings_json = match read_zip_text(&mut archive, "settings.json")? {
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
    remove_database_files(migrating);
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
        remove_database_files(migrating);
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

    #[test]
    fn export_format_parses_supported_names() {
        assert_eq!(ExportFormat::parse("md").unwrap(), ExportFormat::Markdown);
        assert_eq!(ExportFormat::parse("srt").unwrap(), ExportFormat::Srt);
        assert_eq!(ExportFormat::parse("vtt").unwrap(), ExportFormat::Vtt);
        assert_eq!(ExportFormat::Markdown.extension(), "md");
        assert_eq!(ExportFormat::Srt.extension(), "srt");
        assert_eq!(ExportFormat::Vtt.extension(), "vtt");
        assert_eq!(ExportFormat::Markdown.filter(), ("Markdown", &["md"][..]));
        assert_eq!(ExportFormat::Srt.filter(), ("SubRip", &["srt"][..]));
        assert_eq!(ExportFormat::Vtt.filter(), ("WebVTT", &["vtt"][..]));
        let err = ExportFormat::parse("txt").unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(validate_db_key(&"a".repeat(64)).is_ok());
        assert!(validate_db_key("not-hex").is_err());
        assert!(validate_db_key(&"z".repeat(64)).is_err());
        assert!(validate_db_key(&"a".repeat(63)).is_err());
    }
}
