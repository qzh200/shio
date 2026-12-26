use crate::audio;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use crate::pipeline::{EventSink, PipelineService, ProviderFactory, SourceFactory};
use crate::providers::{expand_tilde, whisper_models};
use crate::shortcuts::ShortcutRegistration;
use crate::storage::history_store::{HistoryStore, SqliteHistoryStore};
use crate::storage::secrets::{self, MemorySecretStore, SecretStore};
use crate::storage::settings_store::SettingsStore;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
type Sink = EventSink;
type Sec = Arc<dyn SecretStore>;
pub struct AppState {
    pub settings: RwLock<Settings>,
    pub settings_store: SettingsStore,
    pub secrets: Arc<dyn SecretStore>,
    pub history: Arc<SqliteHistoryStore>,
    pub pipeline: Arc<PipelineService>,
    pub quitting: AtomicBool,
    pub downloading_models: Mutex<HashSet<String>>,
    pub overlay_move_generation: AtomicU64,
    pub overlay_resize_generation: AtomicU64,
    pub main_resize_generation: AtomicU64,
    pub pending_main_size: Mutex<Option<(u32, u32)>>,
    pub settings_write: Mutex<()>,
    pub shortcut_status: Mutex<Vec<ShortcutRegistration>>,
}
impl AppState {
    pub fn initialize(data_dir: PathBuf, sink: EventSink) -> AppResult<Self> {
        Self::initialize_with_secrets(data_dir, sink, Arc::new(MemorySecretStore::new()))
    }
    pub fn initialize_with_secrets(dir: PathBuf, sink: Sink, secrets: Sec) -> AppResult<Self> {
        let settings_store = SettingsStore::new(dir.join("settings.json"));
        let mut settings = settings_store.load();
        let mut rewrite = secrets::hydrate(&mut settings, secrets.as_ref()).needs_rewrite;
        let models = dir.join("models");
        let active = expand_tilde(&settings.asr.local.model_path);
        if let Some(found) = whisper_models::find_replacement_model(&models, &active) {
            log::info!("当前配置的 Whisper 模型不可用，自动切换到已下载模型：{}", found.display());
            settings.asr.local.model_path = found.to_string_lossy().into_owned();
            rewrite = true;
        }
        if rewrite {
            if let Err(err) = settings_store.save(&secrets::redact(&settings)) {
                log::warn!("回写脱敏设置文件失败：{err}");
            }
        }
        let history = Arc::new(SqliteHistoryStore::open(&dir.join("shio.db"))?);
        history.end_stale_sessions()?;
        let sources: SourceFactory = Arc::new(audio::open_source);
        let pipeline = Arc::new(PipelineService::new(history.clone(), sink, ProviderFactory::production(), sources));
        Ok(Self {
            settings: RwLock::new(settings),
            settings_store,
            secrets,
            history,
            pipeline,
            quitting: AtomicBool::new(false),
            downloading_models: Mutex::new(HashSet::new()),
            overlay_move_generation: AtomicU64::new(0),
            overlay_resize_generation: AtomicU64::new(0),
            main_resize_generation: AtomicU64::new(0),
            pending_main_size: Mutex::new(None),
            settings_write: Mutex::new(()),
            shortcut_status: Mutex::new(Vec::new()),
        })
    }
    pub fn write_settings_file(&self, settings: &Settings) -> AppResult<()> {
        self.settings_store.save(&secrets::redact(settings))
    }
    pub fn persist_settings(&self, settings: Settings) -> AppResult<Settings> {
        let (_, saved) = self.update_settings(|_| Ok(settings))?;
        Ok(saved)
    }
    pub fn update_settings<F>(&self, mutate: F) -> AppResult<(Settings, Settings)>
    where
        F: FnOnce(&Settings) -> AppResult<Settings>,
    {
        let _write = self.settings_write.lock().map_err(|_| AppError::Storage("设置写入锁已失效".into()))?;
        let previous = self.settings.read().unwrap().clone();
        let next = mutate(&previous)?;
        let saved = self.commit_settings_locked(&previous, next)?;
        Ok((previous, saved))
    }
    fn commit_settings_locked(&self, prev: &Settings, next: Settings) -> AppResult<Settings> {
        next.validate()?;
        secrets::persist_diff(prev, &next, self.secrets.as_ref())?;
        self.write_settings_file(&next)?;
        *self.settings.write().unwrap() = next.clone();
        self.overlay_move_generation.fetch_add(1, Ordering::SeqCst);
        self.main_resize_generation.fetch_add(1, Ordering::SeqCst);
        Ok(next)
    }
}
