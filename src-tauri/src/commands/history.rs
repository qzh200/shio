//! 历史记录命令：会话分页/搜索/重命名/删除/清空、多格式导出、统计、备份恢复、加密切换、
//! 段编辑、译文记忆与重译控制。
use crate::commands::settings::emit_changed;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use crate::domain::stats::{ExportVariant, SessionPage, TranslationMemoryEntry, UsageStats};
use crate::domain::subtitle::{SessionSearchResult, SessionSummary, SubtitleSegment};
use crate::paths;
use crate::state::AppState;
use crate::storage::backup::{decrypt_with_passphrase, encrypt_with_passphrase, has_magic, BACKUP_MAGIC};
use crate::storage::history_store::{db_sidecar, export_database, format_live_subtitles, open_connection, remove_database_files, validate_db_key, ExportFormat, SqliteHistoryStore};
use crate::storage::secrets::{self, SecretStore};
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
type ExportFilter = (&'static str, &'static [&'static str]);
type TextExportPayload = (String, String, ExportFilter);

/// 生成带 `State<AppState>` 注入的直通命令；参数名/类型与前端调用保持一致。
macro_rules! history_cmd {
    ($name:ident($($arg:ident : $ty:ty),*) -> $ret:ty => |$state:ident| $body:expr) => {
        #[tauri::command]
        pub fn $name(state: State<'_, AppState>, $($arg: $ty),*) -> $ret { let $state = state.inner(); $body }
    };
}

history_cmd!(list_sessions_page(limit: u32, offset: u32, favorite_only: Option<bool>) -> AppResult<SessionPage> => |s| s.history.list_sessions_page(limit, offset, favorite_only));
history_cmd!(session_segments(session_id: i64, limit: Option<u32>, offset: Option<u32>) -> AppResult<Vec<SubtitleSegment>> => |s| match limit {
    Some(limit) => s.history.session_segments_page(session_id, limit, offset.unwrap_or(0)),
    None => s.history.session_segments(session_id),
});
history_cmd!(cancel_retranslate(session_id: i64) -> AppResult<bool> => |s| Ok(s.pipeline.cancel_retranslate(session_id)));
history_cmd!(delete_sessions(ids: Vec<i64>) -> AppResult<u32> => |s| s.history.delete_sessions(&ids));
history_cmd!(delete_segments(ids: Vec<i64>) -> AppResult<u32> => |s| s.history.delete_segments(&ids));
history_cmd!(list_translation_memory() -> AppResult<Vec<TranslationMemoryEntry>> => |s| s.history.list_translation_memory());
history_cmd!(delete_translation_memory(id: i64) -> AppResult<()> => |s| s.history.delete_translation_memory(id));
history_cmd!(clear_translation_memory() -> AppResult<u32> => |s| s.history.clear_translation_memory());
history_cmd!(delete_session(session_id: i64) -> AppResult<()> => |s| s.history.delete_session(session_id));
history_cmd!(clear_history() -> AppResult<()> => |s| s.history.clear_all());
history_cmd!(search_history(query: String) -> AppResult<Vec<SessionSearchResult>> => |s| s.history.search_sessions(&query));
history_cmd!(rename_session(session_id: i64, title: Option<String>) -> AppResult<()> => |s| s.history.rename_session(session_id, title.as_deref()));
history_cmd!(set_session_favorite(session_id: i64, favorite: bool) -> AppResult<()> => |s| s.history.set_session_favorite(session_id, favorite));
history_cmd!(delete_segment(segment_id: i64) -> AppResult<()> => |s| s.history.delete_segment(segment_id));
history_cmd!(usage_stats(days: u32) -> AppResult<UsageStats> => |s| s.history.usage_stats(days));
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
    let entries = ids.iter().map(|id| Ok((format!("session-{id}.{}", format.extension()), history.session_export(*id, format, variant)?))).collect::<AppResult<Vec<_>>>()?;
    if entries.is_empty() { return Err(AppError::Validation("没有可导出的会话".into())); }
    write_zip(path, |zip| { for (name, content) in &entries { write_zip_text(zip, name, content)?; } Ok(()) })
}
fn export_sessions_blocking(app: &AppHandle, history: &SqliteHistoryStore, ids: &[i64], format: ExportFormat, variant: ExportVariant) -> AppResult<Option<String>> {
    let Some(path) = pick_save(app, ("ZIP", &["zip"]), format!("shio-sessions-{}.zip", timestamp_slug()))? else { return Ok(None) };
    export_sessions_to_path(history, ids, format, variant, &path)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
pub(crate) fn export_session_payload(history: &SqliteHistoryStore, session_id: i64, format: &str, variant: Option<ExportVariant>) -> AppResult<TextExportPayload> {
    let (format, variant) = (ExportFormat::parse(format)?, variant.unwrap_or_default());
    let content = history.session_export(session_id, format, variant)?;
    Ok((format!("shio-session-{session_id}.{}", format.extension()), content, format.filter()))
}
#[tauri::command]
pub async fn export_session(app: AppHandle, state: State<'_, AppState>, session_id: i64, format: String, variant: Option<ExportVariant>) -> AppResult<Option<String>> {
    let (file_name, content, filter) = export_session_payload(&state.history, session_id, &format, variant)?;
    tauri::async_runtime::spawn_blocking(move || save_text_with_dialog(&app, &file_name, &content, filter)).await.map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}
#[tauri::command]
pub async fn export_live_subtitles(app: AppHandle, started_at_ms: i64, segments: Vec<SubtitleSegment>, format: String) -> AppResult<Option<String>> {
    if segments.is_empty() { return Err(AppError::Validation("没有可导出的字幕".into())); }
    let format = ExportFormat::parse(&format)?;
    let name = format!("shio-live-{}.{}", timestamp_slug(), format.extension());
    tauri::async_runtime::spawn_blocking(move || {
        let content = format_live_subtitles(started_at_ms, &segments, format)?;
        save_text_with_dialog(&app, &name, &content, format.filter())
    }).await.map_err(|err| AppError::Io(format!("导出任务异常终止：{err}")))?
}
#[tauri::command]
pub async fn retry_live_segments(state: State<'_, AppState>, session_id: i64, segment_ids: Option<Vec<i64>>, segments: Option<Vec<SubtitleSegment>>) -> AppResult<Vec<SubtitleSegment>> {
    state.pipeline.retry_live_segments(session_id, segment_ids, segments).await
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
    #[test]
    fn export_format_crypto_and_secure_remove() {
        assert_eq!((ExportFormat::parse(" SRT ").unwrap(), ExportFormat::Srt.extension(), ExportFormat::Srt.filter(), ExportFormat::parse("vtt").is_err(), ExportFormat::parse("ass").is_err(), ExportFormat::parse("json").is_err(), validate_db_key(&"a".repeat(64)).is_ok(), validate_db_key("not-hex").is_err()), (ExportFormat::Srt, "srt", ("SubRip", &["srt"][..]), true, true, true, true, true));
        let plaintext = b"PK\x03\x04fake zip";
        let encrypted = encrypt_with_passphrase(&BACKUP_MAGIC, "backup-pass", plaintext).unwrap();
        assert!(has_magic(&encrypted, &BACKUP_MAGIC) && !has_magic(plaintext, &BACKUP_MAGIC) && decrypt_with_passphrase(&BACKUP_MAGIC, "backup-pass", &encrypted, "backup.bad_passphrase", "备份口令错误或文件已损坏").unwrap() == plaintext && decrypt_with_passphrase(&BACKUP_MAGIC, "wrong", &encrypted, "backup.bad_passphrase", "备份口令错误或文件已损坏").unwrap_err().code() == "backup.bad_passphrase");
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("secret.db"), b"secret").unwrap();
        fs::write(dir.path().join("secret.db-wal"), b"wal").unwrap();
        secure_remove_database(&dir.path().join("secret.db"));
        assert!(!dir.path().join("secret.db").exists() && !dir.path().join("secret.db-wal").exists());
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
        let seg = st.history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 1_000, original: "hello", translated: Some("你好"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        let failed = st.history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 2_000, original: "world", translated: None, translated_secondary: None, detected_lang: Some("en"), target_lang: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        (session, seg, failed)
    }
    #[test]
    fn state_commands_cover_history_crud() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = test_app(&dir);
        let st = app.state::<AppState>();
        let (session, seg, failed) = seed_session(&app);
        assert_eq!(list_sessions_page(st.clone(), 10, 0, None).unwrap().items.len(), 1);
        assert_eq!(list_sessions_page(st.clone(), 10, 0, Some(true)).unwrap().total, 0);
        assert_eq!(session_segments(st.clone(), session, None, None).unwrap().len(), 2);
        assert_eq!(session_segments(st.clone(), session, Some(1), Some(0)).unwrap().len(), 1);
        assert!(!cancel_retranslate(st.clone(), session).unwrap());
        assert!(delete_segment(st.clone(), failed).is_ok());
        assert_eq!(delete_segments(st.clone(), vec![seg]).unwrap(), 1);
        assert_eq!(delete_sessions(st.clone(), vec![]).unwrap(), 0);
        let s2 = st.history.create_session("en", "zh-CN").unwrap();
        let s3 = st.history.create_session("en", "zh-CN").unwrap();
        assert_eq!(st.history.session_segments(s2).unwrap().len(), 0);
        let seg2 = st.history.add_segment(s2, crate::domain::subtitle::NewSegment { ts_ms: 1_000, original: "abc", translated: Some("甲"), translated_secondary: None, detected_lang: None, target_lang: None, duration_ms: 100, latency_ms: 0, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        assert_eq!(rename_session(st.clone(), s2, Some("新标题".into())).unwrap(), ());
        assert_eq!(rename_session(st.clone(), s2, None).unwrap(), ());
        set_session_favorite(st.clone(), s2, true).unwrap();
        assert_eq!(list_sessions_page(st.clone(), 10, 0, Some(true)).unwrap().items.iter().map(|s| s.id).collect::<Vec<_>>(), vec![s2]);
        assert!(search_history(st.clone(), "abc".into()).unwrap().len() <= 1);
        assert!(usage_stats(st.clone(), 30).unwrap().total_sessions >= 1);
        assert!(last_open_session(st.clone()).unwrap().is_some());
        while last_open_session(st.clone()).unwrap().is_some() { end_open_session(st.clone()).unwrap(); }
        assert!(last_open_session(st.clone()).unwrap().is_none());
        let translations = list_translation_memory(st.clone()).unwrap();
        assert!(translations.is_empty());
        assert!(delete_translation_memory(st.clone(), 9999).is_err());
        assert_eq!(clear_translation_memory(st.clone()).unwrap(), 0);
        delete_session(st.clone(), s3).unwrap();
        clear_history(st.clone()).unwrap();
        assert!(st.history.list_sessions().unwrap().is_empty());
        // update_segment 与内存记忆
        let (_s4, seg4, _) = seed_session(&app);
        let updated = update_segment(st.clone(), seg4, Some(" hi ".into()), Some(" 嗨 ".into()), Some("  ".into()), Some(vec!["extra".into()])).unwrap();
        assert_eq!((updated.original.as_str(), updated.translated.as_deref(), updated.translated_secondary.clone(), updated.translated_extra), ("hi", Some("嗨"), None, vec!["extra".to_string()]));
        assert!(st.history.lookup_translation_memory("hi", "zh-CN").unwrap().is_some());
        let mut settings = st.settings.read().unwrap().clone(); settings.translation.memory_enabled = false;
        st.update_settings(|_| Ok(settings)).unwrap();
        update_segment(st.clone(), seg4, None, Some("再次".into()), None, None).unwrap();
        assert_eq!(st.history.lookup_translation_memory("hi", "zh-CN").unwrap().as_deref(), Some("嗨"));
        let _ = seg2;
    }
    #[tokio::test]
    async fn async_commands_retranslate_and_export_payloads() {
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
        // 导出 payload 辅助
        assert!(matches!(export_session_payload(&st.history, session, "docx", None).unwrap_err(), AppError::Validation(_)));
        assert!(matches!(export_session_payload(&st.history, session, "vtt", None).unwrap_err(), AppError::Validation(_)));
        let (name, content, filter) = export_session_payload(&st.history, session, "srt", Some(ExportVariant::Bilingual)).unwrap();
        assert!(name == format!("shio-session-{session}.srt") && content.contains("hello") && filter.0 == "SubRip");
        let (name, content, filter) = export_session_payload(&st.history, session, " md ", Some(ExportVariant::Translated)).unwrap();
        assert!(name.ends_with(".md") && content.contains("# 翻译记录") && filter.0 == "Markdown");
        let (name, content, _) = export_session_payload(&st.history, session, "txt", None).unwrap();
        assert!(name.ends_with(".txt") && content.contains("hello"));
        let zip_path = dir.path().join("sessions.zip");
        export_sessions_to_path(&st.history, &[session], ExportFormat::Markdown, ExportVariant::Bilingual, &zip_path).unwrap();
        let mut archive = ZipArchive::new(File::open(&zip_path).unwrap()).unwrap();
        assert!(archive.by_name(&format!("session-{session}.md")).is_ok());
        assert!(matches!(export_sessions_to_path(&st.history, &[], ExportFormat::Markdown, ExportVariant::Bilingual, &zip_path).unwrap_err(), AppError::Validation(_)));
        assert!(export_sessions_to_path(&st.history, &[9999], ExportFormat::Markdown, ExportVariant::Bilingual, &zip_path).is_err());
        // 写 zip 失败时清理目标文件
        let bad_path = dir.path().join("missing-dir/out.zip");
        assert!(export_sessions_to_path(&st.history, &[session], ExportFormat::Markdown, ExportVariant::Bilingual, &bad_path).is_err());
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
