//! 会话与管线命令：开始/停止、状态查询、连接测试与应用信息。

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::domain::error::AppResult;
use crate::domain::subtitle::PipelineState;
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

#[tauri::command]
pub async fn start_session(app: AppHandle, state: State<'_, AppState>) -> AppResult<PipelineState> {
    start_pipeline(&app, &state).await
}

#[tauri::command]
pub async fn stop_session(state: State<'_, AppState>) -> AppResult<PipelineState> {
    state.pipeline.stop().await
}

#[tauri::command]
pub fn pipeline_state(state: State<'_, AppState>) -> AppResult<PipelineState> {
    Ok(state.pipeline.state())
}

#[tauri::command]
pub async fn test_asr(state: State<'_, AppState>) -> AppResult<AsrTestOutput> {
    let settings = state.settings.read().unwrap().clone();
    let output = state.pipeline.test_asr(&settings).await?;
    Ok(output.into())
}

#[tauri::command]
pub async fn test_translation(
    state: State<'_, AppState>,
    text: String,
) -> AppResult<TranslationTestOutput> {
    let settings = state.settings.read().unwrap().clone();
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
