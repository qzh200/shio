//! 应用全局状态：设置、历史库、管线服务与退出标记。

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, RwLock};

use crate::audio;
use crate::domain::error::AppResult;
use crate::domain::settings::Settings;
use crate::pipeline::{EventSink, PipelineService, ProviderFactory, SourceFactory};
use crate::storage::history_store::SqliteHistoryStore;
use crate::storage::settings_store::SettingsStore;

pub struct AppState {
    pub settings: RwLock<Settings>,
    pub settings_store: SettingsStore,
    pub history: Arc<SqliteHistoryStore>,
    pub pipeline: Arc<PipelineService>,
    pub quitting: AtomicBool,
}

impl AppState {
    /// 在 `data_dir` 下初始化设置、历史库与管线服务。
    pub fn initialize(data_dir: PathBuf, sink: EventSink) -> AppResult<Self> {
        let settings_store = SettingsStore::new(data_dir.join("settings.json"));
        let settings = settings_store.load();
        let history = Arc::new(SqliteHistoryStore::open(&data_dir.join("shio.db"))?);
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
            history,
            pipeline,
            quitting: AtomicBool::new(false),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::domain::settings::TranslationProviderKind;
    use crate::pipeline::EventSink;
    use crate::storage::history_store::HistoryStore;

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
}
