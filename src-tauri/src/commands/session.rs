use crate::commands::settings::resolve_draft_settings;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use crate::domain::stats::{AudioCaptureTestResult, MediaImportTask, MediaProgressPayload};
use crate::domain::subtitle::{LiveSessionOptions, PipelinePhase, PipelineState};
use crate::frontend_events::{PipelineErrorPayload, EVENT_MEDIA_PROGRESS, EVENT_PIPELINE_ERROR};
use crate::paths;
use crate::state::AppState;
use serde::Serialize;
use ts_rs::TS;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")]
pub struct AppInfo { pub version: String, pub data_dir: String }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")]
pub struct AsrTestOutput { pub text: String, pub detected_language: Option<String> }
#[derive(Clone, Debug, PartialEq, Serialize, TS)] #[serde(rename_all = "camelCase")]
pub struct TranslationTestOutput {
    pub text: String, pub detected_source: Option<String>, pub provider: Option<String>, pub tokens_in: Option<u32>, pub tokens_out: Option<u32>,
}
async fn start_pipeline<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, resume: bool, options: Option<LiveSessionOptions>) -> AppResult<PipelineState> {
    let next = state.start_live_session(resume, options).await?;
    if let Some(win) = app.get_webview_window("overlay") { let _ = win.show(); }
    Ok(next)
}
pub async fn toggle_pipeline_session_generic<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState) -> AppResult<PipelineState> {
    if state.pipeline.state().running { state.pipeline.stop().await } else { start_pipeline(app, state, false, None).await }
}
pub async fn toggle_pause_pipeline(state: &AppState) -> AppResult<PipelineState> {
    let cur = state.pipeline.state();
    if !cur.running { return Ok(cur); }
    // 重连中视为未暂停：切换会暂停（终止重连）而不是恢复。
    if cur.phase == PipelinePhase::Paused { state.pipeline.resume().await } else { state.pipeline.pause().await }
}
#[tauri::command]
pub async fn start_session(app: AppHandle, state: State<'_, AppState>, resume: bool, options: Option<LiveSessionOptions>) -> AppResult<PipelineState> {
    let next = start_pipeline(&app, &state, resume, options).await?;
    if app.get_webview_window("overlay").is_some() { crate::tray::refresh(&app); }
    Ok(next)
}
#[tauri::command]
pub async fn stop_session(state: State<'_, AppState>) -> AppResult<PipelineState> { state.pipeline.stop().await }
macro_rules! session_cmd { ($($name:ident => $m:ident),*) => { $(#[tauri::command] pub async fn $name(state: State<'_, AppState>) -> AppResult<PipelineState> { state.pipeline.$m().await })* }; }
session_cmd!(pause_session => pause, resume_session => resume);
#[tauri::command]
pub fn pipeline_state(state: State<'_, AppState>) -> AppResult<PipelineState> { Ok(state.pipeline.state()) }
#[tauri::command]
pub async fn test_asr(state: State<'_, AppState>, settings: Option<Settings>) -> AppResult<AsrTestOutput> {
    let output = state.pipeline.test_asr(&resolve_draft_settings(&state, settings)).await?; Ok(AsrTestOutput { text: output.text, detected_language: output.detected_language })
}
#[tauri::command]
pub async fn test_translation(state: State<'_, AppState>, text: String, settings: Option<Settings>) -> AppResult<TranslationTestOutput> {
    let output = state.pipeline.test_translation(&resolve_draft_settings(&state, settings), &text).await?; Ok(TranslationTestOutput { text: output.text, detected_source: output.detected_source, provider: output.provider, tokens_in: output.tokens_in, tokens_out: output.tokens_out })
}
#[tauri::command]
pub async fn test_audio_capture(state: State<'_, AppState>) -> AppResult<AudioCaptureTestResult> {
    let settings = state.settings.read().unwrap().clone(); state.pipeline.test_audio_capture(&settings).await
}
#[tauri::command]
pub fn app_info() -> AppResult<AppInfo> { Ok(AppInfo { version: env!("CARGO_PKG_VERSION").to_string(), data_dir: paths::data_dir().display().to_string() }) }
/// 导出会话录音（另存为 WAV）；会话没有录音时返回编码错误 `audio.no_audio`。
pub(crate) fn copy_session_audio(source: &std::path::Path, target: &std::path::Path) -> AppResult<()> {
    std::fs::copy(source, target).map(|_| ()).map_err(|err| AppError::Io(format!("导出录音失败：{err}")))
}
async fn export_session_audio_inner<R: tauri::Runtime>(app: &AppHandle<R>, session_id: i64) -> AppResult<Option<String>> {
    let source = paths::audio_dir().join(format!("session-{session_id}.wav")); if !source.is_file() { return Err(AppError::coded("audio.no_audio", "该会话没有保存录音文件")); }
    let picked = app.dialog().file().add_filter("WAV", &["wav"]).set_file_name(format!("shio-session-{session_id}.wav")).blocking_save_file();
    let Some(file_path) = picked else { return Ok(None) };
    let target = file_path.into_path().map_err(|err| AppError::Io(format!("保存路径无效：{err}")))?;
    let target_for_copy = target.clone();
    tauri::async_runtime::spawn_blocking(move || copy_session_audio(&source, &target_for_copy))
        .await.map_err(|err| AppError::Io(format!("导出录音任务异常终止：{err}")))??;
    Ok(Some(target.to_string_lossy().into_owned()))
}
#[tauri::command]
pub async fn export_session_audio(app: AppHandle, session_id: i64) -> AppResult<Option<String>> { export_session_audio_inner(&app, session_id).await }
/// 选择并导入离线媒体文件（mp3/wav/flac/ogg/m4a/aac/mp4），后台解码、识别、翻译并写入新会话；隐私模式下导入为临时会话，不进入历史列表。
async fn import_media_file_inner<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState) -> AppResult<Option<MediaImportTask>> {
    let picked = app.dialog().file().add_filter("音视频文件", &["mp3", "wav", "flac", "ogg", "m4a", "aac", "mp4"]).blocking_pick_file();
    let Some(file_path) = picked else { return Ok(None) };
    let path = file_path.into_path().map_err(|err| AppError::Io(format!("文件路径无效：{err}")))?;
    start_media_import(app, state, path).await
}
#[tauri::command]
pub async fn import_media_file(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<MediaImportTask>> { import_media_file_inner(&app, &state).await }
async fn start_media_import<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, path: std::path::PathBuf) -> AppResult<Option<MediaImportTask>> {
    let settings = state.settings.read().unwrap().clone();
    let file_name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| "media".to_string());
    let session_id = state.history.create_session(&settings.translation.source_language, &settings.translation.target_language)?;
    if !settings.history.enabled { state.history.mark_session_ephemeral(session_id)?; }
    if let Err(err) = state.history.rename_session(session_id, Some(&file_name)) { log::warn!("命名导入会话失败：{err}"); }
    let (task_id, cancel) = (uuid::Uuid::new_v4().to_string(), Arc::new(AtomicBool::new(false)));
    state.media_tasks.lock().unwrap().insert(task_id.clone(), cancel.clone());
    let (task, pipeline, task_id_for_log, task_app) = (MediaImportTask { task_id: task_id.clone(), session_id, file_name }, state.pipeline.clone(), task_id.clone(), app.clone());
    tauri::async_runtime::spawn(async move {
        let progress = { let app = task_app.clone(); Arc::new(move |payload: MediaProgressPayload| { let _ = app.emit(EVENT_MEDIA_PROGRESS, &payload); }) as Arc<dyn Fn(MediaProgressPayload) + Send + Sync> };
        let result = pipeline.import_media(task_id.clone(), session_id, path, settings, cancel, progress).await;
        let state = task_app.state::<AppState>();
        state.media_tasks.lock().unwrap().remove(&task_id);
        if let Err(err) = result {
            log::warn!("媒体导入任务 {task_id_for_log} 失败：{err}");
            let _ = task_app.emit(EVENT_PIPELINE_ERROR, PipelineErrorPayload { phase: "media".to_string(), message: err.to_string() });
        }
    });
    Ok(Some(task))
}
#[tauri::command]
pub fn cancel_media_import(state: State<'_, AppState>, task_id: String) -> bool {
    match state.media_tasks.lock().unwrap().get(&task_id) {
        Some(flag) => { flag.store(true, Ordering::SeqCst); true }
        None => false,
    }
}
/// 启动“检测到语音自动开始会话”后台监听线程；随 `audio.auto_start_on_voice` 设置动态启停。
type AutoSourceOpener<'a> = &'a dyn Fn(&crate::domain::settings::AudioSettings) -> AppResult<Box<dyn crate::audio::AudioSource + Send>>;
type AutoStartFn<'a, R> = &'a dyn Fn(&AppHandle<R>, &AppState) -> AppResult<()>;
const AUTO_START_FAILURE_BACKOFF_MS: u64 = 5000;
#[derive(Default)]
struct AutoStartWatch { source: Option<Box<dyn crate::audio::AudioSource + Send>>, source_key: String, voiced_ms: u32, sleep_ms: u64 }
/// 只有这些字段变化才需要重新打开采集源；阈值等参数每步实时读取，不触发重新打开设备。
fn auto_start_source_key(audio: &crate::domain::settings::AudioSettings) -> String {
    serde_json::to_string(&(&audio.source, &audio.device_id, &audio.mic_device_id, &audio.process_names, &audio.exclude_processes, audio.mic_gain, audio.echo_cancel)).unwrap_or_default()
}
/// 单步检测：返回 false 表示应用正在退出；`open` 与 `start` 允许注入以便测试。
fn auto_start_step<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, watch: &mut AutoStartWatch, open: AutoSourceOpener<'_>, start: AutoStartFn<'_, R>) -> bool {
    watch.sleep_ms = 0;
    if state.quitting.load(Ordering::SeqCst) { return false; }
    let settings = state.settings.read().unwrap().clone();
    let enabled = settings.audio.auto_start_on_voice && !state.pipeline.state().running;
    if !enabled { if let Some(mut opened) = watch.source.take() { opened.stop(); } watch.source_key.clear(); watch.voiced_ms = 0; return true; }
    let key = auto_start_source_key(&settings.audio);
    if watch.source.is_none() || watch.source_key != key {
        if let Some(mut opened) = watch.source.take() { opened.stop(); } watch.source_key = key;
        match open(&settings.audio) {
            Ok(opened) => watch.source = Some(opened),
            Err(err) => { log::debug!("自动开始监听打开采集源失败：{err}"); watch.sleep_ms = 1500; return true; }
        }
    }
    let Some(opened) = watch.source.as_mut() else { return true; };
    match opened.next_chunk() {
        Ok(Some(chunk)) => {
            let level = crate::audio::pcm::rms(&chunk); let chunk_ms = (chunk.len() as u64 * 1000 / u64::from(crate::audio::pcm::TARGET_SAMPLE_RATE)) as u32;
            if level >= settings.audio.threshold {
                watch.voiced_ms = watch.voiced_ms.saturating_add(chunk_ms.max(1));
                if watch.voiced_ms >= 300 {
                    if let Some(mut done) = watch.source.take() { done.stop(); } watch.voiced_ms = 0;
                    match start(app, state) {
                        Ok(()) => log::info!("检测到语音，已自动开始会话"),
                        Err(err) => { log::warn!("自动开始会话失败：{err}"); watch.sleep_ms = AUTO_START_FAILURE_BACKOFF_MS; }
                    }
                }
            } else { watch.voiced_ms = 0; }
        }
        Ok(None) => { watch.source = None; watch.sleep_ms = 300; }
        Err(err) => { log::debug!("自动开始监听读取失败：{err}"); watch.source = None; watch.sleep_ms = 500; }
    }
    true
}
pub fn spawn_auto_start_watcher<R: tauri::Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("shio-auto-start".into()).spawn(move || {
        let mut watch = AutoStartWatch::default();
        loop {
            std::thread::sleep(Duration::from_millis(150));
            let Some(state) = app.try_state::<AppState>() else { continue };
            let continue_running = auto_start_step(&app, &state, &mut watch, &crate::audio::open_source_for, &|app, state| tauri::async_runtime::block_on(start_pipeline(app, state, false, None)).map(|_| ()));
            if !continue_running { break; }
            if watch.sleep_ms > 0 { std::thread::sleep(Duration::from_millis(watch.sleep_ms)); }
        }
    });
    if let Err(err) = spawned { log::warn!("启动自动开始监听线程失败：{err}"); }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::Settings;
    use tauri::Manager;
    struct FakeSource { chunks: std::collections::VecDeque<AppResult<Option<Vec<f32>>>>, stopped: Arc<AtomicBool> }
    impl crate::audio::AudioSource for FakeSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> { if self.stopped.load(Ordering::SeqCst) { return Ok(None); } self.chunks.pop_front().unwrap_or(Ok(None)) }
        fn stop(&mut self) { self.stopped.store(true, Ordering::SeqCst); }
    }
    fn fake_source(chunks: Vec<AppResult<Option<Vec<f32>>>>) -> Box<dyn crate::audio::AudioSource + Send> { Box::new(FakeSource { chunks: chunks.into(), stopped: Arc::new(AtomicBool::new(false)) }) }
    fn tone(ms: u32) -> Vec<f32> { (0..(16 * ms)).map(|i| ((i as f32) * 0.17).sin() * 0.3).collect() }
    fn mock_state() -> (tempfile::TempDir, tauri::App<tauri::test::MockRuntime>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::initialize(dir.path().to_path_buf(), Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app(); app.manage(state); (dir, app, tempfile::tempdir().unwrap())
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn session_state_commands_and_media_tasks() {
        let (_dir, app, _) = mock_state();
        let st = app.state::<AppState>();
        let mut settings = Settings::default();
        settings.audio.auto_reconnect = false;
        settings.audio.source = crate::domain::settings::AudioSourceKind::Process;
        settings.audio.process_names = vec!["definitely-not-running-shio-test.exe".into()];
        settings.asr.provider = crate::domain::settings::AsrProviderKind::Sherpa;
        settings.asr.sherpa.model_dir = "Z:/missing-shio-x-asr".into();
        settings.translation.provider = crate::domain::settings::TranslationProviderKind::Custom;
        settings.translation.custom.url = "http://127.0.0.1:1/translate".into();
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        assert_eq!(pipeline_state(st.clone()).unwrap(), PipelineState::idle());
        assert_eq!(pause_session(st.clone()).await.unwrap().phase, PipelinePhase::Idle);
        assert_eq!(resume_session(st.clone()).await.unwrap().phase, PipelinePhase::Idle);
        assert_eq!(stop_session(st.clone()).await.unwrap().phase, PipelinePhase::Idle);
        assert!(test_asr(st.clone(), None).await.is_err());
        assert!(test_translation(st.clone(), "hello".into(), None).await.is_err());
        // 启动/停止（使用 production source 可能失败或成功；失败也覆盖错误路径）
        let started = start_pipeline(app.handle(), &st, false, None).await;
        let _ = started;
        let _ = stop_session(st.clone()).await;
        // 取消媒体导入任务
        let flag = Arc::new(AtomicBool::new(false));
        st.media_tasks.lock().unwrap().insert("task-x".into(), flag.clone());
        assert!(cancel_media_import(st.clone(), "task-x".into()));
        assert!(flag.load(Ordering::SeqCst));
        assert!(!cancel_media_import(st.clone(), "missing".into()));
        // start_media_import：无效路径解码失败后移除任务并删除会话
        let bad = _dir.path().join("bad.mp3"); std::fs::write(&bad, b"not audio").unwrap();
        let task = start_media_import(app.handle(), &st, bad).await.unwrap().unwrap();
        assert_eq!(task.file_name, "bad.mp3");
        let mut waited = 0;
        while st.media_tasks.lock().unwrap().contains_key(&task.task_id) && waited < 400 { tokio::time::sleep(std::time::Duration::from_millis(10)).await; waited += 1; }
        assert!(!st.media_tasks.lock().unwrap().contains_key(&task.task_id));
        assert!(st.history.list_sessions().unwrap().iter().all(|s| s.id != task.session_id));
        // 隐私模式导入：临时会话在失败后也被删除
        let mut hidden = st.settings.read().unwrap().clone(); hidden.history.enabled = false;
        st.update_settings(|_| Ok(hidden)).unwrap();
        let bad2 = _dir.path().join("bad2.wav"); std::fs::write(&bad2, b"bad").unwrap();
        let task2 = start_media_import(app.handle(), &st, bad2).await.unwrap().unwrap();
        let mut waited = 0;
        while st.media_tasks.lock().unwrap().contains_key(&task2.task_id) && waited < 400 { tokio::time::sleep(std::time::Duration::from_millis(10)).await; waited += 1; }
        assert!(st.history.list_sessions().unwrap().iter().all(|s| s.id != task2.session_id));
        // export_session_audio 缺少录音
        assert_eq!(export_session_audio_inner(app.handle(), 987_654).await.unwrap_err().code(), "audio.no_audio");
        let target = _dir.path().join("copied.wav");
        let audio_src = _dir.path().join("audio-src.wav"); std::fs::write(&audio_src, b"audio").unwrap();
        copy_session_audio(&audio_src, &target).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"audio");
        assert!(matches!(copy_session_audio(&audio_src, &_dir.path().join("missing/copied.wav")).unwrap_err(), AppError::Io(_)));
    }
    #[test]
    fn auto_start_step_covers_disable_sources_silence_voice_and_errors() {
        let (dir, app, _) = mock_state();
        let st = app.state::<AppState>();
        let mut watch = AutoStartWatch::default();
        let never_open = |_: &crate::domain::settings::AudioSettings| -> AppResult<Box<dyn crate::audio::AudioSource + Send>> { panic!("should not open") };
        let never_start = |_: &AppHandle<tauri::test::MockRuntime>, _: &AppState| -> AppResult<()> { Ok(()) };
        assert!(auto_start_step(app.handle(), &st, &mut watch, &never_open, &never_start));
        let mut settings = Settings::default(); settings.audio.auto_start_on_voice = true;
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        // 打开失败 -> 休眠 1500
        let fail_open = |_: &crate::domain::settings::AudioSettings| -> AppResult<Box<dyn crate::audio::AudioSource + Send>> { Err(AppError::Audio("no device".into())) };
        assert!(auto_start_step(app.handle(), &st, &mut watch, &fail_open, &never_start));
        assert_eq!(watch.sleep_ms, 1500);
        // 静音 -> voiced 0；持续语音 -> 达到阈值触发开始；启动失败记录日志
        let opened = Arc::new(AtomicBool::new(false)); let opened_flag = opened.clone();
        let open = move |_: &crate::domain::settings::AudioSettings| -> AppResult<Box<dyn crate::audio::AudioSource + Send>> { opened_flag.store(true, Ordering::SeqCst); Ok(fake_source(vec![Ok(Some(vec![0.0; 1600])), Ok(Some(tone(50))), Ok(Some(tone(300)))])) };
        let started = Arc::new(AtomicBool::new(false)); let started_flag = started.clone();
        let fail_start = move |_: &AppHandle<tauri::test::MockRuntime>, _: &AppState| -> AppResult<()> { started_flag.store(true, Ordering::SeqCst); Err(AppError::Validation("boom".into())) };
        assert!(auto_start_step(app.handle(), &st, &mut watch, &open, &fail_start));
        assert!(opened.load(Ordering::SeqCst));
        assert_eq!(watch.voiced_ms, 0);
        assert!(auto_start_step(app.handle(), &st, &mut watch, &open, &fail_start));
        assert_eq!(watch.voiced_ms, 50);
        assert!(auto_start_step(app.handle(), &st, &mut watch, &open, &fail_start));
        assert!(started.load(Ordering::SeqCst));
        assert!(watch.source.is_none());
        assert_eq!(watch.sleep_ms, AUTO_START_FAILURE_BACKOFF_MS);
        // 成功启动分支
        let ok_open = |_: &crate::domain::settings::AudioSettings| -> AppResult<Box<dyn crate::audio::AudioSource + Send>> { Ok(fake_source(vec![Ok(Some(tone(400)))])) };
        let ok_start = |_: &AppHandle<tauri::test::MockRuntime>, _: &AppState| -> AppResult<()> { Ok(()) };
        assert!(auto_start_step(app.handle(), &st, &mut watch, &ok_open, &ok_start));
        assert!(watch.source.is_none());
        // 无数据 -> sleep 300；错误 -> sleep 500
        let none_open = |_: &crate::domain::settings::AudioSettings| -> AppResult<Box<dyn crate::audio::AudioSource + Send>> { Ok(fake_source(vec![Ok(None)])) };
        assert!(auto_start_step(app.handle(), &st, &mut watch, &none_open, &ok_start));
        assert_eq!(watch.sleep_ms, 300);
        let err_open = |_: &crate::domain::settings::AudioSettings| -> AppResult<Box<dyn crate::audio::AudioSource + Send>> { Ok(fake_source(vec![Err(AppError::Audio("read failed".into()))])) };
        assert!(auto_start_step(app.handle(), &st, &mut watch, &err_open, &ok_start));
        assert_eq!(watch.sleep_ms, 500);
        // 阈值变化不重新打开采集源；影响采集源的设置变化才重新打开；关闭自动开始释放采集源
        let silent_open = |_: &crate::domain::settings::AudioSettings| -> AppResult<Box<dyn crate::audio::AudioSource + Send>> { Ok(fake_source((0..4).map(|_| Ok(Some(vec![0.0; 1600]))).collect())) };
        assert!(auto_start_step(app.handle(), &st, &mut watch, &silent_open, &ok_start));
        let mut threshold_changed = settings.clone(); threshold_changed.audio.threshold = 0.05;
        st.update_settings(|_| Ok(threshold_changed.clone())).unwrap();
        let reopen = Arc::new(AtomicBool::new(false)); let reopen_flag = reopen.clone();
        let reopen_open = move |_: &crate::domain::settings::AudioSettings| -> AppResult<Box<dyn crate::audio::AudioSource + Send>> { reopen_flag.store(true, Ordering::SeqCst); Ok(fake_source(vec![Ok(Some(vec![0.0; 1600]))])) };
        assert!(auto_start_step(app.handle(), &st, &mut watch, &reopen_open, &ok_start));
        assert!(!reopen.load(Ordering::SeqCst));
        let mut changed = threshold_changed.clone(); changed.audio.device_id = Some("mic-2".into());
        st.update_settings(|_| Ok(changed.clone())).unwrap();
        assert!(auto_start_step(app.handle(), &st, &mut watch, &reopen_open, &ok_start));
        assert!(reopen.load(Ordering::SeqCst));
        let mut off = changed.clone(); off.audio.auto_start_on_voice = false;
        st.update_settings(|_| Ok(off.clone())).unwrap();
        assert!(auto_start_step(app.handle(), &st, &mut watch, &reopen_open, &ok_start));
        assert!(watch.source.is_none() && watch.source_key.is_empty());
        st.quitting.store(true, Ordering::SeqCst);
        assert!(!auto_start_step(app.handle(), &st, &mut watch, &never_open, &never_start));
        let _ = dir;
    }
}
