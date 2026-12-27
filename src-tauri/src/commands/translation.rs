//! 翻译辅助命令：翻译缓存清理。
use crate::state::AppState;
use tauri::State;
#[tauri::command]
pub fn clear_translation_cache(state: State<'_, AppState>) -> u32 { state.translation_cache.clear() }
#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;
    #[tokio::test]
    async fn cache_command() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::state::AppState::initialize(dir.path().to_path_buf(), std::sync::Arc::new(|_| {})).unwrap();
        state.translation_cache.put("k".into(), crate::providers::TranslateOutput::new("v", None, "p"));
        let app = tauri::test::mock_app(); app.manage(state);
        let st = app.state::<crate::state::AppState>();
        assert_eq!(clear_translation_cache(st.clone()), 1);
        assert_eq!(clear_translation_cache(st), 0);
    }
}
