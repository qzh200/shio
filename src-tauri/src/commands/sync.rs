//! 加密同步命令：导出/导入加密同步包、设置同步口令、按配置目录立即同步。
use crate::domain::error::{AppError, AppResult};
use crate::domain::stats::SyncResult;
use crate::providers::expand_tilde;
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;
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
    if trimmed.is_empty() {
        return Err(AppError::Validation("同步口令不能为空".into()));
    }
    Ok(trimmed)
}

fn count_u32(count: usize) -> u32 {
    u32::try_from(count).unwrap_or(u32::MAX)
}

#[tauri::command]
pub async fn sync_export(app: AppHandle, state: State<'_, AppState>, passphrase: String) -> AppResult<Option<SyncResult>> {
    let passphrase = validate_passphrase(&passphrase)?.to_string();
    let secrets = state.secrets.clone();
    if !secrets.available() {
        return Err(AppError::coded("keyring.unavailable", "系统凭据库不可用，无法保存同步口令"));
    }
    let bundle = state.history.sync_bundle()?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || sync_export_blocking(&handle, &bundle, &passphrase, secrets.as_ref()))
        .await
        .map_err(|err| AppError::Io(format!("同步导出任务异常终止：{err}")))?
}

fn sync_export_blocking(app: &AppHandle, bundle: &SyncBundle, passphrase: &str, secrets: &dyn SecretStore) -> AppResult<Option<SyncResult>> {
    let file_name = format!("shio-sync-{}.enc", Local::now().format("%Y%m%d-%H%M%S"));
    let picked = app.dialog().file().add_filter("Shio Sync", &["enc"]).set_file_name(file_name).blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    let bytes = encode_sync_bundle(bundle, passphrase)?;
    fs::write(&path, bytes)?;
    secrets::set_sync_passphrase(secrets, Some(passphrase))?;
    Ok(Some(SyncResult {
        imported_sessions: 0,
        skipped_sessions: 0,
        imported_segments: 0,
        exported_sessions: count_u32(bundle.sessions.len()),
        path: path.to_string_lossy().into_owned(),
        ..Default::default()
    }))
}

#[tauri::command]
pub async fn sync_import(app: AppHandle, state: State<'_, AppState>, passphrase: String) -> AppResult<Option<SyncResult>> {
    let passphrase = validate_passphrase(&passphrase)?.to_string();
    let history = state.history.clone();
    let secrets = state.secrets.clone();
    let handle = app.clone();
    let state_ref: &AppState = state.inner();
    let result = tauri::async_runtime::spawn_blocking(move || sync_import_blocking(&handle, history.as_ref(), &passphrase, secrets.as_ref()))
        .await
        .map_err(|err| AppError::Io(format!("同步导入任务异常终止：{err}")))??;
    if let Some(value) = &result {
        *state_ref.last_sync.lock().unwrap() = Some(value.clone());
    }
    Ok(result)
}

fn sync_import_blocking(app: &AppHandle, history: &dyn HistoryStore, passphrase: &str, secrets: &dyn SecretStore) -> AppResult<Option<SyncResult>> {
    let picked = app.dialog().file().add_filter("Shio Sync", &["enc"]).blocking_pick_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("打开路径无效：{err}")))?;
    let data = fs::read(&path)?;
    let remote = decode_sync_bundle(passphrase, &data)?;
    let mut result = history.sync_apply(&remote)?;
    result.exported_sessions = count_u32(remote.sessions.len());
    result.path = path.to_string_lossy().into_owned();
    if let Err(err) = secrets::set_sync_passphrase(secrets, Some(passphrase)) {
        log::warn!("保存同步口令失败：{err}");
    }
    Ok(Some(result))
}

#[tauri::command]
pub fn set_sync_passphrase(state: State<'_, AppState>, passphrase: Option<String>) -> AppResult<()> {
    match passphrase.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => {
            if !state.secrets.available() {
                return Err(AppError::coded("keyring.unavailable", "系统凭据库不可用，无法保存同步口令"));
            }
            secrets::set_sync_passphrase(state.secrets.as_ref(), Some(value))
        }
        None => secrets::set_sync_passphrase(state.secrets.as_ref(), None),
    }
}

