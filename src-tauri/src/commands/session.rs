use crate::commands::settings::resolve_draft_settings;
use crate::domain::error::AppResult;
use crate::domain::settings::Settings;
use crate::domain::subtitle::{PipelinePhase, PipelineState};
use crate::paths;
use crate::state::AppState;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
type H = AppHandle;
type St<'a> = State<'a, AppState>;
type Res<T> = AppResult<T>;
type Str = String;
type OptSet = Option<Settings>;
type TransOut = TranslationTestOutput;
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrTestOutput {
    pub text: String,
    pub detected_language: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationTestOutput {
    pub text: String,
    pub detected_source: Option<String>,
}
pub async fn start_pipeline(app: &AppHandle, state: &AppState) -> AppResult<PipelineState> {
    let settings = state.settings.read().unwrap().clone();
    let next = state.pipeline.start(&settings).await?;
    if let Some(win) = app.get_webview_window("overlay") {
        let _ = win.show();
        crate::tray::refresh(app);
    }
    Ok(next)
}
pub async fn toggle_pipeline_session(app: &AppHandle, state: &AppState) -> AppResult<PipelineState> {
    if state.pipeline.state().running {
        state.pipeline.stop().await
    } else {
        start_pipeline(app, state).await
    }
}
pub async fn toggle_pause_pipeline(state: &AppState) -> AppResult<PipelineState> {
    let cur = state.pipeline.state();
    if !cur.running {
        return Ok(cur);
    }
    if cur.phase == PipelinePhase::Paused {
        state.pipeline.resume().await
    } else {
        state.pipeline.pause().await
    }
}
fn resolve_test_settings(state: &AppState, draft: Option<Settings>) -> Settings {
    resolve_draft_settings(state, draft)
}
#[tauri::command]
pub async fn start_session(app: H, state: St<'_>) -> Res<PipelineState> {
    start_pipeline(&app, &state).await
}
macro_rules! session_cmd {
    ($($name:ident => $m:ident),* $(,)?) => {
        $(#[tauri::command]
        pub async fn $name(state: State<'_, AppState>) -> AppResult<PipelineState> {
            state.pipeline.$m().await
        })*
    };
}
session_cmd!(stop_session => stop, pause_session => pause, resume_session => resume);
#[tauri::command]
pub fn pipeline_state(state: St<'_>) -> Res<PipelineState> {
    Ok(state.pipeline.state())
}
#[tauri::command]
pub async fn test_asr(state: St<'_>, settings: OptSet) -> Res<AsrTestOutput> {
    let resolved = resolve_test_settings(&state, settings);
    let output = state.pipeline.test_asr(&resolved).await?;
    Ok(AsrTestOutput { text: output.text, detected_language: output.detected_language })
}
#[tauri::command]
pub async fn test_translation(state: St<'_>, text: Str, settings: OptSet) -> Res<TransOut> {
    let resolved = resolve_test_settings(&state, settings);
    let output = state.pipeline.test_translation(&resolved, &text).await?;
    Ok(TranslationTestOutput { text: output.text, detected_source: output.detected_source })
}
#[tauri::command]
pub fn app_info() -> Res<AppInfo> {
    Ok(AppInfo { version: env!("CARGO_PKG_VERSION").to_string(), data_dir: paths::data_dir().display().to_string() })
}
