use super::settings::{emit_changed, persist_settings_redacted, resolve_draft_settings};
use crate::domain::error::{AppError, AppResult};
use crate::domain::model::{ModelFileSpec, SpeechModelKind, SpeechModelSpec, SpeechModelStatus};
use crate::domain::settings::*;
use crate::frontend_events::{ModelDownloadPayload, EVENT_MODEL_DOWNLOAD};
use crate::paths;
use crate::providers::model_catalog;
use crate::providers::{self, expand_tilde, whisper_models};
use crate::state::AppState;
use crate::storage::history_store::SqliteHistoryStore;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;
const DOWNLOAD_PROVIDER: &str = "model_download";
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")]
pub struct ReadinessIssue { pub section: String, pub code: String, pub detail: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")]
pub struct ReadinessItem { pub ready: bool, pub code: String, pub detail: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")]
pub struct EngineReadiness { pub asr: ReadinessItem, pub translation: ReadinessItem, pub issues: Vec<ReadinessIssue> }
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")]
pub struct DataStats { pub db_size_bytes: u64, pub model_size_bytes: u64, pub models_downloaded: u32, pub session_count: u32, pub segment_count: u32 }
fn derr(message: impl Into<String>) -> AppError { AppError::Provider { provider: DOWNLOAD_PROVIDER.into(), message: message.into(), retryable: false } }
fn prog<R: tauri::Runtime>(app: &AppHandle<R>, name: &str, downloaded: u64, total: u64, done: bool) {
    let payload = ModelDownloadPayload { name: name.to_string(), downloaded, total, done };
    if let Err(err) = app.emit(EVENT_MODEL_DOWNLOAD, payload) { log::warn!("发送模型下载进度事件失败：{err}"); }
}
fn active(state: &AppState) -> PathBuf { expand_tilde(&state.settings.read().unwrap().asr.local.model_path) }
pub(crate) fn list_speech_models_in(models_dir: &Path, settings: &Settings) -> Vec<SpeechModelStatus> {
    let (active_whisper, sherpa_dir) = (expand_tilde(&settings.asr.local.model_path), expand_tilde(&settings.asr.sherpa.model_dir));
    model_catalog::specs().iter().map(|spec| {
        let dir = model_catalog::model_dir_in(models_dir, spec);
        let active = match spec.kind {
            SpeechModelKind::Whisper => spec.files.first().map(|f| model_catalog::model_file_path_in(models_dir, spec, &f.file_name) == active_whisper).unwrap_or(false),
            SpeechModelKind::Sherpa => dir == sherpa_dir,
        };
        let size_bytes = spec.files.iter().filter_map(|f| std::fs::metadata(model_catalog::model_file_path_in(models_dir, spec, &f.file_name)).ok()).filter(|m| m.is_file()).map(|m| m.len()).sum();
        SpeechModelStatus { id: spec.id.clone(), kind: spec.kind, label: spec.label.clone(), dir: dir.to_string_lossy().into_owned(), downloaded: model_catalog::is_downloaded_in(models_dir, spec), size_bytes, active }
    }).collect()
}
#[tauri::command]
pub fn list_speech_models(state: State<'_, AppState>) -> Vec<SpeechModelStatus> {
    let settings = state.settings.read().unwrap().clone();
    list_speech_models_in(&paths::models_dir(), &settings)
}
fn saved_source(settings: &Settings, kind: SpeechModelKind) -> ModelDownloadSource { match kind { SpeechModelKind::Sherpa => settings.asr.sherpa.download_source, SpeechModelKind::Whisper => settings.asr.local.download_source } }
pub(crate) fn delete_speech_model_in(models_dir: &Path, state: &AppState, id: &str) -> AppResult<()> {
    let Some(spec) = model_catalog::find_spec(id) else { return Err(AppError::Validation(format!("未知的模型：{id}"))); };
    let dir = model_catalog::model_dir_in(models_dir, spec);
    let in_use = {
        let s = state.settings.read().unwrap();
        match spec.kind {
            SpeechModelKind::Whisper => { let a = expand_tilde(&s.asr.local.model_path); spec.files.iter().any(|f| model_catalog::model_file_path_in(models_dir, spec, &f.file_name) == a) }
            SpeechModelKind::Sherpa => expand_tilde(&s.asr.sherpa.model_dir) == dir,
        }
    };
    if in_use { return Err(AppError::Validation("当前正在使用该模型，请先切换其他模型".into())); }
    let existing: Vec<PathBuf> = spec.files.iter().map(|f| model_catalog::model_file_path_in(models_dir, spec, &f.file_name)).filter(|p| p.is_file()).collect();
    if existing.is_empty() { return Err(AppError::NotFound(format!("模型文件不存在：{}", spec.id))); }
    if spec.kind == SpeechModelKind::Whisper { for path in existing { std::fs::remove_file(path)?; } } else { std::fs::remove_dir_all(&dir)?; }
    Ok(())
}
#[tauri::command]
pub fn delete_speech_model(state: State<'_, AppState>, id: String) -> AppResult<()> { delete_speech_model_in(&paths::models_dir(), state.inner(), &id) }
pub(crate) fn sha256_file(path: &Path) -> AppResult<String> {
    let fail = |e: std::io::Error| derr(format!("读取模型文件失败：{e}"));
    let (mut file, mut hasher) = (std::fs::File::open(path).map_err(fail)?, Sha256::new());
    std::io::copy(&mut file, &mut hasher).map_err(fail)?; Ok(format!("{:x}", hasher.finalize()))
}
pub(crate) fn verify_model_file(path: &Path, expected_sha256: &str) -> AppResult<()> {
    let actual = sha256_file(path)?;
    if actual.eq_ignore_ascii_case(expected_sha256) { return Ok(()); }
    Err(derr(format!("模型文件校验失败（SHA-256 不匹配）：期望 {expected_sha256}，实际 {actual}")))
}
struct DownloadGuard<'a> { state: &'a AppState, name: String }
impl Drop for DownloadGuard<'_> { fn drop(&mut self) { if let Ok(mut m) = self.state.downloading_models.lock() { m.remove(&self.name); } } }
fn try_acquire_download<'a>(state: &'a AppState, name: &str) -> AppResult<DownloadGuard<'a>> {
    let mut m = state.downloading_models.lock().map_err(|_| AppError::Storage("模型下载状态锁已失效".into()))?;
    if !m.insert(name.to_string()) { return Err(AppError::Validation("该模型正在下载中".into())); }
    Ok(DownloadGuard { state, name: name.to_string() })
}
pub(crate) fn resolve_download_source(explicit: Option<ModelDownloadSource>, saved: ModelDownloadSource) -> ModelDownloadSource { explicit.unwrap_or(saved) }
struct DownloadProgress<'a, R: tauri::Runtime> { app: &'a AppHandle<R>, name: &'a str, done: u64, total: u64 }
async fn fetch_file<R: tauri::Runtime>(client: &reqwest::Client, url: &str, part_path: &Path, progress: &mut DownloadProgress<'_, R>, expected_file: u64) -> AppResult<u64> {
    let response = client.get(url).send().await.map_err(|err| derr(format!("请求下载地址失败：{}", providers::network_error_message(&err))))?;
    let status = response.status(); if !status.is_success() { return Err(derr(format!("下载服务返回 HTTP {}", status.as_u16()))); }
    progress.total = progress.total.saturating_sub(expected_file) + response.content_length().unwrap_or(expected_file);
    let mut stream = response.bytes_stream();
    let mut out = tokio::fs::File::create(part_path).await.map_err(|err| derr(format!("创建临时文件失败：{err}")))?;
    let mut file_bytes: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| derr(format!("下载中断：{}", providers::network_error_message(&err))))?;
        out.write_all(&chunk).await.map_err(|err| derr(format!("写入模型文件失败：{err}")))?;
        let len = chunk.len() as u64; file_bytes += len; progress.done += len;
        prog(progress.app, progress.name, progress.done, progress.total.max(progress.done), false);
    }
    out.flush().await.map_err(|err| derr(format!("写入模型文件失败：{err}")))?; Ok(file_bytes)
}
/// 从官方 tar.bz2 归档解出模型文件：只取清单里的相对路径（归档顶层目录已去掉，保留 tokenizer/ 等子目录），逐个校验大小与 SHA256 后移入模型目录。
pub(crate) fn extract_model_archive(archive_path: &Path, dir: &Path, spec: &SpeechModelSpec) -> AppResult<()> {
    let temp = dir.join(".extract");
    if temp.exists() { std::fs::remove_dir_all(&temp)?; }
    std::fs::create_dir_all(&temp)?;
    let result: AppResult<()> = (|| {
        let decoder = bzip2::read::BzDecoder::new(std::fs::File::open(archive_path)?);
        let mut tar = tar::Archive::new(decoder);
        let wanted: std::collections::HashSet<&str> = spec.files.iter().map(|f| f.file_name.as_str()).collect();
        for entry in tar.entries()? {
            let mut entry = entry?;
            if !entry.header().entry_type().is_file() { continue; }
            let path = entry.path()?;
            // k2-fsa 归档都带一个顶层模型目录；去掉顶层后按清单里的相对路径匹配（支持 tokenizer/xxx）。
            let rel: PathBuf = if path.components().count() > 1 { path.components().skip(1).collect() } else { path.to_path_buf() };
            let Some(rel_name) = rel.to_str().map(|name| name.replace('\\', "/")) else { continue; };
            if !wanted.contains(rel_name.as_str()) { continue; }
            let out_path = temp.join(&rel_name);
            if let Some(parent) = out_path.parent() { std::fs::create_dir_all(parent)?; }
            let mut out = std::fs::File::create(&out_path)?;
            std::io::copy(&mut entry, &mut out)?;
        }
        for file in &spec.files {
            let extracted = temp.join(&file.file_name);
            let actual = std::fs::metadata(&extracted).map_err(|_| derr(format!("模型归档缺少文件：{}", file.file_name)))?.len();
            if !model_catalog::size_within_tolerance(actual, file.bytes) { return Err(derr(format!("模型归档中的 {} 大小与预期不符", file.file_name))); }
            if let Some(expected) = file.sha256.as_deref() { verify_model_file(&extracted, expected)?; }
            let dest = dir.join(&file.file_name);
            if let Some(parent) = dest.parent() { std::fs::create_dir_all(parent)?; }
            std::fs::rename(&extracted, dest)?;
        }
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&temp);
    result
}
pub(crate) async fn download_speech_model_inner<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, id: &str, spec: &SpeechModelSpec, source: Option<ModelDownloadSource>, dir: &Path, url_for: impl Fn(&SpeechModelSpec, &ModelFileSpec, ModelDownloadSource) -> String) -> AppResult<String> {
    let _guard = try_acquire_download(state, id)?;
    let (src, proxy) = { let s = state.settings.read().unwrap(); (resolve_download_source(source, saved_source(&s, spec.kind)), s.proxy.clone()) };
    tokio::fs::create_dir_all(dir).await?;
    let builder = reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(120 * 60));
    let client = providers::apply_proxy(builder, &proxy)?.build().map_err(|err| derr(format!("初始化下载客户端失败：{err}")))?;
    let archive = model_catalog::archive_download(spec, src);
    let mut progress = DownloadProgress { app, name: id, done: 0, total: archive.as_ref().map_or_else(|| spec.files.iter().map(|f| f.bytes).sum(), |archive| archive.bytes) };
    if let Some(archive) = archive {
        // 官方源：下载 tar.bz2 归档，校验归档本身后只解出模型文件。
        let archive_path = dir.join(format!("{}.part", archive.file_name));
        let archive_bytes = match fetch_file(&client, archive.url, &archive_path, &mut progress, archive.bytes).await {
            Ok(bytes) => bytes,
            Err(err) => { let _ = tokio::fs::remove_file(&archive_path).await; return Err(err); }
        };
        let outcome: AppResult<()> = (|| {
            if archive_bytes != archive.bytes { return Err(derr(format!("下载的文件 {} 大小与预期不符", archive.file_name))); }
            verify_model_file(&archive_path, archive.sha256)?;
            extract_model_archive(&archive_path, dir, spec)
        })();
        let _ = tokio::fs::remove_file(&archive_path).await;
        outcome?;
    } else {
        for file in &spec.files {
            let (url, final_path, part_path) = (url_for(spec, file, src), dir.join(&file.file_name), dir.join(format!("{}.part", file.file_name)));
            if let Some(parent) = final_path.parent() { tokio::fs::create_dir_all(parent).await?; }
            if let Ok(meta) = tokio::fs::metadata(&final_path).await {
                if meta.is_file() && model_catalog::size_within_tolerance(meta.len(), file.bytes) {
                    progress.done = progress.done.saturating_add(file.bytes);
                    prog(app, id, progress.done, progress.total.max(progress.done), false);
                    continue;
                }
            }
            let file_bytes = match fetch_file(&client, &url, &part_path, &mut progress, file.bytes).await {
                Ok(bytes) => bytes,
                Err(err) => { let _ = tokio::fs::remove_file(&part_path).await; return Err(err); }
            };
            let outcome: AppResult<()> = async {
                if !model_catalog::size_within_tolerance(file_bytes, file.bytes) { return Err(derr(format!("下载的文件 {} 大小与预期不符", file.file_name))); }
                if let Some(expected) = file.sha256.as_deref() { verify_model_file(&part_path, expected)?; }
                tokio::fs::rename(&part_path, &final_path).await.map_err(|err| derr(format!("保存模型文件失败：{err}")))
            }.await;
            if let Err(err) = outcome { let _ = tokio::fs::remove_file(&part_path).await; return Err(err); }
        }
    }
    let downloaded_path = if spec.kind == SpeechModelKind::Sherpa { dir.to_path_buf() } else { spec.files.first().map(|f| dir.join(&f.file_name)).unwrap_or_else(|| dir.to_path_buf()) };
    let path_str = downloaded_path.to_string_lossy().into_owned();
    if spec.kind == SpeechModelKind::Whisper && !whisper_models::is_usable_model_file(&active(state)) {
        let mut next = state.settings.read().unwrap().clone(); next.asr.local.model_path = path_str.clone();
        match persist_settings_redacted(state, next) { Ok(saved) => emit_changed(app, &saved), Err(err) => log::warn!("自动切换当前 Whisper 模型失败：{err}") }
    } else if spec.kind == SpeechModelKind::Sherpa {
        // 当前配置的流式模型可用时不自动切换：下载/更新不应改变正在使用的识别模型。
        let current = state.settings.read().unwrap().clone();
        let current_dir = expand_tilde(&current.asr.sherpa.model_dir);
        if !crate::providers::asr_sherpa::is_usable_model_dir(&current_dir) {
            let mut next = current; next.asr.sherpa.model_dir = path_str.clone();
            match persist_settings_redacted(state, next) { Ok(saved) => emit_changed(app, &saved), Err(err) => log::warn!("自动切换 Sherpa 模型目录失败：{err}") }
        }
    }
    prog(app, id, progress.done, progress.total.max(progress.done), true); Ok(path_str)
}
async fn download_speech_model_generic<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, id: &str, source: Option<ModelDownloadSource>) -> AppResult<String> {
    let spec: &'static SpeechModelSpec = model_catalog::find_spec(id).ok_or_else(|| AppError::Validation(format!("未知的模型：{id}")))?;
    let dir = model_catalog::model_dir(spec);
    download_speech_model_inner(app, state, id, spec, source, &dir, model_catalog::file_url).await
}
#[tauri::command]
pub async fn download_speech_model(app: AppHandle, state: State<'_, AppState>, id: String, source: Option<ModelDownloadSource>) -> AppResult<String> {
    let path = download_speech_model_generic(&app, state.inner(), &id, source).await?;
    crate::tray::refresh(&app);
    Ok(path)
}
/// 从 NVIDIA wheel（zip）里解出全部 DLL 到运行库目录（只保留文件名，忽略 wheel 内路径）。
pub(crate) fn extract_wheel_dlls(wheel_path: &Path, dest: &Path) -> AppResult<()> {
    let file = std::fs::File::open(wheel_path).map_err(|err| derr(format!("打开运行库归档失败：{err}")))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|err| derr(format!("读取运行库归档失败：{err}")))?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|err| derr(format!("读取运行库归档失败：{err}")))?;
        let entry_name = entry.name().to_string();
        let Some(name) = Path::new(&entry_name).file_name().and_then(|name| name.to_str()).map(str::to_string) else { continue; };
        if !name.to_ascii_lowercase().ends_with(".dll") { continue; }
        let mut out = std::fs::File::create(dest.join(&name)).map_err(|err| derr(format!("写入运行库 {name} 失败：{err}")))?;
        std::io::copy(&mut entry, &mut out).map_err(|err| derr(format!("解压运行库 {name} 失败：{err}")))?;
    }
    Ok(())
}
/// 确保 runtime 目录下 CUDA 12 / cuDNN 9 运行库完整（GPU 加速用）：逐个下载 wheel、校验 SHA-256 后解出 DLL。已完整时直接返回 false。
pub(crate) async fn ensure_cuda_runtime_inner<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, runtime_dir: &Path, wheels: &[model_catalog::CudaRuntimeWheel], url_for: impl Fn(&model_catalog::CudaRuntimeWheel) -> String) -> AppResult<bool> {
    if crate::providers::asr_sherpa::cuda_runtime_missing_in(std::slice::from_ref(&runtime_dir.to_path_buf())).is_empty() { return Ok(false); }
    let _guard = try_acquire_download(state, "cuda-runtime")?;
    tokio::fs::create_dir_all(runtime_dir).await?;
    let proxy = state.settings.read().unwrap().proxy.clone();
    let builder = reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(120 * 60));
    let client = providers::apply_proxy(builder, &proxy)?.build().map_err(|err| derr(format!("初始化下载客户端失败：{err}")))?;
    let temp = runtime_dir.join(".download");
    let _ = tokio::fs::remove_dir_all(&temp).await;
    tokio::fs::create_dir_all(&temp).await?;
    let mut progress = DownloadProgress { app, name: "cuda-runtime", done: 0, total: wheels.iter().map(|wheel| wheel.bytes).sum() };
    let outcome: AppResult<()> = async {
        for wheel in wheels {
            let wheel_path = temp.join(&wheel.file_name);
            let bytes = fetch_file(&client, &url_for(wheel), &wheel_path, &mut progress, wheel.bytes).await?;
            if bytes != wheel.bytes { return Err(derr(format!("下载的文件 {} 大小与预期不符", wheel.file_name))); }
            verify_model_file(&wheel_path, &wheel.sha256)?;
            extract_wheel_dlls(&wheel_path, runtime_dir)?;
            let _ = tokio::fs::remove_file(&wheel_path).await;
        }
        let missing = crate::providers::asr_sherpa::cuda_runtime_missing_in(std::slice::from_ref(&runtime_dir.to_path_buf()));
        if !missing.is_empty() { return Err(derr(format!("GPU 运行库不完整，缺少：{}", missing.join("、")))); }
        Ok(())
    }.await;
    let _ = tokio::fs::remove_dir_all(&temp).await;
    match &outcome {
        Ok(()) => prog(app, "cuda-runtime", progress.total.max(progress.done), progress.total.max(progress.done), true),
        Err(_) => prog(app, "cuda-runtime", 0, 0, true),
    }
    outcome?;
    Ok(true)
}
#[cfg(windows)]
#[tauri::command]
pub async fn download_cuda_runtime(app: AppHandle, state: State<'_, AppState>) -> AppResult<bool> {
    // 系统或 PATH 里已有完整 CUDA 12 / cuDNN 9 时无需下载。
    if crate::providers::asr_sherpa::cuda_runtime_missing_in(&crate::providers::asr_sherpa::cuda_search_dirs()).is_empty() { return Ok(false); }
    ensure_cuda_runtime_inner(&app, state.inner(), &model_catalog::cuda_runtime_dir_in(&state.data_dir), model_catalog::cuda_runtime_wheels(), |wheel| wheel.url.clone()).await
}
#[cfg(not(windows))]
#[tauri::command]
pub async fn download_cuda_runtime(_app: AppHandle, _state: State<'_, AppState>) -> AppResult<bool> {
    Err(derr("GPU 加速目前仅支持 Windows"))
}

