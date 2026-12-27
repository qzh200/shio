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
pub(crate) fn sync_export_to_path(bundle: &SyncBundle, passphrase: &str, secrets: &dyn SecretStore, path: &Path) -> AppResult<SyncResult> {
    fs::write(path, encode_sync_bundle(bundle, passphrase)?)?;
    secrets::set_sync_passphrase(secrets, Some(passphrase))?;
    Ok(SyncResult { imported_sessions: 0, skipped_sessions: 0, imported_segments: 0, exported_sessions: count_u32(bundle.sessions.len()), path: path.to_string_lossy().into_owned(), ..Default::default() })
}
fn sync_export_blocking(app: &AppHandle, bundle: &SyncBundle, passphrase: &str, secrets: &dyn SecretStore) -> AppResult<Option<SyncResult>> {
    let file_name = format!("shio-sync-{}.enc", Local::now().format("%Y%m%d-%H%M%S"));
    let picked = app.dialog().file().add_filter("Shio Sync", &["enc"]).set_file_name(file_name).blocking_save_file();
    let Some(file_path) = picked else { return Ok(None) };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    Ok(Some(sync_export_to_path(bundle, passphrase, secrets, &path)?))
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
pub(crate) fn sync_import_from_path(history: &SqliteHistoryStore, passphrase: &str, secrets: &dyn SecretStore, path: &Path) -> AppResult<SyncResult> {
    let remote = decode_sync_bundle(passphrase, &fs::read(path)?)?;
    let mut result = history.sync_apply(&remote)?;
    result.exported_sessions = count_u32(remote.sessions.len()); result.path = path.to_string_lossy().into_owned();
    if let Err(err) = secrets::set_sync_passphrase(secrets, Some(passphrase)) { log::warn!("保存同步口令失败：{err}"); }
    Ok(result)
}
fn sync_import_blocking(app: &AppHandle, history: &SqliteHistoryStore, passphrase: &str, secrets: &dyn SecretStore) -> AppResult<Option<SyncResult>> {
    let picked = app.dialog().file().add_filter("Shio Sync", &["enc"]).blocking_pick_file();
    let Some(file_path) = picked else { return Ok(None) };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("打开路径无效：{err}")))?;
    Ok(Some(sync_import_from_path(history, passphrase, secrets, &path)?))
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
pub(crate) fn auto_sync_tick(state: &AppState) {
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
pub fn spawn_auto_sync<R: tauri::Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("shio-auto-sync".into()).spawn(move || loop {
        if let Some(state) = app.try_state::<AppState>() { auto_sync_tick(&state); }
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

    use crate::storage::secrets::MemorySecretStore;
    use std::sync::Arc;
    use tauri::Manager;
    #[tokio::test]
    async fn state_commands_passphrase_status_and_now_validation() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::state::AppState::initialize(dir.path().to_path_buf(), Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app(); app.manage(state);
        let st = app.state::<AppState>();
        assert_eq!(sync_status(st.clone()), None);
        set_sync_passphrase(st.clone(), Some("  pass  ".into())).unwrap();
        assert_eq!(secrets::sync_passphrase(st.secrets.as_ref()).unwrap().as_deref(), Some("pass"));
        set_sync_passphrase(st.clone(), Some("   ".into())).unwrap();
        assert_eq!(secrets::sync_passphrase(st.secrets.as_ref()).unwrap(), None);
        set_sync_passphrase(st.clone(), None).unwrap();
        assert_eq!(sync_now(st.clone()).await.unwrap_err().code(), "sync.disabled");
        let mut settings = st.settings.read().unwrap().clone(); settings.sync.dir = dir.path().join("sync-dir").to_string_lossy().into_owned();
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        assert_eq!(sync_now(st.clone()).await.unwrap_err().code(), "sync.disabled");
        settings.sync.enabled = true;
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        assert_eq!(sync_now(st.clone()).await.unwrap_err().code(), "sync.passphrase_missing");
        secrets::set_sync_passphrase(st.secrets.as_ref(), Some("pass")).unwrap();
        let result = sync_now(st.clone()).await.unwrap();
        assert!(result.path.ends_with(SYNC_FILE_NAME));
        assert_eq!(sync_status(st.clone()).unwrap().path, result.path);
        assert_eq!(sync_now(st.clone()).await.unwrap().imported_sessions, 0);
    }
    #[test]
    fn export_import_helpers_auto_sync_tick_and_merge_edge_cases() {
        let dir = tempfile::tempdir().unwrap();
        let store_a = open_store(&dir);
        let session = add_session(&store_a, "exported");
        let secrets_store = MemorySecretStore::new();
        let bundle = store_a.sync_bundle().unwrap();
        let out = dir.path().join("sync-export.enc");
        let exported = sync_export_to_path(&bundle, "pass", &secrets_store, &out).unwrap();
        assert_eq!((exported.exported_sessions, exported.path.as_str()), (1, out.to_string_lossy().as_ref()));
        assert_eq!(secrets::sync_passphrase(&secrets_store).unwrap().as_deref(), Some("pass"));
        let other_dir = tempfile::tempdir().unwrap();
        let store_b = open_store(&other_dir);
        let imported = sync_import_from_path(&store_b, "pass", &secrets_store, &out).unwrap();
        assert_eq!((imported.imported_sessions, imported.exported_sessions), (1, 1));
        assert_eq!(sync_import_from_path(&store_b, "wrong", &secrets_store, &out).unwrap_err().code(), "sync.bad_passphrase");
        assert!(sync_import_from_path(&store_b, "pass", &secrets_store, &dir.path().join("missing.enc")).is_err());
        let _ = session;
        // 自动同步 tick：关闭、无间隔、无目录、已到期、间隔内跳过、无口令、错误口令、口令读取失败
        let state = crate::state::AppState::initialize(other_dir.path().to_path_buf(), Arc::new(|_| {})).unwrap();
        auto_sync_tick(&state);
        let mut settings = state.settings.read().unwrap().clone();
        settings.sync.enabled = true; settings.sync.auto_sync_interval_min = 5; settings.sync.dir = dir.path().join("auto").to_string_lossy().into_owned();
        state.update_settings(|_| Ok(settings.clone())).unwrap();
        auto_sync_tick(&state);
        assert!(state.last_sync.lock().unwrap().is_none());
        secrets::set_sync_passphrase(state.secrets.as_ref(), Some("pass")).unwrap();
        *state.auto_sync_anchor.lock().unwrap() = None;
        auto_sync_tick(&state);
        assert!(state.last_sync.lock().unwrap().is_some());
        assert!(dir.path().join("auto").join(SYNC_FILE_NAME).is_file());
        *state.last_sync.lock().unwrap() = None;
        auto_sync_tick(&state);
        assert!(state.last_sync.lock().unwrap().is_none());
        *state.auto_sync_anchor.lock().unwrap() = None;
        settings.sync.dir = dir.path().join("bad-pass").to_string_lossy().into_owned();
        state.update_settings(|_| Ok(settings.clone())).unwrap();
        secrets::set_sync_passphrase(state.secrets.as_ref(), Some("wrong")).unwrap();
        std::fs::create_dir_all(dir.path().join("bad-pass")).unwrap();
        std::fs::copy(&out, dir.path().join("bad-pass").join(SYNC_FILE_NAME)).unwrap();
        auto_sync_tick(&state);
        // 读取口令失败：自定义不可用凭据库
        struct BrokenStore;
        impl SecretStore for BrokenStore { fn get(&self, _: &str) -> AppResult<Option<String>> { Err(AppError::Storage("broken".into())) } fn set(&self, _: &str, _: &str) -> AppResult<()> { Err(AppError::Storage("broken".into())) } fn delete(&self, _: &str) -> AppResult<()> { Err(AppError::Storage("broken".into())) } fn available(&self) -> bool { false } }
        let broken = crate::state::AppState::initialize_with_secrets(dir.path().join("broken-dir"), Arc::new(|_| {}), Arc::new(BrokenStore)).unwrap();
        let mut bsettings = broken.settings.read().unwrap().clone();
        bsettings.sync.enabled = true; bsettings.sync.auto_sync_interval_min = 5; bsettings.sync.dir = dir.path().join("broken-sync").to_string_lossy().into_owned();
        broken.update_settings(|_| Ok(bsettings)).unwrap();
        auto_sync_tick(&broken);
        // merge_bundles_with_segments 空 sync_id 与缺失远端
        let local = SyncBundle { sessions: vec![crate::storage::sync::SyncSession { sync_id: " ".into(), ..Default::default() }, crate::storage::sync::SyncSession { sync_id: "s1".into(), segments: vec![crate::storage::sync::SyncSegment { ts_ms: 1_000, original: "local".into(), ..Default::default() }], ..Default::default() }], ..Default::default() };
        let remote = SyncBundle { sessions: vec![crate::storage::sync::SyncSession { sync_id: "s1".into(), segments: vec![crate::storage::sync::SyncSegment { ts_ms: 1_000, original: "local".into(), ..Default::default() }, crate::storage::sync::SyncSegment { ts_ms: 2_000, original: "remote".into(), ..Default::default() }], ..Default::default() }, crate::storage::sync::SyncSession { sync_id: "only-remote".into(), ..Default::default() }], ..Default::default() };
        let merged = merge_bundles_with_segments(&local, &remote);
        let s1 = merged.sessions.iter().find(|s| s.sync_id == "s1").unwrap();
        assert_eq!(s1.segments.len(), 2);
        assert!(merged.sessions.iter().any(|s| s.sync_id == "only-remote"));
    }
}
