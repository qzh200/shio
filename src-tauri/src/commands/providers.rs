use super::settings::{persist_settings, resolve_draft_settings};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::*;
use crate::frontend_events::{ModelDownloadPayload, EVENT_MODEL_DOWNLOAD};
use crate::paths;
use crate::providers::{self, expand_tilde};
use crate::providers::whisper_models::{self, WhisperModelStatus};
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;
type H = AppHandle;
type St<'a> = State<'a, AppState>;
type Res<T> = AppResult<T>;
type Str = String;
type OptSrc = Option<ModelDownloadSource>;
type OptSet = Option<Settings>;
type P = Path;
type Src = ModelDownloadSource;
type Bytes = (u64, u64);
type D = DataStats;
type Hist = dyn HistoryStore;
const DOWNLOAD_PROVIDER: &str = "whisper_download";
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadinessItem {
    pub ready: bool,
    pub detail: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineReadiness {
    pub asr: ReadinessItem,
    pub translation: ReadinessItem,
    pub issues: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataStats {
    pub db_size_bytes: u64,
    pub model_size_bytes: u64,
    pub models_downloaded: u32,
    pub session_count: u32,
    pub segment_count: u32,
}
fn derr(message: impl Into<String>) -> AppError {
    AppError::Provider { provider: DOWNLOAD_PROVIDER.into(), message: message.into() }
}
fn prog(app: &AppHandle, name: &str, downloaded: u64, total: u64, done: bool) {
    let payload = ModelDownloadPayload { name: name.to_string(), downloaded, total, done };
    if let Err(err) = app.emit(EVENT_MODEL_DOWNLOAD, payload) {
        log::warn!("发送模型下载进度事件失败：{err}");
    }
}
fn active(state: &AppState) -> PathBuf {
    expand_tilde(&state.settings.read().unwrap().asr.local.model_path)
}
#[tauri::command]
pub fn list_whisper_models(state: St<'_>) -> Res<Vec<WhisperModelStatus>> {
    let dir = paths::models_dir();
    let model = active(&state);
    Ok(whisper_models::list_models(&dir, &model))
}
fn delete_model_file(name: &str, active_path: &Path, models_dir: &Path) -> AppResult<()> {
    let spec = whisper_models::find_spec(name).ok_or_else(|| AppError::Validation(format!("未知的 Whisper 模型：{name}")))?;
    let target = models_dir.join(spec.file);
    if active_path == target {
        return Err(AppError::Validation("当前正在使用该模型，请先切换其他模型".into()));
    }
    if !target.is_file() {
        return Err(AppError::NotFound(format!("模型文件不存在：{}", spec.file)));
    }
    std::fs::remove_file(target)?;
    Ok(())
}
#[tauri::command]
pub fn delete_whisper_model(state: St<'_>, name: Str) -> Res<()> {
    delete_model_file(&name, &active(&state), &paths::models_dir())
}
pub(crate) fn size_within_tolerance(actual_bytes: u64, expected_mb: u32) -> bool {
    let expected = u64::from(expected_mb) * 1024 * 1024;
    (expected * 95 / 100..=expected * 105 / 100).contains(&actual_bytes)
}
pub(crate) fn sha256_file(path: &Path) -> AppResult<String> {
    let fail = |e: std::io::Error| derr(format!("读取模型文件失败：{e}"));
    let mut file = std::fs::File::open(path).map_err(fail)?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(fail)?;
    Ok(format!("{:x}", hasher.finalize()))
}
pub(crate) fn verify_model_file(path: &Path, expected_sha256: &str) -> AppResult<()> {
    let actual = sha256_file(path)?;
    if actual.eq_ignore_ascii_case(expected_sha256) {
        return Ok(());
    }
    Err(derr(format!("模型文件校验失败（SHA-256 不匹配）：期望 {expected_sha256}，实际 {actual}")))
}
struct DownloadGuard<'a> {
    state: &'a AppState,
    name: String,
}
impl Drop for DownloadGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut m) = self.state.downloading_models.lock() {
            m.remove(&self.name);
        }
    }
}
fn try_acquire_download<'a>(state: &'a AppState, name: &str) -> AppResult<DownloadGuard<'a>> {
    let mut m = state.downloading_models.lock().map_err(|_| AppError::Storage("模型下载状态锁已失效".into()))?;
    if !m.insert(name.to_string()) {
        return Err(AppError::Validation("该模型正在下载中".into()));
    }
    Ok(DownloadGuard { state, name: name.to_string() })
}
pub(crate) fn resolve_download_source(explicit: Option<Src>, saved: Src) -> Src {
    explicit.unwrap_or(saved)
}
#[tauri::command]
pub async fn download_whisper_model(app: H, state: St<'_>, name: Str, source: OptSrc) -> Res<Str> {
    let spec = whisper_models::find_spec(&name).ok_or_else(|| AppError::Validation(format!("未知的 Whisper 模型：{name}")))?;
    let _guard = try_acquire_download(state.inner(), &name)?;
    let saved = state.settings.read().unwrap().asr.local.download_source;
    let src = resolve_download_source(source, saved);
    let dir = paths::models_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let final_path = dir.join(spec.file);
    let part_path = dir.join(format!("{}.part", spec.file));
    let (downloaded, total) = match fetch(&app, state.inner(), &name, spec.file, &part_path, src).await {
        Ok(r) => r,
        Err(err) => {
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(err);
        }
    };
    let outcome: AppResult<()> = async {
        if !size_within_tolerance(downloaded, spec.size_mb) {
            return Err(derr("下载的模型大小与预期不符"));
        }
        verify_model_file(&part_path, spec.sha256)?;
        tokio::fs::rename(&part_path, &final_path).await.map_err(|err| derr(format!("保存模型文件失败：{err}")))
    }
    .await;
    if let Err(err) = outcome {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(err);
    }
    let final_path = final_path.to_string_lossy().into_owned();
    if !whisper_models::is_usable_model_file(&active(state.inner())) {
        let mut next = state.settings.read().unwrap().clone();
        next.asr.local.model_path = final_path.clone();
        if let Err(err) = persist_settings(&app, state.inner(), next) {
            log::warn!("自动切换当前 Whisper 模型失败：{err}");
        }
    }
    let total = if total == 0 { downloaded } else { total };
    prog(&app, &name, downloaded, total, true);
    Ok(final_path)
}
async fn fetch(app: &AppHandle, state: &AppState, n: &str, f: &str, p: &Path, src: Src) -> AppResult<Bytes> {
    let proxy = state.settings.read().unwrap().proxy.clone();
    let builder = reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(30 * 60));
    let client = providers::apply_proxy(builder, &proxy)?.build().map_err(|err| derr(format!("初始化下载客户端失败：{err}")))?;
    let response = client.get(whisper_models::model_url(f, src)).send().await.map_err(|err| derr(format!("请求下载地址失败：{err}")))?;
    let status = response.status();
    if !status.is_success() {
        return Err(derr(format!("下载服务返回 HTTP {}", status.as_u16())));
    }
    let total = response.content_length().unwrap_or(0);
    let mut stream = response.bytes_stream();
    let mut out = tokio::fs::File::create(p).await.map_err(|err| derr(format!("创建临时文件失败：{err}")))?;
    let mut downloaded: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| derr(format!("下载中断：{err}")))?;
        out.write_all(&chunk).await.map_err(|err| derr(format!("写入模型文件失败：{err}")))?;
        downloaded += chunk.len() as u64;
        prog(app, n, downloaded, total, false);
    }
    out.flush().await.map_err(|err| derr(format!("写入模型文件失败：{err}")))?;
    Ok((downloaded, total))
}
#[tauri::command]
pub fn engine_readiness(state: St<'_>, settings: OptSet) -> Res<EngineReadiness> {
    let resolved = resolve_draft_settings(&state, settings);
    Ok(evaluate_readiness(&resolved))
}
fn ri(ready: bool, ok: &str, no: &str) -> ReadinessItem {
    let detail = if ready { ok } else { no };
    ReadinessItem { ready, detail: detail.into() }
}
const ASR_DETAILS: [(&str, &str); 2] = [("本地 Whisper 模型已就绪", "缺少本地 Whisper 模型，请在设置中下载"), ("OpenAI 兼容识别已配置", "请填写 Base URL 与 API Key")];
const TR_DETAILS: [(&str, &str); 5] = [
    ("Google 翻译（免费端点）", ""),
    ("DeepL 已配置", "请填写 DeepL API Key"),
    ("Microsoft Translator 已配置", "请填写 API Key 与区域"),
    ("LLM 翻译已配置", "请填写 Base URL 与模型"),
    ("LibreTranslate 已配置", "请填写 Base URL"),
];
pub(crate) fn evaluate_readiness(settings: &Settings) -> EngineReadiness {
    let has = |v: &str| !v.trim().is_empty();
    let model = expand_tilde(&settings.asr.local.model_path);
    let oa = &settings.asr.openai;
    let (ready, idx) = match settings.asr.provider {
        AsrProviderKind::WhisperLocal => (whisper_models::is_usable_model_file(&model), 0),
        AsrProviderKind::OpenAi => (has(&oa.base_url) && has(&oa.api_key), 1),
    };
    let (ok, no) = ASR_DETAILS[idx];
    let asr = ri(ready, ok, no);
    let t = &settings.translation;
    let ms = &t.microsoft;
    let (ready, idx) = match t.provider {
        TranslationProviderKind::Google => (true, 0),
        TranslationProviderKind::DeepL => (has(&t.deepl.api_key), 1),
        TranslationProviderKind::Microsoft => (has(&ms.api_key) && has(&ms.region), 2),
        TranslationProviderKind::Llm => (has(&t.llm.base_url) && has(&t.llm.model), 3),
        TranslationProviderKind::LibreTranslate => (has(&t.libretranslate.base_url), 4),
    };
    let (ok, no) = TR_DETAILS[idx];
    let translation = ri(ready, ok, no);
    let issues = [("语音识别", &asr), ("翻译服务", &translation)].into_iter().filter(|(_, item)| !item.ready).map(|(label, item)| format!("{label}：{}", item.detail)).collect();
    EngineReadiness { asr, translation, issues }
}
#[tauri::command]
pub fn open_data_dir() -> Res<()> {
    open_in_file_manager(&paths::data_dir())
}
#[tauri::command]
pub fn open_logs_dir() -> Res<()> {
    let log = paths::log_path();
    let dir = log.parent().map(Path::to_path_buf).unwrap_or_else(paths::log_dir);
    open_in_file_manager(&dir)
}
pub(crate) fn compute_data_stats(db: &P, ms: &P, act: &P, hist: &Hist) -> AppResult<D> {
    let bytes = |p: &Path| std::fs::metadata(p).map(|m| if m.is_file() { m.len() } else { 0 }).unwrap_or(0);
    let db_bytes = |suffix: &str| {
        let mut name = db.as_os_str().to_os_string();
        name.push(suffix);
        bytes(Path::new(&name))
    };
    let models = whisper_models::list_models(ms, act);
    let dl: Vec<_> = models.iter().filter(|m| m.downloaded).collect();
    let sessions = hist.list_sessions()?;
    let segment_count = sessions.iter().fold(0u32, |n, s| n.saturating_add(s.segment_count));
    Ok(D {
        db_size_bytes: db_bytes("") + db_bytes("-wal") + db_bytes("-shm"),
        model_size_bytes: dl.iter().map(|m| m.size_bytes).sum(),
        models_downloaded: u32::try_from(dl.len()).unwrap_or(u32::MAX),
        session_count: u32::try_from(sessions.len()).unwrap_or(u32::MAX),
        segment_count,
    })
}
#[tauri::command]
pub fn data_stats(state: St<'_>) -> Res<DataStats> {
    compute_data_stats(&paths::db_path(), &paths::models_dir(), &active(&state), state.history.as_ref())
}
fn open_in_file_manager(path: &Path) -> AppResult<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(target_os = "windows")]
    let program = "explorer";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";
    std::process::Command::new(program).arg(path).spawn().map_err(|err| AppError::Io(format!("无法打开文件管理器：{err}")))?;
    Ok(())
}