#[tauri::command]
pub fn engine_readiness(state: State<'_, AppState>, settings: Option<Settings>) -> AppResult<EngineReadiness> { Ok(evaluate_readiness(&resolve_draft_settings(&state, settings))) }
fn ri(ready: bool, ok_code: &str, ok_detail: &str, no_code: &str, no_detail: &str) -> ReadinessItem {
    let (code, detail) = if ready { (ok_code, ok_detail) } else { (no_code, no_detail) };
    ReadinessItem { ready, code: code.into(), detail: detail.into() }
}
const ASR_READINESS: [(&str, &str, &str, &str); 3] = [
    ("asr.model_ready", "模型已就绪", "asr.model_missing", "尚未下载模型，请在设置中下载"),
    ("asr.config_ready", "服务已配置", "asr.config_missing", "请填写服务地址与 API Key"),
    ("asr.sherpa_ready", "模型已就绪", "asr.sherpa_missing", "尚未下载本地识别模型，请在设置中下载"),
];
fn translation_readiness(t: &TranslationSettings) -> ReadinessItem {
    if !t.enabled { return ReadinessItem { ready: true, code: "translation.disabled".into(), detail: "翻译已关闭（仅识别）".into() }; }
    let has = |v: &str| !v.trim().is_empty();
    let (ready, ok, missing_code, no) = match t.provider {
        TranslationProviderKind::Google => (true, "可直接使用", "", ""), TranslationProviderKind::DeepL => (has(&t.deepl.api_key), "密钥已配置", "translation.deepl_key_missing", "请填写 DeepL API Key"),
        TranslationProviderKind::Llm => (has(&t.llm.base_url) && has(&t.llm.model), "服务地址与模型已配置", "translation.llm_config_missing", "请填写服务地址与模型"),
        TranslationProviderKind::Custom => (has(&t.custom.url), "服务地址已配置", "translation.custom_url_missing", "请填写自定义服务地址"),
    };
    ReadinessItem { ready, code: if ready { "translation.ready" } else { missing_code }.into(), detail: if ready { ok } else { no }.into() }
}
pub(crate) fn evaluate_readiness(settings: &Settings) -> EngineReadiness {
    let has = |v: &str| !v.trim().is_empty();
    let (model, oa) = (expand_tilde(&settings.asr.local.model_path), &settings.asr.openai);
    let sherpa_dir = expand_tilde(&settings.asr.sherpa.model_dir);
    let sherpa_ready = crate::providers::asr_sherpa::is_usable_model_dir(&sherpa_dir);
    let (ready, idx) = match settings.asr.provider {
        AsrProviderKind::WhisperLocal => (whisper_models::is_usable_model_file(&model), 0), AsrProviderKind::OpenAi => (has(&oa.base_url) && has(&oa.api_key), 1), AsrProviderKind::Sherpa => (sherpa_ready, 2),
    };
    let (ok_code, ok_detail, no_code, no_detail) = ASR_READINESS[idx];
    let (asr, translation) = (ri(ready, ok_code, ok_detail, no_code, no_detail), translation_readiness(&settings.translation));
    let issues = [("asr", &asr), ("translation", &translation)].into_iter().filter(|(_, item)| !item.ready)
        .map(|(section, item)| ReadinessIssue { section: section.into(), code: item.code.clone(), detail: item.detail.clone() }).collect();
    EngineReadiness { asr, translation, issues }
}
#[tauri::command]
pub fn open_data_dir() -> AppResult<()> { open_in_file_manager(&paths::data_dir()) }
#[tauri::command]
pub fn open_logs_dir() -> AppResult<()> {
    let log = paths::log_path();
    open_in_file_manager(&log.parent().map(Path::to_path_buf).unwrap_or_else(paths::log_dir))
}
pub(crate) fn compute_data_stats(db: &Path, hist: &SqliteHistoryStore) -> AppResult<DataStats> {
    let bytes = |p: &Path| std::fs::metadata(p).map(|m| if m.is_file() { m.len() } else { 0 }).unwrap_or(0);
    let db_bytes = |suffix: &str| { let mut name = db.as_os_str().to_os_string(); name.push(suffix); bytes(Path::new(&name)) };
    let (mut model_size_bytes, mut models_downloaded) = (0u64, 0u32);
    for spec in model_catalog::specs().iter().filter(|spec| model_catalog::is_downloaded(spec)) {
        models_downloaded = models_downloaded.saturating_add(1);
        model_size_bytes += spec.files.iter().filter_map(|f| std::fs::metadata(model_catalog::model_file_path(spec, &f.file_name)).ok()).map(|m| m.len()).sum::<u64>();
    }
    let sessions = hist.list_sessions()?; let segment_count = sessions.iter().fold(0u32, |n, s| n.saturating_add(s.segment_count));
    Ok(DataStats {
        db_size_bytes: db_bytes("") + db_bytes("-wal") + db_bytes("-shm"), model_size_bytes, models_downloaded,
        session_count: u32::try_from(sessions.len()).unwrap_or(u32::MAX), segment_count,
    })
}
#[tauri::command]
pub fn data_stats(state: State<'_, AppState>) -> AppResult<DataStats> { compute_data_stats(&paths::db_path(), state.history.as_ref()) }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::{AsrProviderKind, TranslationProviderKind, TranslationSettings};
    use crate::providers::model_catalog::X_ASR_ZH_EN_MODEL_ID;
    use crate::providers::whisper_models::MIN_MODEL_BYTES;
    fn write_model(path: &Path, len: usize) { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(path, vec![0u8; len]).unwrap(); }
    fn ready_settings() -> (tempfile::TempDir, Settings) {
        let dir = tempfile::tempdir().unwrap(); let mut s = Settings::default(); s.asr.provider = AsrProviderKind::WhisperLocal; s.translation.enabled = true;
        s.asr.local.model_path = { let p = dir.path().join("ggml-large-v3-turbo-q5_0.bin"); write_model(&p, MIN_MODEL_BYTES as usize); p }.to_string_lossy().into_owned(); (dir, s)
    }
    fn code(item: &ReadinessItem, ready: bool, code: &str) { assert_eq!((item.ready, item.code.as_str()), (ready, code)); }
    #[test]
    fn readiness_rules_and_serialization() { let (dir, mut s) = ready_settings(); let missing = dir.path().join("missing.bin"); s.asr.local.model_path = missing.to_string_lossy().into_owned();
        let report = evaluate_readiness(&s); code(&report.asr, false, "asr.model_missing"); assert_eq!((report.asr.detail.as_str(), report.translation.ready, report.translation.code.as_str(), report.translation.detail.as_str()), ("尚未下载模型，请在设置中下载", true, "translation.ready", "可直接使用"));
        assert_eq!(report.issues, vec![ReadinessIssue { section: "asr".into(), code: "asr.model_missing".into(), detail: "尚未下载模型，请在设置中下载".into() }]); write_model(&missing, MIN_MODEL_BYTES as usize); let report = evaluate_readiness(&s); code(&report.asr, true, "asr.model_ready"); assert_eq!((report.asr.detail.as_str(), report.issues.len(), serde_json::to_value(&report).unwrap()["asr"]["code"].as_str()), ("模型已就绪", 0, Some("asr.model_ready")));
        s.asr.provider = AsrProviderKind::OpenAi; s.asr.openai.api_key = "  ".into(); code(&evaluate_readiness(&s).asr, false, "asr.config_missing"); s.asr.openai.base_url = "https://example.com/v1".into(); s.asr.openai.api_key = "sk-test".into(); code(&evaluate_readiness(&s).asr, true, "asr.config_ready");

        s.asr.provider = AsrProviderKind::Sherpa; s.asr.sherpa.model_dir = dir.path().join("missing-sherpa").to_string_lossy().into_owned();
        let report = evaluate_readiness(&s); code(&report.asr, false, "asr.sherpa_missing"); assert_eq!(report.asr.detail, "尚未下载本地识别模型，请在设置中下载");
        let legacy = dir.path().join("legacy-x-asr"); for name in ["encoder.int8.onnx", "decoder.onnx", "joiner.int8.onnx", "tokens.txt"] { write_model(&legacy.join(name), 1); }
        s.asr.sherpa.model_dir = legacy.to_string_lossy().into_owned(); code(&evaluate_readiness(&s).asr, false, "asr.sherpa_missing");
        let x_asr = dir.path().join("x-asr"); for name in ["encoder-epoch-99-avg-1.int8.onnx", "decoder-epoch-99-avg-1.onnx", "joiner-epoch-99-avg-1.int8.onnx", "tokens.txt"] { write_model(&x_asr.join(name), 1); }
        s.asr.sherpa.model_dir = x_asr.to_string_lossy().into_owned(); code(&evaluate_readiness(&s).asr, true, "asr.sherpa_ready");
        let qwen3 = dir.path().join("qwen3"); for name in ["conv_frontend.onnx", "encoder.int8.onnx", "decoder.int8.onnx", "tokenizer/vocab.json", "tokenizer/merges.txt"] { write_model(&qwen3.join(name), 1); }
        s.asr.sherpa.model_dir = qwen3.to_string_lossy().into_owned(); code(&evaluate_readiness(&s).asr, true, "asr.sherpa_ready");
        let (_dir, mut s) = ready_settings(); s.translation.enabled = false; let report = evaluate_readiness(&s); code(&report.translation, true, "translation.disabled"); assert_eq!(report.translation.detail, "翻译已关闭（仅识别）"); s.translation.enabled = true; type Case = (TranslationProviderKind, &'static str, &'static str, fn(&mut Settings)); let cases: [Case; 4] = [
            (TranslationProviderKind::DeepL, "translation.deepl_key_missing", "请填写 DeepL API Key", |s| s.translation.deepl.api_key = " key ".into()),
            (TranslationProviderKind::Llm, "translation.llm_config_missing", "请填写服务地址与模型", |s| { s.translation.llm.base_url = "http://localhost:11434/v1".into(); s.translation.llm.model = "model".into(); }),
            (TranslationProviderKind::Custom, "translation.custom_url_missing", "请填写自定义服务地址", |s| s.translation.custom.url = "https://example.com/translate".into()),
            (TranslationProviderKind::Google, "translation.ready", "可直接使用", |_| {}),
        ];
        for (kind, missing_code, missing_detail, fill) in cases {
            s.translation = TranslationSettings::default(); s.translation.enabled = true; s.translation.provider = kind;
            if kind == TranslationProviderKind::Llm { s.translation.llm.base_url = " ".into(); }
            if kind == TranslationProviderKind::Google {
                let report = evaluate_readiness(&s); assert_eq!((report.translation.ready, report.translation.code.as_str(), report.translation.detail.as_str(), report.issues.len()), (true, missing_code, missing_detail, 0), "{kind:?}");
                continue;
            }
            let report = evaluate_readiness(&s); assert_eq!((report.translation.ready, report.translation.code.as_str(), report.translation.detail.as_str(), report.issues.len()), (false, missing_code, missing_detail, 1), "{kind:?}");
            fill(&mut s); let report = evaluate_readiness(&s); assert!(report.translation.ready && report.translation.code == "translation.ready" && report.issues.is_empty(), "{kind:?}");
        }
    }
    #[test]
    fn model_verification_tolerance() { let dir = tempfile::tempdir().unwrap(); let path = dir.path().join("ggml-test.bin.part"); std::fs::write(&path, b"hello world").unwrap();
        let expected = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"; assert_eq!(sha256_file(&path).unwrap(), expected); verify_model_file(&path, &expected.to_uppercase()).unwrap();
        assert!(matches!(verify_model_file(&path, &"0".repeat(64)).unwrap_err(), AppError::Provider { provider, message, .. } if provider == DOWNLOAD_PROVIDER && message.contains("SHA-256"))); let mb = 75u64 * 1024 * 1024; assert!(model_catalog::size_within_tolerance(mb, mb) && model_catalog::size_within_tolerance(mb * 95 / 100, mb) && !model_catalog::size_within_tolerance(mb * 94 / 100, mb) && !model_catalog::size_within_tolerance(0, mb));
    }
    #[test]
    fn download_guard_and_data_stats() { let dir = tempfile::tempdir().unwrap(); let state = AppState::initialize(dir.path().to_path_buf(), std::sync::Arc::new(|_| {})).unwrap();         let guard = try_acquire_download(&state, X_ASR_ZH_EN_MODEL_ID).unwrap();
        assert!(matches!(try_acquire_download(&state, X_ASR_ZH_EN_MODEL_ID), Err(AppError::Validation(message)) if message == "该模型正在下载中")); drop(try_acquire_download(&state, "large-v3-turbo").unwrap()); drop(guard); try_acquire_download(&state, X_ASR_ZH_EN_MODEL_ID).unwrap();
        let db = dir.path().join("shio.db"); let history = SqliteHistoryStore::open(&db, None).unwrap(); let session = history.create_session("en", "zh-CN").unwrap();
        history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 1, original: "hello", translated: Some("你好"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), duration_ms: 500, latency_ms: 10, edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        let stats = compute_data_stats(&db, &history).unwrap(); assert_eq!((stats.session_count, stats.segment_count, stats.db_size_bytes > 0), (1, 1, true));
    }

    use crate::domain::settings::ModelDownloadSource;
    use tauri::Manager;
    fn mock_state(dir: &tempfile::TempDir) -> (tauri::App<tauri::test::MockRuntime>, tempfile::TempDir) {
        let state = AppState::initialize(dir.path().to_path_buf(), std::sync::Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app(); app.manage(state); (app, tempfile::tempdir().unwrap())
    }
    fn sparse(path: &Path, len: u64) { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); let file = std::fs::File::create(path).unwrap(); file.set_len(len).unwrap(); }
    fn fill_spec(root: &Path, spec: &SpeechModelSpec) -> PathBuf {
        let dir = model_catalog::model_dir_in(root, spec);
        for file in &spec.files { std::fs::create_dir_all(&dir).unwrap(); sparse(&dir.join(&file.file_name), file.bytes); }
        dir
    }
    #[test]
    fn list_and_delete_speech_models() {
        let models = tempfile::tempdir().unwrap();
        let root = models.path();
        let turbo = model_catalog::find_spec("large-v3-turbo").unwrap();
        let turbo_path = model_catalog::model_file_path_in(root, turbo, "ggml-large-v3-turbo-q5_0.bin");
        sparse(&turbo_path, 547 * 1024 * 1024);
        let x_asr = model_catalog::find_spec(X_ASR_ZH_EN_MODEL_ID).unwrap();
        let x_asr_dir = fill_spec(root, x_asr);
        let mut settings = Settings::default();
        settings.asr.local.model_path = turbo_path.to_string_lossy().into_owned();
        settings.asr.sherpa.model_dir = x_asr_dir.to_string_lossy().into_owned();
        let listed = list_speech_models_in(root, &settings);
        assert_eq!(listed.len(), 4);
        let turbo_status = listed.iter().find(|m| m.id == "large-v3-turbo").unwrap();
        assert!(turbo_status.active && turbo_status.downloaded && turbo_status.size_bytes == 547 * 1024 * 1024);
        let x_asr_status = listed.iter().find(|m| m.id == X_ASR_ZH_EN_MODEL_ID).unwrap();
        assert!(x_asr_status.active && x_asr_status.downloaded && x_asr_status.size_bytes == x_asr.files.iter().map(|f| f.bytes).sum::<u64>());
        // 删除规则
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = mock_state(&dir);
        let st = app.state::<AppState>();
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        assert!(matches!(delete_speech_model_in(root, &st, "large-v3-turbo").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(delete_speech_model_in(root, &st, X_ASR_ZH_EN_MODEL_ID).unwrap_err(), AppError::Validation(_)));
        assert!(matches!(delete_speech_model_in(root, &st, "not-a-model").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(delete_speech_model_in(root, &st, "base").unwrap_err(), AppError::Validation(_)));
        settings.asr.local.model_path = root.join("other.bin").to_string_lossy().into_owned();
        settings.asr.sherpa.model_dir = root.join("other-sherpa").to_string_lossy().into_owned();
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        delete_speech_model_in(root, &st, "large-v3-turbo").unwrap();
        assert!(!turbo_path.exists());
        delete_speech_model_in(root, &st, X_ASR_ZH_EN_MODEL_ID).unwrap();
        assert!(!x_asr_dir.exists());
        assert!(matches!(delete_speech_model_in(root, &st, "large-v3-turbo").unwrap_err(), AppError::NotFound(_)));
        assert_eq!(resolve_download_source(None, ModelDownloadSource::Mirror), ModelDownloadSource::Mirror);
        assert_eq!(resolve_download_source(Some(ModelDownloadSource::Official), ModelDownloadSource::Mirror), ModelDownloadSource::Official);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn state_commands() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = mock_state(&dir);
        let st = app.state::<AppState>();
        let _ = engine_readiness(st.clone(), None).unwrap();
        let _ = data_stats(st.clone()).unwrap();
        let _ = list_speech_models(st.clone());
        let err = download_speech_model_generic(app.handle(), &st, "unknown", None).await.unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn download_inner_success_verification_and_error_paths() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = mock_state(&dir);
        let st = app.state::<AppState>();
        let server = wiremock::MockServer::start().await;
        let body = b"model-content-1234";
        wiremock::Mock::given(wiremock::matchers::method("GET")).and(wiremock::matchers::path("/missing.bin")).respond_with(wiremock::ResponseTemplate::new(404)).with_priority(1).mount(&server).await;
        wiremock::Mock::given(wiremock::matchers::method("GET")).respond_with(wiremock::ResponseTemplate::new(200).set_body_bytes(body)).with_priority(5).mount(&server).await;
        let spec = |kind: SpeechModelKind, file_name: &str, sha256: Option<&str>, bytes: u64| SpeechModelSpec { id: "test-model".into(), kind, label: "Test".into(), size_mb: 0, files: vec![ModelFileSpec { file_name: file_name.into(), url_name: file_name.into(), size_mb: 0, bytes, sha256: sha256.map(str::to_string) }] };
        let url_for = |_: &SpeechModelSpec, file: &ModelFileSpec, _: ModelDownloadSource| format!("{}/{}", server.uri(), file.file_name);
        let models_dir = dir.path().join("models");
        st.update_settings(|s| { let mut n = s.clone(); n.asr.local.model_path = dir.path().join("missing-active.bin").to_string_lossy().into_owned(); Ok(n) }).unwrap();
        // Whisper 下载成功并自动切换当前模型
        let whisper = spec(SpeechModelKind::Whisper, "ggml-test.bin", None, 0);
        let path = download_speech_model_inner(app.handle(), &st, "test-model", &whisper, None, &models_dir, url_for).await.unwrap();
        assert_eq!(path, models_dir.join("ggml-test.bin").to_string_lossy());
        assert_eq!(st.settings.read().unwrap().asr.local.model_path, path);
        assert!(models_dir.join("ggml-test.bin").is_file());
        // 嵌套文件路径（Qwen3-ASR 1.7B 的 tokenizer/…）会自动创建父目录
        let nested = SpeechModelSpec { id: "test-model".into(), kind: SpeechModelKind::Sherpa, label: "Test".into(), size_mb: 0, files: vec![ModelFileSpec { file_name: "tokenizer/vocab.json".into(), url_name: "tokenizer/vocab.json".into(), size_mb: 0, bytes: 0, sha256: None }] };
        let nested_dir = dir.path().join("nested-model");
        let nested_path = download_speech_model_inner(app.handle(), &st, "test-model", &nested, None, &nested_dir, url_for).await.unwrap();
        assert_eq!(nested_path, nested_dir.to_string_lossy());
        assert!(nested_dir.join("tokenizer/vocab.json").is_file());
        // 已可用的当前模型不会再次自动切换
        let usable_path = models_dir.join("usable.bin"); sparse(&usable_path, whisper_models::MIN_MODEL_BYTES);
        st.update_settings(|s| { let mut n = s.clone(); n.asr.local.model_path = usable_path.to_string_lossy().into_owned(); Ok(n) }).unwrap();
        let whisper2 = spec(SpeechModelKind::Whisper, "ggml-test2.bin", None, 0);
        let path2 = download_speech_model_inner(app.handle(), &st, "test-model", &whisper2, Some(ModelDownloadSource::Mirror), &models_dir, url_for).await.unwrap();
        assert_ne!(st.settings.read().unwrap().asr.local.model_path, path2);
        // SHA 校验通过/失败
        let good_sha = format!("{:x}", Sha256::digest(body));
        let verified = spec(SpeechModelKind::Whisper, "ggml-verify.bin", Some(&good_sha), 0);
        assert!(download_speech_model_inner(app.handle(), &st, "test-model", &verified, None, &models_dir, url_for).await.is_ok());
        let bad_sha = spec(SpeechModelKind::Whisper, "ggml-badsha.bin", Some(&"0".repeat(64)), 0);
        let err = download_speech_model_inner(app.handle(), &st, "test-model", &bad_sha, None, &models_dir, url_for).await.unwrap_err();
        assert!(err.to_string().contains("SHA-256"));
        assert!(!models_dir.join("ggml-badsha.bin.part").exists());
        // 大小不符
        let wrong_size = spec(SpeechModelKind::Whisper, "ggml-size.bin", None, 1024 * 1024);
        let err = download_speech_model_inner(app.handle(), &st, "test-model", &wrong_size, None, &models_dir, url_for).await.unwrap_err();
        assert!(err.to_string().contains("大小与预期不符"));
        // HTTP 404 与网络错误
        let missing = spec(SpeechModelKind::Whisper, "missing.bin", None, 0);
        assert!(download_speech_model_inner(app.handle(), &st, "test-model", &missing, None, &models_dir, url_for).await.unwrap_err().to_string().contains("HTTP 404"));
        let network = spec(SpeechModelKind::Whisper, "ggml-net.bin", None, 0);
        let bad_url = |_: &SpeechModelSpec, _: &ModelFileSpec, _: ModelDownloadSource| "http://127.0.0.1:1/never".to_string();
        assert!(download_speech_model_inner(app.handle(), &st, "test-model", &network, None, &models_dir, bad_url).await.is_err());
        // 目录创建失败
        let blocker = dir.path().join("blocker"); std::fs::write(&blocker, b"file").unwrap();
        assert!(download_speech_model_inner(app.handle(), &st, "test-model", &network, None, &blocker, url_for).await.is_err());
        // 代理错误
        let mut settings = st.settings.read().unwrap().clone(); settings.proxy.mode = ProxyMode::Custom; settings.proxy.url = "http://[invalid".into();
        *st.settings.write().unwrap() = settings;
        assert!(download_speech_model_inner(app.handle(), &st, "test-model", &network, None, &models_dir, url_for).await.is_err());
        let mut settings = st.settings.read().unwrap().clone(); settings.proxy = ProxySettings::default();
        *st.settings.write().unwrap() = settings;
        // 重复下载守卫
        let _guard = try_acquire_download(&st, "test-model").unwrap();
        assert!(download_speech_model_inner(app.handle(), &st, "test-model", &whisper, None, &models_dir, url_for).await.is_err());
        drop(_guard);
        // Sherpa 模型：当前模型不可用时下载后自动切换
        st.update_settings(|s| { let mut n = s.clone(); n.asr.sherpa.model_dir = dir.path().join("missing-sherpa").to_string_lossy().into_owned(); Ok(n) }).unwrap();
        let sherpa = spec(SpeechModelKind::Sherpa, "tokens.txt", None, 0);
        let sherpa_dir = dir.path().join("x-asr-model");
        std::fs::create_dir_all(&sherpa_dir).unwrap();
        for (name, content) in [("encoder-epoch-99-avg-1.int8.onnx", b"e".as_slice()), ("decoder-epoch-99-avg-1.onnx", b"d"), ("joiner-epoch-99-avg-1.int8.onnx", b"j"), ("tokens.txt", b"tok")] { std::fs::write(sherpa_dir.join(name), content).unwrap(); }
        let path = download_speech_model_inner(app.handle(), &st, "test-model", &sherpa, None, &sherpa_dir, url_for).await.unwrap();
        assert_eq!(path, sherpa_dir.to_string_lossy());
        assert_eq!(st.settings.read().unwrap().asr.sherpa.model_dir, path);
        // 当前模型已可用：下载其他模型不再改变正在使用的模型目录
        let other_dir = dir.path().join("other-sherpa-model");
        let path = download_speech_model_inner(app.handle(), &st, "test-model", &sherpa, None, &other_dir, url_for).await.unwrap();
        assert_eq!(path, other_dir.to_string_lossy());
        assert_eq!(st.settings.read().unwrap().asr.sherpa.model_dir, sherpa_dir.to_string_lossy());
        // 已存在且大小合格的文件跳过下载，不发起网络请求
        let skip_dir = dir.path().join("skip-model");
        std::fs::create_dir_all(&skip_dir).unwrap();
        std::fs::write(skip_dir.join("tokens.txt"), b"existing").unwrap();
        let skip_spec = spec(SpeechModelKind::Sherpa, "tokens.txt", None, 8);
        assert_eq!(download_speech_model_inner(app.handle(), &st, "test-model", &skip_spec, None, &skip_dir, bad_url).await.unwrap(), skip_dir.to_string_lossy());
    }
    #[test]
    fn extract_archive_keeps_only_listed_files_and_verifies_them() {
        let dir = tempfile::tempdir().unwrap();
        let archive_path = dir.path().join("model.tar.bz2");
        let (encoder, tokens, vocab) = (b"encoder-bytes".to_vec(), b"tokens-bytes".to_vec(), b"{\"vocab\":1}".to_vec());
        {
            let file = std::fs::File::create(&archive_path).unwrap();
            let mut builder = tar::Builder::new(bzip2::write::BzEncoder::new(file, bzip2::Compression::default()));
            for (name, content) in [("model/encoder.int8.onnx", encoder.as_slice()), ("model/tokens.txt", tokens.as_slice()), ("model/tokenizer/vocab.json", vocab.as_slice()), ("model/README.md", b"ignore".as_slice()), ("model/test_wavs/0.wav", b"wav".as_slice())] {
                let mut header = tar::Header::new_gnu(); header.set_size(content.len() as u64); header.set_mode(0o644); header.set_cksum();
                builder.append_data(&mut header, name, content).unwrap();
            }
            builder.finish().unwrap();
        }
        let spec_for = |encoder_sha: Option<&str>| SpeechModelSpec { id: "test-model".into(), kind: SpeechModelKind::Sherpa, label: "Test".into(), size_mb: 0, files: vec![
            ModelFileSpec { file_name: "encoder.int8.onnx".into(), url_name: "encoder.int8.onnx".into(), size_mb: 0, bytes: encoder.len() as u64, sha256: encoder_sha.map(str::to_string) },
            ModelFileSpec { file_name: "tokens.txt".into(), url_name: "tokens.txt".into(), size_mb: 0, bytes: tokens.len() as u64, sha256: None },
            ModelFileSpec { file_name: "tokenizer/vocab.json".into(), url_name: "tokenizer/vocab.json".into(), size_mb: 0, bytes: vocab.len() as u64, sha256: None },
        ] };
        let target = dir.path().join("target");
        let good_sha = format!("{:x}", Sha256::digest(&encoder));
        extract_model_archive(&archive_path, &target, &spec_for(Some(&good_sha))).unwrap();
        assert_eq!((std::fs::read(target.join("encoder.int8.onnx")).unwrap(), std::fs::read(target.join("tokens.txt")).unwrap(), std::fs::read(target.join("tokenizer/vocab.json")).unwrap()), (encoder.clone(), tokens.clone(), vocab.clone()));
        assert!(!target.join("README.md").exists() && !target.join("test_wavs").exists() && !target.join(".extract").exists());
        // 校验失败：不落盘并清理临时目录
        let bad = dir.path().join("bad");
        let err = extract_model_archive(&archive_path, &bad, &spec_for(Some(&"0".repeat(64)))).unwrap_err();
        assert!(err.to_string().contains("SHA-256") && !bad.join("encoder.int8.onnx").exists() && !bad.join(".extract").exists());
        // 归档缺少清单文件
        let missing = SpeechModelSpec { id: "test-model".into(), kind: SpeechModelKind::Sherpa, label: "Test".into(), size_mb: 0, files: vec![ModelFileSpec { file_name: "absent.onnx".into(), url_name: "absent.onnx".into(), size_mb: 0, bytes: 10, sha256: None }] };
        assert!(extract_model_archive(&archive_path, &dir.path().join("missing"), &missing).unwrap_err().to_string().contains("缺少文件"));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn cuda_runtime_download_extracts_dlls_and_verifies_sha() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = mock_state(&dir);
        let st = app.state::<AppState>();
        let mut buffer = std::io::Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default();
            for dll in crate::providers::asr_sherpa::CUDA_RUNTIME_DLLS {
                writer.start_file(format!("nvidia/pkg/bin/{dll}"), options).unwrap();
                writer.write_all(dll.as_bytes()).unwrap();
            }
            writer.start_file("nvidia/pkg/README.txt", options).unwrap();
            writer.write_all(b"ignore").unwrap();
            writer.finish().unwrap();
        }
        let wheel_bytes = buffer.into_inner();
        let sha = format!("{:x}", Sha256::digest(&wheel_bytes));
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(wiremock::matchers::method("GET")).respond_with(wiremock::ResponseTemplate::new(200).set_body_bytes(wheel_bytes.clone())).mount(&server).await;
        let wheel = |sha: &str| model_catalog::CudaRuntimeWheel { file_name: "cuda-test.whl".into(), url: format!("{}/cuda-test.whl", server.uri()), bytes: wheel_bytes.len() as u64, sha256: sha.into() };
        let runtime_dir = dir.path().join("runtime").join("cuda");
        // SHA 校验失败：报错且不留下 DLL / 临时目录
        let err = ensure_cuda_runtime_inner(app.handle(), &st, &runtime_dir, &[wheel(&"0".repeat(64))], |w| w.url.clone()).await.unwrap_err();
        assert!(err.to_string().contains("SHA-256"));
        assert!(!runtime_dir.join("cudart64_12.dll").exists() && !runtime_dir.join(".download").exists());
        // 下载并解出全部 DLL（忽略非 DLL 文件）
        assert!(ensure_cuda_runtime_inner(app.handle(), &st, &runtime_dir, &[wheel(&sha)], |w| w.url.clone()).await.unwrap());
        for dll in crate::providers::asr_sherpa::CUDA_RUNTIME_DLLS {
            assert_eq!(std::fs::read(runtime_dir.join(dll)).unwrap(), dll.as_bytes());
        }
        assert!(!runtime_dir.join("README.txt").exists() && !runtime_dir.join(".download").exists());
        // 已完整时直接返回 false
        let bad_url = |_: &model_catalog::CudaRuntimeWheel| "http://127.0.0.1:1/never".to_string();
        assert!(!ensure_cuda_runtime_inner(app.handle(), &st, &runtime_dir, &[wheel(&sha)], bad_url).await.unwrap());
    }
}
