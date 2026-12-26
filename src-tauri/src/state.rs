//! 应用全局状态：设置、历史库、管线服务与退出标记。

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use crate::audio;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use crate::pipeline::{EventSink, PipelineService, ProviderFactory, SourceFactory};
use crate::providers::expand_tilde;
use crate::providers::whisper_models;
use crate::shortcuts::ShortcutRegistration;
use crate::storage::history_store::{HistoryStore, SqliteHistoryStore};
use crate::storage::secrets::{self, MemorySecretStore, SecretStore};
use crate::storage::settings_store::SettingsStore;

pub struct AppState {
    pub settings: RwLock<Settings>,
    pub settings_store: SettingsStore,
    /// 系统凭据库（API Key）；测试默认使用内存实现。
    pub secrets: Arc<dyn SecretStore>,
    pub history: Arc<SqliteHistoryStore>,
    pub pipeline: Arc<PipelineService>,
    pub quitting: AtomicBool,
    /// 正在下载的模型 id 集合，防止同一模型并发下载。
    pub downloading_models: Mutex<HashSet<String>>,
    /// 悬浮窗移动防抖代数：每次移动递增，落盘任务据此丢弃过期写入。
    pub overlay_move_generation: AtomicU64,
    /// 主窗口缩放防抖代数：每次缩放递增，落盘任务据此丢弃过期写入。
    pub main_resize_generation: AtomicU64,
    /// 主窗口最大化/最小化期间暂存的待应用尺寸，恢复后由首次 Resized 应用。
    pub pending_main_size: Mutex<Option<(u32, u32)>>,
    /// 设置写入互斥锁：串行化显式保存与悬浮窗/主窗口防抖落盘。
    pub settings_write: Mutex<()>,
    /// 最近一次全局快捷键注册结果。
    pub shortcut_status: Mutex<Vec<ShortcutRegistration>>,
}

impl AppState {
    /// 在 `data_dir` 下初始化设置、历史库与管线服务（使用内存密钥库，供测试使用）。
    pub fn initialize(data_dir: PathBuf, sink: EventSink) -> AppResult<Self> {
        Self::initialize_with_secrets(data_dir, sink, Arc::new(MemorySecretStore::new()))
    }

    /// 在 `data_dir` 下初始化，并从 `secrets` 水合 API Key；旧版明文密钥会迁移并脱敏回写。
    pub fn initialize_with_secrets(
        data_dir: PathBuf,
        sink: EventSink,
        secrets: Arc<dyn SecretStore>,
    ) -> AppResult<Self> {
        let settings_store = SettingsStore::new(data_dir.join("settings.json"));
        let mut settings = settings_store.load();
        let hydration = secrets::hydrate(&mut settings, secrets.as_ref());
        let mut needs_rewrite = hydration.needs_rewrite;
        // 遗留数据修复：配置的模型不存在（如默认 base）但目录里恰好有一个已下载模型时自动切换。
        let active_model = expand_tilde(&settings.asr.local.model_path);
        if let Some(replacement) =
            whisper_models::find_replacement_model(&data_dir.join("models"), &active_model)
        {
            log::info!(
                "当前配置的 Whisper 模型不可用，自动切换到已下载模型：{}",
                replacement.display()
            );
            settings.asr.local.model_path = replacement.to_string_lossy().into_owned();
            needs_rewrite = true;
        }
        if needs_rewrite {
            if let Err(err) = settings_store.save(&secrets::redact(&settings)) {
                log::warn!("回写脱敏设置文件失败：{err}");
            }
        }
        let history = Arc::new(SqliteHistoryStore::open(&data_dir.join("shio.db"))?);
        // 上次异常退出遗留的未结束会话在初始化时统一收尾。
        history.end_stale_sessions()?;
        let sources: SourceFactory = Arc::new(audio::open_source);
        let pipeline = Arc::new(PipelineService::new(
            history.clone(),
            sink,
            ProviderFactory::production(),
            sources,
        ));
        Ok(Self {
            settings: RwLock::new(settings),
            settings_store,
            secrets,
            history,
            pipeline,
            quitting: AtomicBool::new(false),
            downloading_models: Mutex::new(HashSet::new()),
            overlay_move_generation: AtomicU64::new(0),
            main_resize_generation: AtomicU64::new(0),
            pending_main_size: Mutex::new(None),
            settings_write: Mutex::new(()),
            shortcut_status: Mutex::new(Vec::new()),
        })
    }

