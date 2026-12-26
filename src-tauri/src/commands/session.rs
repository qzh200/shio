//! 会话与管线命令：开始/停止、状态查询、连接测试与应用信息。

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::commands::settings::resolve_draft_settings;
use crate::domain::error::AppResult;
use crate::domain::settings::Settings;
use crate::domain::subtitle::{PipelinePhase, PipelineState};
use crate::paths;
use crate::providers::{AsrOutput, TranslateOutput};
use crate::state::AppState;

/// 应用版本与数据目录。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
}

/// `test_asr` 的返回结构（camelCase）。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrTestOutput {
    pub text: String,
    pub detected_language: Option<String>,
}

impl From<AsrOutput> for AsrTestOutput {
    fn from(output: AsrOutput) -> Self {
        Self {
            text: output.text,
            detected_language: output.detected_language,
        }
    }
}

/// `test_translation` 的返回结构（camelCase）。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationTestOutput {
    pub text: String,
    pub detected_source: Option<String>,
}

impl From<TranslateOutput> for TranslationTestOutput {
    fn from(output: TranslateOutput) -> Self {
        Self {
            text: output.text,
            detected_source: output.detected_source,
        }
    }
}

/// 按当前设置启动翻译会话，成功后显示悬浮窗。
pub async fn start_pipeline(app: &AppHandle, state: &AppState) -> AppResult<PipelineState> {
    let settings = state.settings.read().unwrap().clone();
    let next = state.pipeline.start(&settings).await?;
    if let Some(window) = app.get_webview_window("overlay") {
        let _ = window.show();
        crate::tray::refresh(app);
    }
    Ok(next)
}

/// 运行中则停止，否则启动；供托盘菜单复用。
pub async fn toggle_pipeline_session(
    app: &AppHandle,
    state: &AppState,
) -> AppResult<PipelineState> {
    if state.pipeline.state().running {
        state.pipeline.stop().await
    } else {
        start_pipeline(app, state).await
    }
}

/// 暂停/继续切换：暂停中则继续，运行中则暂停，空闲时忽略并返回当前状态。
pub async fn toggle_pause_pipeline(state: &AppState) -> AppResult<PipelineState> {
    let current = state.pipeline.state();
    if !current.running {
        return Ok(current);
    }
    if current.phase == PipelinePhase::Paused {
        state.pipeline.resume().await
    } else {
        state.pipeline.pause().await
    }
}

/// 测试类命令使用的设置：传入草稿则不落盘，直接使用草稿（空 API Key 沿用已保存密钥）；
/// 否则使用已保存设置。
fn resolve_test_settings(state: &AppState, draft: Option<Settings>) -> Settings {
    resolve_draft_settings(state, draft)
}

#[tauri::command]
pub async fn start_session(app: AppHandle, state: State<'_, AppState>) -> AppResult<PipelineState> {
    start_pipeline(&app, &state).await
}

#[tauri::command]
pub async fn stop_session(state: State<'_, AppState>) -> AppResult<PipelineState> {
    state.pipeline.stop().await
}

#[tauri::command]
pub async fn pause_session(state: State<'_, AppState>) -> AppResult<PipelineState> {
    state.pipeline.pause().await
}

#[tauri::command]
pub async fn resume_session(state: State<'_, AppState>) -> AppResult<PipelineState> {
    state.pipeline.resume().await
}

#[tauri::command]
pub fn pipeline_state(state: State<'_, AppState>) -> AppResult<PipelineState> {
    Ok(state.pipeline.state())
}

#[tauri::command]
pub async fn test_asr(
    state: State<'_, AppState>,
    settings: Option<Settings>,
) -> AppResult<AsrTestOutput> {
    let settings = resolve_test_settings(&state, settings);
    let output = state.pipeline.test_asr(&settings).await?;
    Ok(output.into())
}

#[tauri::command]
pub async fn test_translation(
    state: State<'_, AppState>,
    text: String,
    settings: Option<Settings>,
) -> AppResult<TranslationTestOutput> {
    let settings = resolve_test_settings(&state, settings);
    let output = state.pipeline.test_translation(&settings, &text).await?;
    Ok(output.into())
}

#[tauri::command]
pub fn app_info() -> AppResult<AppInfo> {
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        data_dir: paths::data_dir().display().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    #[test]
    fn test_commands_prefer_draft_without_persisting() {
        let dir = tempfile::tempdir().unwrap();
        let sink: crate::pipeline::EventSink = Arc::new(|_| {});
        let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();

        let saved = resolve_test_settings(&state, None);
        assert_eq!(saved.translation.target_language, "zh-CN");

        let mut draft = Settings::default();
        draft.translation.target_language = "ja".into();
        draft.translation.glossary = "Shio = 汐".into();
        let resolved = resolve_test_settings(&state, Some(draft));
        assert_eq!(resolved.translation.target_language, "ja");
        assert_eq!(resolved.translation.glossary, "Shio = 汐");

        // 草稿不落盘，也不修改内存中的已保存设置。
        assert_eq!(
            state.settings.read().unwrap().translation.target_language,
            "zh-CN"
        );
        assert_eq!(
            state.settings_store.load().translation.target_language,
            "zh-CN"
        );
        assert_eq!(state.settings_store.load().translation.glossary, "");
    }

    #[test]
    fn test_commands_resolve_stored_keys_for_blank_draft_keys() {
        use crate::domain::settings::TranslationProviderKind;
        use crate::storage::secrets::{MemorySecretStore, SecretStore, ACCOUNT_TRANSLATION_DEEPL};

        let dir = tempfile::tempdir().unwrap();
        let secrets = Arc::new(MemorySecretStore::new());
        secrets.set(ACCOUNT_TRANSLATION_DEEPL, "dl-stored").unwrap();
        let sink: crate::pipeline::EventSink = Arc::new(|_| {});
        let state =
            AppState::initialize_with_secrets(dir.path().to_path_buf(), sink, secrets).unwrap();

        let mut draft = Settings::default();
        draft.translation.provider = TranslationProviderKind::DeepL;
        draft.translation.deepl.api_key = "   ".into();
        let resolved = resolve_test_settings(&state, Some(draft));
        assert_eq!(resolved.translation.deepl.api_key, "dl-stored");

        let mut explicit = Settings::default();
        explicit.translation.provider = TranslationProviderKind::DeepL;
        explicit.translation.deepl.api_key = "dl-draft".into();
        let resolved = resolve_test_settings(&state, Some(explicit));
        assert_eq!(resolved.translation.deepl.api_key, "dl-draft");
    }
}
