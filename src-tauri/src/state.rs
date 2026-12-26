//! 应用全局状态：设置、历史库、管线服务与退出标记。

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex, RwLock};

use crate::audio;
use crate::domain::error::AppResult;
use crate::domain::settings::Settings;
use crate::pipeline::{EventSink, PipelineService, ProviderFactory, SourceFactory};
use crate::storage::history_store::{HistoryStore, SqliteHistoryStore};
use crate::storage::settings_store::SettingsStore;

pub struct AppState {
    pub settings: RwLock<Settings>,
    pub settings_store: SettingsStore,
    pub history: Arc<SqliteHistoryStore>,
    pub pipeline: Arc<PipelineService>,
    pub quitting: AtomicBool,
    /// 正在下载的模型 id 集合，防止同一模型并发下载。
    pub downloading_models: Mutex<HashSet<String>>,
    /// 悬浮窗移动防抖代数：每次移动递增，落盘任务据此丢弃过期写入。
    pub overlay_move_generation: AtomicU64,
    /// 设置写入互斥锁：串行化显式保存与悬浮窗移动防抖落盘。
    pub settings_write: Mutex<()>,
}

impl AppState {
    /// 在 `data_dir` 下初始化设置、历史库与管线服务。
    pub fn initialize(data_dir: PathBuf, sink: EventSink) -> AppResult<Self> {
        let settings_store = SettingsStore::new(data_dir.join("settings.json"));
        let settings = settings_store.load();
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
            history,
            pipeline,
            quitting: AtomicBool::new(false),
            downloading_models: Mutex::new(HashSet::new()),
            overlay_move_generation: AtomicU64::new(0),
            settings_write: Mutex::new(()),
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::domain::settings::TranslationProviderKind;
    use crate::pipeline::EventSink;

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
}