    /// 以脱敏形式（所有 API Key 为空）写入设置文件。
    pub fn write_settings_file(&self, settings: &Settings) -> AppResult<()> {
        self.settings_store.save(&secrets::redact(settings))
    }

    /// 校验、同步 API Key 到凭据库、以脱敏形式落盘并更新内存（不广播事件）。
    /// 同时递增悬浮窗移动与主窗口缩放代数，使尚未落盘的防抖任务失效，避免旧快照覆盖新设置。
    pub fn persist_settings(&self, settings: Settings) -> AppResult<Settings> {
        let _write = self.lock_settings_write()?;
        let previous = self.settings.read().unwrap().clone();
        self.commit_settings_locked(&previous, settings)
    }

    /// 在设置写入锁内基于当前内存设置计算并持久化新设置，返回（旧设置，新设置）。
    /// `mutate` 返回错误时不改动内存、凭据库或设置文件。
    pub fn update_settings<F>(&self, mutate: F) -> AppResult<(Settings, Settings)>
    where
        F: FnOnce(&Settings) -> AppResult<Settings>,
    {
        let _write = self.lock_settings_write()?;
        let previous = self.settings.read().unwrap().clone();
        let next = mutate(&previous)?;
        let saved = self.commit_settings_locked(&previous, next)?;
        Ok((previous, saved))
    }

