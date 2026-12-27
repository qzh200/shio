use crate::commands::settings::resolve_draft_settings;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use crate::domain::stats::{AudioCaptureTestResult, MediaImportTask, MediaProgressPayload, ProviderStatus};
use crate::domain::subtitle::{PipelinePhase, PipelineState};
use crate::frontend_events::{PipelineErrorPayload, EVENT_MEDIA_PROGRESS, EVENT_PIPELINE_ERROR};
use crate::paths;
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;
use serde::Serialize;
use ts_rs::TS;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
type H = AppHandle;
type St<'a> = State<'a, AppState>;
type Res<T> = AppResult<T>;
type Str = String;
type OptSet = Option<Settings>;
type TransOut = TranslationTestOutput;
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AsrTestOutput {
    pub text: String,
    pub detected_language: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TranslationTestOutput {
    pub text: String,
    pub detected_source: Option<String>,
    pub provider: Option<String>,
    pub tokens_in: Option<u32>,
    pub tokens_out: Option<u32>,
}
pub async fn start_pipeline(app: &AppHandle, state: &AppState, resume: bool) -> AppResult<PipelineState> {
    let settings = state.settings.read().unwrap().clone();
    let next = state.pipeline.start(&settings, resume).await?;
    if let Some(win) = app.get_webview_window("overlay") {
        let _ = win.show();
        crate::tray::refresh(app);
    }
    Ok(next)
}
fn prune_after_stop(state: &AppState) {
    if let Err(err) = crate::commands::history::prune_with_settings(state) {
        log::warn!("停止会话后按保留策略清理历史失败：{err}");
    }
    persist_runtime_counters(state);
}
fn persist_runtime_counters(state: &AppState) {
    if let Err(err) = state.history.save_runtime_counters(&state.runtime_stats.counters()) {
        log::warn!("持久化运行时计数失败：{err}");
    }
}
pub async fn toggle_pipeline_session(app: &AppHandle, state: &AppState) -> AppResult<PipelineState> {
    if state.pipeline.state().running {
        let next = state.pipeline.stop().await?;
        prune_after_stop(state);
        Ok(next)
    } else {
        start_pipeline(app, state, false).await
    }
}
pub async fn toggle_pause_pipeline(state: &AppState) -> AppResult<PipelineState> {
    let cur = state.pipeline.state();
    if !cur.running {
        return Ok(cur);
    }
    // 重连中视为未暂停：切换会暂停（终止重连）而不是恢复。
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
pub async fn start_session(app: H, state: St<'_>, resume: bool) -> Res<PipelineState> {
    start_pipeline(&app, &state, resume).await
}
#[tauri::command]
pub async fn stop_session(state: St<'_>) -> Res<PipelineState> {
    let next = state.pipeline.stop().await?;
    prune_after_stop(&state);
    Ok(next)
}
macro_rules! session_cmd {
    ($($name:ident => $m:ident),* $(,)?) => {
        $(#[tauri::command]
        pub async fn $name(state: State<'_, AppState>) -> AppResult<PipelineState> {
            state.pipeline.$m().await
        })*
    };
}
session_cmd!(pause_session => pause, resume_session => resume);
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
    Ok(TranslationTestOutput {
        text: output.text,
        detected_source: output.detected_source,
        provider: output.provider,
        tokens_in: output.tokens_in,
        tokens_out: output.tokens_out,
    })
}
#[tauri::command]
pub async fn test_audio_capture(state: State<'_, AppState>) -> AppResult<AudioCaptureTestResult> {
    let settings = state.settings.read().unwrap().clone();
    state.pipeline.test_audio_capture(&settings).await
}
#[tauri::command]
pub fn app_info() -> Res<AppInfo> {
    Ok(AppInfo { version: env!("CARGO_PKG_VERSION").to_string(), data_dir: paths::data_dir().display().to_string() })
}
fn kind_name<T: Serialize>(value: &T) -> String {
    match serde_json::to_value(value) {
        Ok(serde_json::Value::String(name)) => name,
        _ => String::new(),
    }
}
/// 当前识别/翻译服务商与运行时健康（降级次数、失败次数、最近成功服务商）。
#[tauri::command]
pub fn provider_status(state: St<'_>) -> Res<ProviderStatus> {
    let settings = state.settings.read().unwrap().clone();
    let snapshot = state.runtime_stats.snapshot(0, 0, 0);
    Ok(ProviderStatus {
        asr: kind_name(&settings.asr.provider),
        translation: if settings.translation.enabled { kind_name(&settings.translation.provider) } else { "off".to_string() },
        last_provider: snapshot.last_provider,
        fallbacks: snapshot.fallbacks,
        failures: snapshot.provider_failures,
    })
}
/// 导出会话录音（另存为 WAV）；会话没有录音时返回编码错误 `audio.no_audio`。
#[tauri::command]
pub async fn export_session_audio(app: H, session_id: i64) -> Res<Option<String>> {
    let source = paths::audio_dir().join(format!("session-{session_id}.wav"));
    if !source.is_file() {
        return Err(AppError::coded("audio.no_audio", "该会话没有保存录音文件"));
    }
    let picked = app
        .dialog()
        .file()
        .add_filter("WAV", &["wav"])
        .set_file_name(format!("shio-session-{session_id}.wav"))
        .blocking_save_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let target = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    let target_for_copy = target.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::copy(&source, &target_for_copy).map(|_| ()).map_err(|err| AppError::Io(format!("导出录音失败：{err}")))
    })
    .await
    .map_err(|err| AppError::Io(format!("导出录音任务异常终止：{err}")))??;
    Ok(Some(target.to_string_lossy().into_owned()))
}
/// 选择并导入离线媒体文件（mp3/wav/flac/ogg/m4a/aac/mp4），后台解码、识别、翻译并写入新会话；
/// 隐私模式下导入为临时会话，不进入历史列表。
#[tauri::command]
pub async fn import_media_file(app: H, state: St<'_>) -> Res<Option<MediaImportTask>> {
    let picked = app
        .dialog()
        .file()
        .add_filter("音视频文件", &["mp3", "wav", "flac", "ogg", "m4a", "aac", "mp4"])
        .blocking_pick_file();
    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("文件路径无效：{err}")))?;
    let settings = state.settings.read().unwrap().clone();
    let file_name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| "media".to_string());
    let session_id = state
        .history
        .create_session(&settings.translation.source_language, &settings.translation.target_language)?;
    if !settings.history.enabled {
        state.history.mark_session_ephemeral(session_id)?;
    }
    if let Err(err) = state.history.rename_session(session_id, Some(&file_name)) {
        log::warn!("命名导入会话失败：{err}");
    }
    let task_id = uuid::Uuid::new_v4().to_string();
    let cancel = Arc::new(AtomicBool::new(false));
    state.media_tasks.lock().unwrap().insert(task_id.clone(), cancel.clone());
    let task = MediaImportTask { task_id: task_id.clone(), session_id, file_name };
    let pipeline = state.pipeline.clone();
    let task_id_for_log = task_id.clone();
    tauri::async_runtime::spawn(async move {
        let progress = {
            let app = app.clone();
            Arc::new(move |payload: MediaProgressPayload| {
                let _ = app.emit(EVENT_MEDIA_PROGRESS, &payload);
            }) as Arc<dyn Fn(MediaProgressPayload) + Send + Sync>
        };
        let result = pipeline.import_media(task_id.clone(), session_id, path, settings, cancel, progress).await;
        let state = app.state::<AppState>();
        state.media_tasks.lock().unwrap().remove(&task_id);
        if let Err(err) = result {
            log::warn!("媒体导入任务 {task_id_for_log} 失败：{err}");
            let _ = app.emit(EVENT_PIPELINE_ERROR, PipelineErrorPayload { phase: "media".to_string(), message: err.to_string() });
        }
    });
    Ok(Some(task))
}
#[tauri::command]
pub fn cancel_media_import(state: St<'_>, task_id: String) -> bool {
    let guard = state.media_tasks.lock().unwrap();
    match guard.get(&task_id) {
        Some(flag) => {
            flag.store(true, Ordering::SeqCst);
            true
        }
        None => false,
    }
}
/// 启动“检测到语音自动开始会话”后台监听线程；随 `audio.auto_start_on_voice` 设置动态启停。
pub fn spawn_auto_start_watcher(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("shio-auto-start".into()).spawn(move || {
        let mut source: Option<Box<dyn crate::audio::AudioSource + Send>> = None;
        let mut source_key = String::new();
        let mut voiced_ms = 0u32;
        loop {
            std::thread::sleep(Duration::from_millis(150));
            let Some(state) = app.try_state::<AppState>() else {
                continue;
            };
            if state.quitting.load(Ordering::SeqCst) {
                break;
            }
            let settings = state.settings.read().unwrap().clone();
            let enabled = settings.audio.auto_start_on_voice && !state.pipeline.state().running;
            if !enabled {
                if let Some(mut opened) = source.take() {
                    opened.stop();
                }
                source_key.clear();
                voiced_ms = 0;
                continue;
            }
            let key = serde_json::to_string(&(&settings.audio, &settings.proxy)).unwrap_or_default();
            if source.is_none() || source_key != key {
                if let Some(mut opened) = source.take() {
                    opened.stop();
                }
                source_key = key;
                match crate::audio::open_source_for(&settings.audio, &state.runtime_stats) {
                    Ok(opened) => source = Some(opened),
                    Err(err) => {
                        log::debug!("自动开始监听打开采集源失败：{err}");
                        std::thread::sleep(Duration::from_millis(1500));
                        continue;
                    }
                }
            }
            let Some(opened) = source.as_mut() else {
                continue;
            };
            match opened.next_chunk() {
                Ok(Some(chunk)) => {
                    let level = crate::audio::pcm::rms(&chunk);
                    let chunk_ms = (chunk.len() as u64 * 1000 / u64::from(crate::audio::pcm::TARGET_SAMPLE_RATE)) as u32;
                    if level >= settings.audio.threshold {
                        voiced_ms = voiced_ms.saturating_add(chunk_ms.max(1));
                        if voiced_ms >= 300 {
                            if let Some(mut done) = source.take() {
                                done.stop();
                            }
                            voiced_ms = 0;
                            match tauri::async_runtime::block_on(start_pipeline(&app, &state, false)) {
                                Ok(_) => log::info!("检测到语音，已自动开始会话"),
                                Err(err) => log::warn!("自动开始会话失败：{err}"),
                            }
                        }
                    } else {
                        voiced_ms = 0;
                    }
                }
                Ok(None) => {
                    source = None;
                    std::thread::sleep(Duration::from_millis(300));
                }
                Err(err) => {
                    log::debug!("自动开始监听读取失败：{err}");
                    source = None;
                    std::thread::sleep(Duration::from_millis(500));
                }
            }
        }
    });
    if let Err(err) = spawned {
        log::warn!("启动自动开始监听线程失败：{err}");
    }
}