#[tauri::command]
pub fn sync_status(state: State<'_, AppState>) -> Option<SyncResult> {
    state.last_sync.lock().unwrap().clone()
}

#[tauri::command]
pub async fn sync_now(state: State<'_, AppState>) -> AppResult<SyncResult> {
    let (enabled, dir_raw) = {
        let settings = state.settings.read().unwrap();
        (settings.sync.enabled, settings.sync.dir.clone())
    };
    if !enabled {
        return Err(AppError::coded("sync.disabled", "同步未启用，请先在设置中开启同步"));
    }
    let dir_trimmed = dir_raw.trim();
    if dir_trimmed.is_empty() {
        return Err(AppError::coded("sync.dir_missing", "尚未配置同步目录，请先在设置中选择同步目录"));
    }
    let passphrase = secrets::sync_passphrase(state.secrets.as_ref())?.ok_or_else(|| AppError::coded("sync.passphrase_missing", "尚未设置同步口令，请先导出或导入一次同步文件"))?;
    let dir = expand_tilde(dir_trimmed);
    let history = state.history.clone();
    let state_ref: &AppState = state.inner();
    let result = tauri::async_runtime::spawn_blocking(move || sync_now_blocking(history.as_ref(), &dir, &passphrase))
        .await
        .map_err(|err| AppError::Io(format!("同步任务异常终止：{err}")))??;
    *state_ref.last_sync.lock().unwrap() = Some(result.clone());
    Ok(result)
}

