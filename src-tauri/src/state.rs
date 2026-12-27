use crate::{audio, automation::AutomationHandle, domain::{error::{AppError, AppResult}, settings::Settings, subtitle::SubtitleSegment}, paths, pipeline::{EventSink, PipelineService, ProviderFactory, SourceFactory}, providers::{cache::TranslationCache, expand_tilde, whisper_models}, runtime_stats::RuntimeStats, shortcuts::ShortcutRegistration, storage::{history_store::{remove_database_files, SqliteHistoryStore}, secrets::{self, MemorySecretStore, SecretStore}, settings_store::SettingsStore}, web_overlay::WebOverlayHandle};
use std::{collections::{HashMap, HashSet}, fs, io::ErrorKind, path::{Path, PathBuf}, sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Arc, Mutex, RwLock}};
type Sink = EventSink; type Sec = Arc<dyn SecretStore>;
pub struct AppState {
    pub settings: RwLock<Settings>, pub settings_store: SettingsStore, pub secrets: Arc<dyn SecretStore>, pub history: Arc<SqliteHistoryStore>, pub pipeline: Arc<PipelineService>,
    pub quitting: AtomicBool, pub downloading_models: Mutex<HashSet<String>>,
    pub overlay_move_generation: AtomicU64, pub overlay_resize_generation: AtomicU64, pub main_resize_generation: AtomicU64, pub pending_main_size: Mutex<Option<(u32, u32)>>,
    pub settings_write: Mutex<()>, pub shortcut_status: Mutex<Vec<ShortcutRegistration>>, pub translation_cache: Arc<TranslationCache>, pub runtime_stats: Arc<RuntimeStats>,
    pub web_overlay: Mutex<Option<WebOverlayHandle>>, pub automation: Mutex<Option<AutomationHandle>>, pub pinned_segment: Mutex<Option<SubtitleSegment>>,
    pub media_tasks: Mutex<HashMap<String, Arc<AtomicBool>>>, pub web_events: tokio::sync::broadcast::Sender<String>,
    pub last_sync: Mutex<Option<crate::domain::stats::SyncResult>>, pub auto_sync_anchor: Mutex<Option<std::time::Instant>>,
}
impl AppState {
    pub fn initialize(data_dir: PathBuf, sink: EventSink) -> AppResult<Self> { Self::initialize_with_secrets(data_dir, sink, Arc::new(MemorySecretStore::new())) }
    pub fn initialize_with_secrets(dir: PathBuf, sink: Sink, secrets: Sec) -> AppResult<Self> {
        apply_pending_files(&dir)?;
        let settings_store = SettingsStore::new(dir.join("settings.json"));
        let (mut settings, active) = { let s = settings_store.load(); let active = expand_tilde(&s.asr.local.model_path); (s, active) }; let mut rewrite = secrets::hydrate(&mut settings, secrets.as_ref()).needs_rewrite;
        if let Some(found) = whisper_models::find_replacement_model(&dir.join("models"), &active) {
            log::info!("当前配置的 Whisper 模型不可用，自动切换到已下载模型：{}", found.display());
            settings.asr.local.model_path = found.to_string_lossy().into_owned();
            rewrite = true;
        }
        if rewrite { if let Err(err) = settings_store.save(&secrets::redact(&settings)) { log::warn!("回写脱敏设置文件失败：{err}"); } }
        let db_key = if settings.history.encrypt { Some(secrets::db_key(secrets.as_ref())?.ok_or_else(|| AppError::Storage("数据库密钥缺失，无法打开加密历史库".into()))?) } else { None };
        let history = Arc::new(SqliteHistoryStore::open(&dir.join("shio.db"), db_key.as_deref())?); if let Err(err) = history.prune(settings.history.retention_days, settings.history.retention_max_sessions) { log::warn!("启动时清理历史记录失败：{err}"); }
        let (sources, translation_cache, runtime_stats): (SourceFactory, _, _) = (Arc::new(audio::open_source_for), Arc::new(TranslationCache::new(512)), Arc::new(RuntimeStats::default()));
        let pipeline = Arc::new(PipelineService::new(history.clone(), sink, ProviderFactory::production(), sources, translation_cache.clone(), runtime_stats.clone()));
        Ok(Self {
            settings: RwLock::new(settings), settings_store, secrets, history, pipeline, quitting: AtomicBool::new(false), downloading_models: Mutex::new(HashSet::new()),
            overlay_move_generation: AtomicU64::new(0), overlay_resize_generation: AtomicU64::new(0), main_resize_generation: AtomicU64::new(0), pending_main_size: Mutex::new(None),
            settings_write: Mutex::new(()), shortcut_status: Mutex::new(Vec::new()), translation_cache, runtime_stats, web_overlay: Mutex::new(None), automation: Mutex::new(None),
            pinned_segment: Mutex::new(None), media_tasks: Mutex::new(HashMap::new()), web_events: tokio::sync::broadcast::channel(256).0, last_sync: Mutex::new(None), auto_sync_anchor: Mutex::new(None),
        })
    }
    pub fn write_settings_file(&self, settings: &Settings) -> AppResult<()> { self.settings_store.save(&secrets::redact(settings)) }
    pub fn persist_settings(&self, settings: Settings) -> AppResult<Settings> { let (_, saved) = self.update_settings(|_| Ok(settings))?; Ok(saved) }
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
/// 应用上次备份/加密迁移遗留的待生效文件（必须在加载设置与打开数据库之前执行）。
fn apply_pending_files(dir: &Path) -> AppResult<()> {
    let db_path = dir.join("shio.db");
    for pending in [dir.join("shio.db.migrating"), dir.join("shio.db.restore")] {
        if pending.is_file() { remove_database_files(&db_path); fs::rename(&pending, &db_path)?; }
    }
    let settings_restore = dir.join("settings.json.restore");
    if settings_restore.is_file() { replace_file(&settings_restore, &dir.join("settings.json"))?; }
    let audio_restore = dir.join("audio.restore");
    if audio_restore.is_dir() {
        let audio_dir = paths::audio_dir();
        fs::create_dir_all(&audio_dir)?;
        for entry in fs::read_dir(&audio_restore)? {
            let entry = entry?;
            if entry.path().is_file() { replace_file(&entry.path(), &audio_dir.join(entry.file_name()))?; }
        }
        let _ = fs::remove_dir_all(&audio_restore);
    }
    Ok(())
}
fn replace_file(source: &Path, target: &Path) -> AppResult<()> {
    if let Some(parent) = target.parent().filter(|path| !path.as_os_str().is_empty()) { fs::create_dir_all(parent)?; }
    match fs::remove_file(target) { Ok(()) => {}, Err(err) if err.kind() == ErrorKind::NotFound => {}, Err(err) => return Err(err.into()) }
    fs::rename(source, target)?;
    Ok(())
}
