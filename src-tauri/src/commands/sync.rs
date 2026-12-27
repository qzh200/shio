//! 加密同步命令：导出/导入加密同步包、设置同步口令、按配置目录立即同步。
use crate::domain::error::{AppError, AppResult};
use crate::domain::stats::SyncResult;
use crate::providers::expand_tilde;
use crate::state::AppState;
use crate::storage::history_store::SqliteHistoryStore;
use crate::storage::secrets::{self, SecretStore};
use crate::storage::sync::{decode_sync_bundle, encode_sync_bundle, merge_bundles, SyncBundle, SYNC_FILE_NAME};
use chrono::Local;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
fn validate_passphrase(passphrase: &str) -> AppResult<&str> {
    let trimmed = passphrase.trim();
    if trimmed.is_empty() { return Err(AppError::Validation("同步口令不能为空".into())); }
    Ok(trimmed)
}
fn count_u32(count: usize) -> u32 { u32::try_from(count).unwrap_or(u32::MAX) }
#[tauri::command]
pub async fn sync_export(app: AppHandle, state: State<'_, AppState>, passphrase: String) -> AppResult<Option<SyncResult>> {
    let (passphrase, secrets) = (validate_passphrase(&passphrase)?.to_string(), state.secrets.clone());
    if !secrets.available() { return Err(AppError::coded("keyring.unavailable", "系统凭据库不可用，无法保存同步口令")); }
    let bundle = state.history.sync_bundle()?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || sync_export_blocking(&handle, &bundle, &passphrase, secrets.as_ref()))
        .await.map_err(|err| AppError::Io(format!("同步导出任务异常终止：{err}")))?
}
fn sync_export_blocking(app: &AppHandle, bundle: &SyncBundle, passphrase: &str, secrets: &dyn SecretStore) -> AppResult<Option<SyncResult>> {
    let file_name = format!("shio-sync-{}.enc", Local::now().format("%Y%m%d-%H%M%S"));
    let picked = app.dialog().file().add_filter("Shio Sync", &["enc"]).set_file_name(file_name).blocking_save_file();
    let Some(file_path) = picked else { return Ok(None) };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    fs::write(&path, encode_sync_bundle(bundle, passphrase)?)?;
    secrets::set_sync_passphrase(secrets, Some(passphrase))?;
    Ok(Some(SyncResult { imported_sessions: 0, skipped_sessions: 0, imported_segments: 0, exported_sessions: count_u32(bundle.sessions.len()), path: path.to_string_lossy().into_owned(), ..Default::default() }))
}
#[tauri::command]
pub async fn sync_import(app: AppHandle, state: State<'_, AppState>, passphrase: String) -> AppResult<Option<SyncResult>> {
    let (passphrase, history, secrets, handle) = (validate_passphrase(&passphrase)?.to_string(), state.history.clone(), state.secrets.clone(), app.clone());
    let state_ref: &AppState = state.inner();
    let result = tauri::async_runtime::spawn_blocking(move || sync_import_blocking(&handle, history.as_ref(), &passphrase, secrets.as_ref()))
        .await.map_err(|err| AppError::Io(format!("同步导入任务异常终止：{err}")))??;
    if let Some(value) = &result { *state_ref.last_sync.lock().unwrap() = Some(value.clone()); }
    Ok(result)
}
fn sync_import_blocking(app: &AppHandle, history: &SqliteHistoryStore, passphrase: &str, secrets: &dyn SecretStore) -> AppResult<Option<SyncResult>> {
    let picked = app.dialog().file().add_filter("Shio Sync", &["enc"]).blocking_pick_file();
    let Some(file_path) = picked else { return Ok(None) };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("打开路径无效：{err}")))?;
    let remote = decode_sync_bundle(passphrase, &fs::read(&path)?)?;
    let mut result = history.sync_apply(&remote)?;
    result.exported_sessions = count_u32(remote.sessions.len()); result.path = path.to_string_lossy().into_owned();
    if let Err(err) = secrets::set_sync_passphrase(secrets, Some(passphrase)) { log::warn!("保存同步口令失败：{err}"); }
    Ok(Some(result))
}
#[tauri::command]
pub fn set_sync_passphrase(state: State<'_, AppState>, passphrase: Option<String>) -> AppResult<()> {
    match passphrase.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => {
            if !state.secrets.available() { return Err(AppError::coded("keyring.unavailable", "系统凭据库不可用，无法保存同步口令")); }
            secrets::set_sync_passphrase(state.secrets.as_ref(), Some(value))
        }
        None => secrets::set_sync_passphrase(state.secrets.as_ref(), None),
    }
}
#[tauri::command]
pub fn sync_status(state: State<'_, AppState>) -> Option<SyncResult> { state.last_sync.lock().unwrap().clone() }
#[tauri::command]
pub async fn sync_now(state: State<'_, AppState>) -> AppResult<SyncResult> {
    let (enabled, dir_raw) = { let s = state.settings.read().unwrap(); (s.sync.enabled, s.sync.dir.clone()) };
    if !enabled { return Err(AppError::coded("sync.disabled", "同步未启用，请先在设置中开启同步")); }
    let dir_trimmed = dir_raw.trim();
    if dir_trimmed.is_empty() { return Err(AppError::coded("sync.dir_missing", "尚未配置同步目录，请先在设置中选择同步目录")); }
    let passphrase = secrets::sync_passphrase(state.secrets.as_ref())?.ok_or_else(|| AppError::coded("sync.passphrase_missing", "尚未设置同步口令，请先导出或导入一次同步文件"))?;
    let (dir, history, state_ref) = (expand_tilde(dir_trimmed), state.history.clone(), state.inner());
    let result = tauri::async_runtime::spawn_blocking(move || sync_now_blocking(history.as_ref(), &dir, &passphrase))
        .await.map_err(|err| AppError::Io(format!("同步任务异常终止：{err}")))??;
    *state_ref.last_sync.lock().unwrap() = Some(result.clone());
    Ok(result)
}
pub fn spawn_auto_sync(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("shio-auto-sync".into()).spawn(move || loop {
        if let Some(state) = app.try_state::<AppState>() {
            let (enabled, interval_min, dir_raw) = { let s = state.settings.read().unwrap(); (s.sync.enabled, s.sync.auto_sync_interval_min, s.sync.dir.clone()) };
            let dir_trimmed = dir_raw.trim();
            if enabled && interval_min > 0 && !dir_trimmed.is_empty() {
                let interval = Duration::from_secs(u64::from(interval_min) * 60);
                let due = { let mut anchor = state.auto_sync_anchor.lock().unwrap(); match *anchor { Some(last) if last.elapsed() < interval => false, _ => { *anchor = Some(Instant::now()); true } } };
                if due {
                    match secrets::sync_passphrase(state.secrets.as_ref()) {
                        Ok(Some(passphrase)) => match sync_now_blocking(state.history.as_ref(), &expand_tilde(dir_trimmed), &passphrase) {
                            Ok(result) => { log::info!("自动同步完成：导入 {} 个会话，合并 {} 个片段，冲突 {} 个", result.imported_sessions, result.merged_segments, result.conflicts.len()); *state.last_sync.lock().unwrap() = Some(result); }
                            Err(err) => log::warn!("自动同步失败：{err}"),
                        },
                        Ok(None) => {}
                        Err(err) => log::warn!("读取同步口令失败：{err}"),
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_secs(30));
    });
    if let Err(err) = spawned { log::warn!("启动自动同步线程失败：{err}"); }
}
fn merge_bundles_with_segments(local: &SyncBundle, remote: &SyncBundle) -> SyncBundle {
    let mut merged = merge_bundles(local, remote);
    for session in &mut merged.sessions {
        let sync_id = session.sync_id.trim();
        let Some(remote_session) = remote.sessions.iter().find(|candidate| candidate.sync_id.trim() == sync_id) else { continue };
        if sync_id.is_empty() { continue; }
        for segment in &remote_session.segments {
            if !session.segments.iter().any(|existing| existing.ts_ms == segment.ts_ms && existing.original == segment.original) { session.segments.push(segment.clone()); }
        }
    }
    merged
}
fn sync_now_blocking(history: &SqliteHistoryStore, dir: &Path, passphrase: &str) -> AppResult<SyncResult> {
    fs::create_dir_all(dir)?;
    let file_path = dir.join(SYNC_FILE_NAME);
    let local = history.sync_bundle()?;
    let remote = if file_path.is_file() { decode_sync_bundle(passphrase, &fs::read(&file_path)?)? } else { SyncBundle::default() };
    let union = merge_bundles_with_segments(&local, &remote);
    let temp_path = dir.join(format!("{SYNC_FILE_NAME}.tmp"));
    fs::write(&temp_path, encode_sync_bundle(&union, passphrase)?)?;
    fs::rename(&temp_path, &file_path)?;
    let mut result = history.sync_apply(&union)?;
    result.exported_sessions = count_u32(union.sessions.len()); result.path = file_path.to_string_lossy().into_owned();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::subtitle::NewSegment;
    use crate::storage::sync::encode_sync_bundle;
    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore { SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap() }
    fn seg(ts_ms: i64, original: &'static str) -> NewSegment<'static> { NewSegment { ts_ms, original, translated: Some("译文"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 } }
    fn add_session(store: &SqliteHistoryStore, original: &'static str) -> i64 { let session = store.create_session("en", "zh-CN").unwrap(); store.add_segment(session, seg(1_000, original)).unwrap(); session }
    #[test]
    fn sync_now_union_import_conflict_merge_and_validation() {
        assert!(validate_passphrase("   ").is_err() && validate_passphrase("  secret  ").unwrap() == "secret"); let dir = tempfile::tempdir().unwrap(); let (sync_dir, second_dir) = (dir.path().join("sync"), dir.path().join("sync-b"));
        let (a_dir, b_dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()); let (store_a, store_b) = (open_store(&a_dir), open_store(&b_dir));
        let session_a = add_session(&store_a, "from device a"); add_session(&store_b, "from device b");
        let first = sync_now_blocking(&store_a, &sync_dir, "sync-pass").unwrap(); assert_eq!((first.exported_sessions, first.imported_sessions, first.skipped_sessions), (1, 0, 1));
        fs::create_dir_all(&second_dir).unwrap(); fs::copy(sync_dir.join(SYNC_FILE_NAME), second_dir.join(SYNC_FILE_NAME)).unwrap();
        let second = sync_now_blocking(&store_b, &second_dir, "sync-pass").unwrap(); assert_eq!((second.imported_sessions, second.skipped_sessions, second.exported_sessions), (1, 1, 2));
        let sessions = store_b.list_sessions().unwrap(); let previews: Vec<&str> = sessions.iter().map(|s| s.preview.as_deref().unwrap_or("")).collect(); assert!(previews.contains(&"from device a") && previews.contains(&"from device b"));
        let session_b = sessions.iter().find(|s| s.preview.as_deref() == Some("from device a")).unwrap().id; assert_eq!(sync_now_blocking(&store_b, &second_dir, "sync-pass").unwrap().imported_sessions, 0); assert_eq!(sync_now_blocking(&store_b, &second_dir, "wrong-pass").unwrap_err().code(), "sync.bad_passphrase");
        let sync_id_a = store_a.sync_bundle().unwrap().sessions.into_iter().find(|s| s.segments.iter().any(|seg| seg.original == "from device a")).unwrap().sync_id;
        store_a.add_segment(session_a, seg(2_000, "shared extra")).unwrap(); sync_now_blocking(&store_a, &sync_dir, "sync-pass").unwrap(); fs::copy(sync_dir.join(SYNC_FILE_NAME), second_dir.join(SYNC_FILE_NAME)).unwrap();
        let merged = sync_now_blocking(&store_b, &second_dir, "sync-pass").unwrap(); let conflict = merged.conflicts.iter().find(|c| c.sync_id == sync_id_a).expect("已有同 sync_id 会话应记录冲突");
        assert_eq!((conflict.local_segments, conflict.remote_segments, conflict.merged_segments, merged.merged_segments >= 1), (1, 2, 1, true));
        let segments = store_b.session_segments(session_b).unwrap(); assert!(segments.len() == 2 && segments.iter().any(|segment| segment.original == "shared extra"));
        assert!(matches!(decode_sync_bundle("pass", b"not-sync").unwrap_err(), AppError::Validation(_)) && matches!(decode_sync_bundle("pass", &encode_sync_bundle(&SyncBundle { version: 99, ..Default::default() }, "pass").unwrap()).unwrap_err(), AppError::Validation(_)));
    }
}