pub fn spawn_auto_sync(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("shio-auto-sync".into()).spawn(move || loop {
        if let Some(state) = app.try_state::<AppState>() {
            let (enabled, interval_min, dir_raw) = {
                let settings = state.settings.read().unwrap();
                (settings.sync.enabled, settings.sync.auto_sync_interval_min, settings.sync.dir.clone())
            };
            let dir_trimmed = dir_raw.trim();
            if enabled && interval_min > 0 && !dir_trimmed.is_empty() {
                let interval = Duration::from_secs(u64::from(interval_min) * 60);
                let due = {
                    let mut anchor = state.auto_sync_anchor.lock().unwrap();
                    match *anchor {
                        Some(last) if last.elapsed() < interval => false,
                        _ => {
                            *anchor = Some(Instant::now());
                            true
                        }
                    }
                };
                if due {
                    match secrets::sync_passphrase(state.secrets.as_ref()) {
                        Ok(Some(passphrase)) => {
                            let dir = expand_tilde(dir_trimmed);
                            match sync_now_blocking(state.history.as_ref(), &dir, &passphrase) {
                                Ok(result) => {
                                    log::info!(
                                        "自动同步完成：导入 {} 个会话，合并 {} 个片段，冲突 {} 个",
                                        result.imported_sessions,
                                        result.merged_segments,
                                        result.conflicts.len()
                                    );
                                    *state.last_sync.lock().unwrap() = Some(result);
                                }
                                Err(err) => log::warn!("自动同步失败：{err}"),
                            }
                        }
                        Ok(None) => {}
                        Err(err) => log::warn!("读取同步口令失败：{err}"),
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_secs(30));
    });
    if let Err(err) = spawned {
        log::warn!("启动自动同步线程失败：{err}");
    }
}

fn merge_bundles_with_segments(local: &SyncBundle, remote: &SyncBundle) -> SyncBundle {
    let mut merged = merge_bundles(local, remote);
    for session in &mut merged.sessions {
        let sync_id = session.sync_id.trim();
        if sync_id.is_empty() {
            continue;
        }
        let Some(remote_session) = remote.sessions.iter().find(|candidate| candidate.sync_id.trim() == sync_id) else {
            continue;
        };
        for segment in &remote_session.segments {
            if !session.segments.iter().any(|existing| existing.ts_ms == segment.ts_ms && existing.original == segment.original) {
                session.segments.push(segment.clone());
            }
        }
    }
    merged
}

fn sync_now_blocking(history: &dyn HistoryStore, dir: &Path, passphrase: &str) -> AppResult<SyncResult> {
    fs::create_dir_all(dir)?;
    let file_path = dir.join(SYNC_FILE_NAME);
    let local = history.sync_bundle()?;
    let remote = if file_path.is_file() {
        let data = fs::read(&file_path)?;
        decode_sync_bundle(passphrase, &data)?
    } else {
        SyncBundle::default()
    };
    let union = merge_bundles_with_segments(&local, &remote);
    let bytes = encode_sync_bundle(&union, passphrase)?;
    let temp_path = dir.join(format!("{SYNC_FILE_NAME}.tmp"));
    fs::write(&temp_path, &bytes)?;
    fs::rename(&temp_path, &file_path)?;
    let mut result = history.sync_apply(&union)?;
    result.exported_sessions = count_u32(union.sessions.len());
    result.path = file_path.to_string_lossy().into_owned();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::history_store::SqliteHistoryStore;
    use crate::storage::sync::encode_sync_bundle;

    fn open_store(dir: &tempfile::TempDir) -> SqliteHistoryStore {
        SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap()
    }

    fn add_session(store: &SqliteHistoryStore, original: &str) -> i64 {
        let session = store.create_session("en", "zh-CN").unwrap();
        store
            .add_segment(
                session,
                crate::domain::subtitle::NewSegment {
                    ts_ms: 1_000,
                    original,
                    translated: Some("译文"),
                    translated_secondary: None,
                    detected_lang: Some("en"),
                    target_lang: Some("zh-CN"),
                    speaker: None,
                    duration_ms: 500,
                    latency_ms: 10,
                    translated_extra: &[],
                    edited: false,
                    translation_skipped: false,
                    asr_ms: 0,
                    translate_ms: 0,
                },
            )
            .unwrap();
        session
    }

    #[test]
    fn sync_now_writes_union_and_imports_remote_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let sync_dir = dir.path().join("sync");
        let store_a_dir = tempfile::tempdir().unwrap();
        let store_b_dir = tempfile::tempdir().unwrap();
        let store_a = open_store(&store_a_dir);
        let store_b = open_store(&store_b_dir);
        add_session(&store_a, "from device a");
        add_session(&store_b, "from device b");

        let first = sync_now_blocking(&store_a, &sync_dir, "sync-pass").unwrap();
        assert_eq!(first.exported_sessions, 1);
        assert_eq!(first.imported_sessions, 0);
        assert_eq!(first.skipped_sessions, 1, "本地会话已存在");
        assert!(sync_dir.join(SYNC_FILE_NAME).is_file());

        // 把 A 的同步文件复制到 B 的同步目录后同步，应合并两端会话
        let second_dir = dir.path().join("sync-b");
        fs::create_dir_all(&second_dir).unwrap();
        fs::copy(sync_dir.join(SYNC_FILE_NAME), second_dir.join(SYNC_FILE_NAME)).unwrap();
        let second = sync_now_blocking(&store_b, &second_dir, "sync-pass").unwrap();
        assert_eq!(second.imported_sessions, 1);
        assert_eq!(second.skipped_sessions, 1);
        assert_eq!(second.exported_sessions, 2);
        let originals: Vec<String> = store_b.list_sessions().unwrap().into_iter().map(|s| s.preview.unwrap_or_default()).collect();
        assert_eq!(originals.len(), 2);
        assert!(originals.contains(&"from device a".to_string()));
        assert!(originals.contains(&"from device b".to_string()));

        // 再同步一次幂等：不再新增会话
        let third = sync_now_blocking(&store_b, &second_dir, "sync-pass").unwrap();
        assert_eq!(third.imported_sessions, 0);
        assert_eq!(third.exported_sessions, 2);
        assert_eq!(store_b.list_sessions().unwrap().len(), 2);

        // 错误口令无法解密已有同步文件
        let err = sync_now_blocking(&store_b, &second_dir, "wrong-pass").unwrap_err();
        assert_eq!(err.code(), "sync.bad_passphrase");
    }

    #[test]
    fn passphrase_validation_and_missing_sync_file_creates_bundle() {
        assert!(validate_passphrase("   ").is_err());
        assert_eq!(validate_passphrase("  secret  ").unwrap(), "secret");

        let dir = tempfile::tempdir().unwrap();
        let store_dir = tempfile::tempdir().unwrap();
        let store = open_store(&store_dir);
        add_session(&store, "solo");
        let sync_dir = dir.path().join("fresh");
        let result = sync_now_blocking(&store, &sync_dir, "pass").unwrap();
        assert_eq!(result.exported_sessions, 1);
        let data = fs::read(sync_dir.join(SYNC_FILE_NAME)).unwrap();
        let decoded = decode_sync_bundle("pass", &data).unwrap();
        assert_eq!(decoded.sessions.len(), 1);

        // 外部导入文件：非同步魔数应报格式错误
        let bad_path = dir.path().join("bad.enc");
        fs::write(&bad_path, b"not-sync").unwrap();
        let bad = decode_sync_bundle("pass", &fs::read(&bad_path).unwrap()).unwrap_err();
        assert!(matches!(bad, AppError::Validation(_)));

        // 合法编码但版本不支持
        let mut future = SyncBundle { version: 99, ..Default::default() };
        future.version = 99;
        let bytes = encode_sync_bundle(&future, "pass").unwrap();
        let err = decode_sync_bundle("pass", &bytes).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn sync_now_surfaces_conflicts_and_merges_remote_segments() {
        let dir = tempfile::tempdir().unwrap();
        let sync_dir = dir.path().join("sync");
        let store_a_dir = tempfile::tempdir().unwrap();
        let store_b_dir = tempfile::tempdir().unwrap();
        let store_a = open_store(&store_a_dir);
        let store_b = open_store(&store_b_dir);
        let session_a = add_session(&store_a, "shared");
        sync_now_blocking(&store_a, &sync_dir, "sync-pass").unwrap();

        // B 先导入同一 sync_id 的会话（1 个片段）。
        let second_dir = dir.path().join("sync-b");
        fs::create_dir_all(&second_dir).unwrap();
        fs::copy(sync_dir.join(SYNC_FILE_NAME), second_dir.join(SYNC_FILE_NAME)).unwrap();
        let imported = sync_now_blocking(&store_b, &second_dir, "sync-pass").unwrap();
        assert_eq!(imported.imported_sessions, 1);
        let session_b = store_b.list_sessions().unwrap()[0].id;
        assert_eq!(store_b.session_segments(session_b).unwrap().len(), 1);

        // A 端新增片段后再次同步，文件包含 2 个片段。
        store_a
            .add_segment(
                session_a,
                crate::domain::subtitle::NewSegment {
                    ts_ms: 2_000,
                    original: "shared extra",
                    translated: Some("额外译文"),
                    translated_secondary: None,
                    detected_lang: Some("en"),
                    target_lang: Some("zh-CN"),
                    speaker: None,
                    duration_ms: 500,
                    latency_ms: 10,
                    translated_extra: &[],
                    edited: false,
                    translation_skipped: false,
                    asr_ms: 0,
                    translate_ms: 0,
                },
            )
            .unwrap();
        let pushed = sync_now_blocking(&store_a, &sync_dir, "sync-pass").unwrap();
        assert_eq!(pushed.exported_sessions, 1);
        fs::copy(sync_dir.join(SYNC_FILE_NAME), second_dir.join(SYNC_FILE_NAME)).unwrap();

        // B 再次同步：应把远端新增片段合并进已有会话，并回报冲突信息。
        let merged = sync_now_blocking(&store_b, &second_dir, "sync-pass").unwrap();
        assert!(!merged.conflicts.is_empty(), "已有同 sync_id 会话应记录冲突");
        assert!(merged.merged_segments >= 1, "应合并远端新增片段");
        let conflict = &merged.conflicts[0];
        assert_eq!(conflict.local_segments, 1);
        assert_eq!(conflict.remote_segments, 2);
        assert_eq!(conflict.merged_segments, 1);
        let segments = store_b.session_segments(session_b).unwrap();
        assert_eq!(segments.len(), 2);
        assert!(segments.iter().any(|segment| segment.original == "shared extra"));
    }
}