    fn lock_settings_write(&self) -> AppResult<std::sync::MutexGuard<'_, ()>> {
        self.settings_write
            .lock()
            .map_err(|_| AppError::Storage("设置写入锁已失效".into()))
    }

    /// 调用方需持有 `settings_write` 锁。
    fn commit_settings_locked(&self, previous: &Settings, next: Settings) -> AppResult<Settings> {
        next.validate()?;
        secrets::persist_diff(previous, &next, self.secrets.as_ref())?;
        self.write_settings_file(&next)?;
        *self.settings.write().unwrap() = next.clone();
        self.overlay_move_generation.fetch_add(1, Ordering::SeqCst);
        self.main_resize_generation.fetch_add(1, Ordering::SeqCst);
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::domain::settings::TranslationProviderKind;
    use crate::pipeline::EventSink;
    use crate::storage::secrets::{MemorySecretStore, SecretStore};
    use crate::storage::secrets::{ACCOUNT_ASR_OPENAI, ACCOUNT_TRANSLATION_DEEPL};

    #[test]
    fn initialize_creates_data_files_and_default_settings() {
        let dir = tempfile::tempdir().unwrap();
        let sink: EventSink = Arc::new(|_| {});
        let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();
        assert!(dir.path().join("shio.db").exists());
        assert_eq!(
            state.settings.read().unwrap().translation.provider,
            TranslationProviderKind::Google
        );
    }

    #[test]
    fn initialize_loads_persisted_settings_and_shares_history() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));
        let mut saved = Settings::default();
        saved.translation.target_language = "ja".into();
        store.save(&saved).unwrap();

        let sink: EventSink = Arc::new(|_| {});
        let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();
        assert_eq!(
            state.settings.read().unwrap().translation.target_language,
            "ja"
        );

        // 命令层持有的历史库与管线写入的是同一个数据库。
        let session_id = state.history.create_session("en", "ja").unwrap();
        assert_eq!(state.history.list_sessions().unwrap()[0].id, session_id);
        assert!(!state.quitting.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[test]
    fn initialize_auto_selects_single_downloaded_model_when_active_missing() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));
        let mut saved = Settings::default();
        let missing = dir.path().join("missing.bin");
        saved.asr.local.model_path = missing.to_string_lossy().into_owned();
        store.save(&saved).unwrap();

        let models = dir.path().join("models");
        std::fs::create_dir_all(&models).unwrap();
        let tiny = models.join("ggml-tiny.bin");
        std::fs::File::create(&tiny)
            .unwrap()
            .set_len(whisper_models::MIN_MODEL_BYTES)
            .unwrap();

        let sink: EventSink = Arc::new(|_| {});
        let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();
        let expected = tiny.to_string_lossy().into_owned();
        assert_eq!(
            state.settings.read().unwrap().asr.local.model_path,
            expected
        );
        // 自动切换结果需要落盘，重启后保持一致。
        assert_eq!(store.load().asr.local.model_path, expected);
    }

    #[test]
    fn initialize_ends_stale_open_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("shio.db");
        let stale_id = {
            let store = SqliteHistoryStore::open(&db_path).unwrap();
            let id = store.create_session("auto", "zh-CN").unwrap();
            assert!(store.list_sessions().unwrap()[0].ended_at.is_none());
            id
        };
        let sink: EventSink = Arc::new(|_| {});
        let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();
        let sessions = state.history.list_sessions().unwrap();
        let stale = sessions
            .iter()
            .find(|session| session.id == stale_id)
            .unwrap();
        assert!(stale.ended_at.is_some());
    }

    #[test]
    fn initialize_migrates_legacy_plaintext_keys_and_rewrites_redacted_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let store = SettingsStore::new(path.clone());
        let mut legacy = Settings::default();
        legacy.asr.openai.api_key = "sk-legacy-asr".into();
        legacy.translation.deepl.api_key = "dl-legacy".into();
        store.save(&legacy).unwrap();
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains("sk-legacy-asr"));

        let secrets = Arc::new(MemorySecretStore::new());
        let sink: EventSink = Arc::new(|_| {});
        let state =
            AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, secrets.clone())
                .unwrap();

        let memory = state.settings.read().unwrap().clone();
        assert_eq!(memory.asr.openai.api_key, "sk-legacy-asr");
        assert_eq!(memory.translation.deepl.api_key, "dl-legacy");
        assert_eq!(
            secrets.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref(),
            Some("sk-legacy-asr")
        );
        assert_eq!(
            secrets.get(ACCOUNT_TRANSLATION_DEEPL).unwrap().as_deref(),
            Some("dl-legacy")
        );
        let file = std::fs::read_to_string(&path).unwrap();
        assert!(!file.contains("sk-legacy-asr"));
        assert!(!file.contains("dl-legacy"));

        // 再次用同一凭据库初始化可重新水合，且文件无需再改写。
        let sink: EventSink = Arc::new(|_| {});
        let reopened =
            AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, secrets).unwrap();
        assert_eq!(
            reopened.settings.read().unwrap().asr.openai.api_key,
            "sk-legacy-asr"
        );
    }

    #[test]
    fn persist_settings_syncs_and_clears_secret_store_entries() {
        let dir = tempfile::tempdir().unwrap();
        let secrets = Arc::new(MemorySecretStore::new());
        let sink: EventSink = Arc::new(|_| {});
        let state =
            AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, secrets.clone())
                .unwrap();

        let mut next = state.settings.read().unwrap().clone();
        next.asr.openai.api_key = "sk-new".into();
        next.translation.deepl.api_key = "dl-new".into();
        let saved = state.persist_settings(next).unwrap();
        assert_eq!(saved.translation.deepl.api_key, "dl-new");
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "sk-new");
        let file = std::fs::read_to_string(dir.path().join("settings.json")).unwrap();
        assert!(!file.contains("sk-new") && !file.contains("dl-new"));
        assert_eq!(
            secrets.get(ACCOUNT_TRANSLATION_DEEPL).unwrap().as_deref(),
            Some("dl-new")
        );

        // 清空 Key 会删除对应凭据。
        let mut cleared = state.settings.read().unwrap().clone();
        cleared.translation.deepl.api_key = String::new();
        state.persist_settings(cleared).unwrap();
        assert_eq!(secrets.get(ACCOUNT_TRANSLATION_DEEPL).unwrap(), None);
        assert_eq!(
            secrets.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref(),
            Some("sk-new")
        );

        // 恢复默认后全部凭据清空。
        state.persist_settings(Settings::default()).unwrap();
        assert!(secrets.entries().is_empty());
        assert_eq!(state.settings.read().unwrap().asr.openai.api_key, "");
    }

    #[test]
    fn persist_settings_rejects_invalid_without_touching_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let secrets = Arc::new(MemorySecretStore::new());
        let sink: EventSink = Arc::new(|_| {});
        let state =
            AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, secrets.clone())
                .unwrap();
        let mut invalid = state.settings.read().unwrap().clone();
        invalid.general.shortcuts.toggle_session = "Space".into();
        invalid.translation.deepl.api_key = "dl-bad".into();
        assert!(matches!(
            state.persist_settings(invalid),
            Err(AppError::Validation(_))
        ));
        assert!(secrets.entries().is_empty());
        assert_eq!(state.settings.read().unwrap().translation.deepl.api_key, "");
    }
}
