use super::settings::{emit_changed, persist_settings_redacted, resolve_draft_settings};
use crate::domain::error::{AppError, AppResult};
use crate::domain::model::{ModelFileSpec, ModelRecommendation, SpeechModelKind, SpeechModelSpec, SpeechModelStatus};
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
use tauri_plugin_dialog::DialogExt;
use tokio::io::AsyncWriteExt;
const DOWNLOAD_PROVIDER: &str = "model_download";
const CUSTOM_MODEL_PREFIX: &str = "ggml-";
const WHISPER_RECOMMEND_ORDER: [&str; 5] = ["large-v3-turbo", "medium", "small", "base", "tiny"];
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
fn is_safe_custom_model_id(id: &str) -> bool { id.starts_with(CUSTOM_MODEL_PREFIX) && id.len() > CUSTOM_MODEL_PREFIX.len() && !id.contains("..") && id.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.')) }
fn custom_model_id(file_name: &str) -> Option<&str> {
    let stem = file_name.to_ascii_lowercase().strip_suffix(".bin").map(|_| &file_name[..file_name.len() - 4])?;
    is_safe_custom_model_id(stem).then_some(stem)
}
fn custom_speech_models(models_dir: &Path, active_whisper: &Path) -> Vec<SpeechModelStatus> {
    let catalog_files: Vec<&str> = model_catalog::specs().iter().filter(|spec| spec.kind == SpeechModelKind::Whisper).flat_map(|spec| spec.files.iter().map(|file| file.file_name.as_str())).collect();
    let Ok(entries) = std::fs::read_dir(models_dir) else { return Vec::new() };
    let mut models: Vec<SpeechModelStatus> = entries.filter_map(|entry| entry.ok()).filter_map(|entry| {
        let path = entry.path(); let name = path.file_name()?.to_str()?;
        if !path.is_file() || catalog_files.contains(&name) { return None; }
        let (id, meta) = (custom_model_id(name)?, std::fs::metadata(&path).ok()?);
        Some(SpeechModelStatus {
            id: id.to_string(), kind: SpeechModelKind::Whisper, label: format!("{id} · 自定义模型"),
            dir: models_dir.to_string_lossy().into_owned(), downloaded: true, size_bytes: meta.len(), active: path == active_whisper,
        })
    }).collect();
    models.sort_by(|left, right| left.id.cmp(&right.id)); models
}
pub(crate) fn list_speech_models_in(models_dir: &Path, settings: &Settings) -> Vec<SpeechModelStatus> {
    let (active_whisper, sherpa_dir, speaker_id) = (expand_tilde(&settings.asr.local.model_path), expand_tilde(&settings.asr.sherpa.model_dir), settings.asr.diarization.embedding_model_id.clone());
    let mut models: Vec<SpeechModelStatus> = model_catalog::specs().iter().map(|spec| {
        let dir = model_catalog::model_dir_in(models_dir, spec);
        let active = match spec.kind {
            SpeechModelKind::Whisper => spec.files.first().map(|f| model_catalog::model_file_path_in(models_dir, spec, &f.file_name) == active_whisper).unwrap_or(false),
            SpeechModelKind::SherpaStreaming | SpeechModelKind::SherpaOffline => dir == sherpa_dir,
            SpeechModelKind::SpeakerEmbedding => spec.id == speaker_id,
        };
        let size_bytes = spec.files.iter().filter_map(|f| std::fs::metadata(model_catalog::model_file_path_in(models_dir, spec, &f.file_name)).ok()).filter(|m| m.is_file()).map(|m| m.len()).sum();
        SpeechModelStatus { id: spec.id.clone(), kind: spec.kind, label: spec.label.clone(), dir: dir.to_string_lossy().into_owned(), downloaded: model_catalog::is_downloaded_in(models_dir, spec), size_bytes, active }
    }).collect();
    models.extend(custom_speech_models(models_dir, &active_whisper)); models
}
#[tauri::command]
pub fn list_speech_models(state: State<'_, AppState>) -> Vec<SpeechModelStatus> {
    let settings = state.settings.read().unwrap().clone();
    list_speech_models_in(&paths::models_dir(), &settings)
}
fn saved_source(settings: &Settings, kind: SpeechModelKind) -> ModelDownloadSource { if matches!(kind, SpeechModelKind::SherpaStreaming | SpeechModelKind::SherpaOffline) { settings.asr.sherpa.download_source } else { settings.asr.local.download_source } }
fn delete_custom_model_file(models_dir: &Path, active_whisper: &Path, id: &str) -> AppResult<()> {
    if !is_safe_custom_model_id(id) { return Err(AppError::Validation(format!("未知的模型：{id}"))); }
    let path = models_dir.join(format!("{id}.bin"));
    if path == active_whisper { return Err(AppError::coded("model.in_use", "当前正在使用该模型，请先切换其他模型")); }
    if !path.is_file() { return Err(AppError::NotFound(format!("模型文件不存在：{id}"))); }
    std::fs::remove_file(&path)?; Ok(())
}
pub(crate) fn delete_speech_model_in(models_dir: &Path, state: &AppState, id: &str) -> AppResult<()> {
    let Some(spec) = model_catalog::find_spec(id) else { return delete_custom_model_file(models_dir, &active(state), id) };
    let dir = model_catalog::model_dir_in(models_dir, spec);
    let in_use = {
        let s = state.settings.read().unwrap();
        match spec.kind {
            SpeechModelKind::Whisper => { let a = expand_tilde(&s.asr.local.model_path); spec.files.iter().any(|f| model_catalog::model_file_path_in(models_dir, spec, &f.file_name) == a) }
            SpeechModelKind::SherpaStreaming | SpeechModelKind::SherpaOffline => expand_tilde(&s.asr.sherpa.model_dir) == dir,
            SpeechModelKind::SpeakerEmbedding => s.asr.diarization.enabled,
        }
    };
    if in_use {
        let msg = if spec.kind == SpeechModelKind::SpeakerEmbedding { "说话人分离正在使用该模型，请先关闭说话人分离" } else { "当前正在使用该模型，请先切换其他模型" };
        return Err(AppError::Validation(msg.into()));
    }
    let existing: Vec<PathBuf> = spec.files.iter().map(|f| model_catalog::model_file_path_in(models_dir, spec, &f.file_name)).filter(|p| p.is_file()).collect();
    if existing.is_empty() { return Err(AppError::NotFound(format!("模型文件不存在：{}", spec.id))); }
    if spec.kind == SpeechModelKind::Whisper { for path in existing { std::fs::remove_file(path)?; } } else { std::fs::remove_dir_all(&dir)?; }
    Ok(())
}
#[tauri::command]
pub fn delete_speech_model(state: State<'_, AppState>, id: String) -> AppResult<()> { delete_speech_model_in(&paths::models_dir(), state.inner(), &id) }
fn import_speech_model_into(source: &Path, models_dir: &Path, active_whisper: &Path) -> AppResult<SpeechModelStatus> {
    let name = source.file_name().and_then(|n| n.to_str()).map(str::trim).unwrap_or(""); if name.is_empty() { return Err(AppError::coded("model.invalid", "请选择有效的模型文件")); }
    let meta = std::fs::metadata(source).ok().filter(|m| m.is_file()).ok_or_else(|| AppError::coded("model.missing", format!("模型文件不存在：{}", source.display())))?;
    let Some(id) = custom_model_id(name) else { return Err(AppError::coded("model.invalid", "仅支持 ggml-*.bin 格式的 Whisper 模型文件")); };
    if meta.len() < whisper_models::MIN_MODEL_BYTES { return Err(AppError::coded("model.invalid", format!("模型文件过小（需大于 1 MB）：{name}"))); }
    std::fs::create_dir_all(models_dir)?;
    let dest = models_dir.join(name);
    let status = |size_bytes: u64| SpeechModelStatus { id: id.to_string(), kind: SpeechModelKind::Whisper, label: format!("{id} · 自定义模型"), dir: models_dir.to_string_lossy().into_owned(), downloaded: true, size_bytes, active: dest == active_whisper };
    if source == dest { return Ok(status(meta.len())); }
    if dest.exists() { return Err(AppError::coded("model.exists", format!("同名模型文件已存在：{name}"))); }
    let part = models_dir.join(format!("{name}.part"));
    let copied = match std::fs::copy(source, &part) {
        Ok(bytes) => bytes,
        Err(err) => { let _ = std::fs::remove_file(&part); return Err(AppError::Io(format!("复制模型文件失败：{err}"))); }
    };
    if copied < whisper_models::MIN_MODEL_BYTES { let _ = std::fs::remove_file(&part); return Err(AppError::coded("model.invalid", format!("模型文件过小（需大于 1 MB）：{name}"))); }
    if let Err(err) = std::fs::rename(&part, &dest) { let _ = std::fs::remove_file(&part); return Err(AppError::Io(format!("保存模型文件失败：{err}"))); }
    Ok(status(copied))
}
async fn import_speech_model_inner<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, path: Option<String>) -> AppResult<Option<SpeechModelStatus>> {
    let active_whisper = active(state); let models_dir = paths::models_dir();
    let chosen = match path.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()) {
        Some(value) => Some(PathBuf::from(value)),
        None => { let app = app.clone(); tauri::async_runtime::spawn_blocking(move || app.dialog().file().add_filter("Whisper 模型", &["bin"]).blocking_pick_file().and_then(|file| file.into_path().ok()))
            .await.map_err(|err| AppError::Io(format!("选择模型文件任务异常终止：{err}")))? }
    };
    let Some(source) = chosen else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || import_speech_model_into(&source, &models_dir, &active_whisper))
        .await.map_err(|err| AppError::Io(format!("导入模型任务异常终止：{err}")))?.map(Some)
}
#[tauri::command]
pub async fn import_speech_model(app: AppHandle, state: State<'_, AppState>, path: Option<String>) -> AppResult<Option<SpeechModelStatus>> {
    import_speech_model_inner(&app, state.inner(), path).await
}
pub(crate) fn recommend_from(total_ram_bytes: u64, cpu_cores: usize) -> ModelRecommendation {
    const GIB: u64 = 1024 * 1024 * 1024;
    let (recommended_id, reason) = if total_ram_bytes >= 16 * GIB && cpu_cores >= 8 {
        ("large-v3-turbo", "内存 16 GB 以上且 CPU 8 核以上，推荐 Large v3 Turbo，识别准确率最高。")
    } else if total_ram_bytes >= 8 * GIB { ("small", "内存 8 GB 以上，推荐 Small，兼顾识别准确率与速度。") }
    else if total_ram_bytes >= 6 * GIB { ("base", "内存 6 GB 以上，推荐 Base，速度与准确率均衡。") }
    else { ("tiny", "内存不足 6 GB，推荐 Tiny，占用低、速度最快。") };
    let alternatives = WHISPER_RECOMMEND_ORDER.iter().filter(|id| **id != recommended_id).map(|id| (*id).to_string()).collect();
    ModelRecommendation { recommended_id: recommended_id.to_string(), reason: reason.to_string(), alternatives }
}
#[tauri::command]
pub fn recommend_speech_model() -> ModelRecommendation {
    let mut system = sysinfo::System::new(); system.refresh_memory();
    let cpu_cores = system.physical_core_count().filter(|cores| *cores > 0).unwrap_or_else(|| std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1));
    recommend_from(system.total_memory(), cpu_cores)
}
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
pub(crate) async fn download_speech_model_inner<R: tauri::Runtime>(app: &AppHandle<R>, state: &AppState, id: &str, spec: &SpeechModelSpec, source: Option<ModelDownloadSource>, dir: &Path, url_for: impl Fn(&SpeechModelSpec, &ModelFileSpec, ModelDownloadSource) -> String) -> AppResult<String> {
    let _guard = try_acquire_download(state, id)?;
    let (src, proxy) = { let s = state.settings.read().unwrap(); (resolve_download_source(source, saved_source(&s, spec.kind)), s.proxy.clone()) };
    tokio::fs::create_dir_all(dir).await?;
    let builder = reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(30 * 60));
    let client = providers::apply_proxy(builder, &proxy)?.build().map_err(|err| derr(format!("初始化下载客户端失败：{err}")))?;
    let expected_total: u64 = spec.files.iter().map(|f| u64::from(f.size_mb) * 1024 * 1024).sum();
    let mut progress = DownloadProgress { app, name: id, done: 0, total: expected_total };
    for file in &spec.files {
        let (url, final_path, part_path) = (url_for(spec, file, src), dir.join(&file.file_name), dir.join(format!("{}.part", file.file_name)));
        if let Ok(meta) = tokio::fs::metadata(&final_path).await {
            if meta.is_file() && model_catalog::size_within_tolerance(meta.len(), file.size_mb) {
                progress.done = progress.done.saturating_add(u64::from(file.size_mb) * 1024 * 1024);
                prog(app, id, progress.done, progress.total.max(progress.done), false);
                continue;
            }
        }
        let file_bytes = match fetch_file(&client, &url, &part_path, &mut progress, u64::from(file.size_mb) * 1024 * 1024).await {
            Ok(bytes) => bytes,
            Err(err) => { let _ = tokio::fs::remove_file(&part_path).await; return Err(err); }
        };
        let outcome: AppResult<()> = async {
            if !model_catalog::size_within_tolerance(file_bytes, file.size_mb) { return Err(derr(format!("下载的文件 {} 大小与预期不符", file.file_name))); }
            if let Some(expected) = file.sha256.as_deref() { verify_model_file(&part_path, expected)?; }
            tokio::fs::rename(&part_path, &final_path).await.map_err(|err| derr(format!("保存模型文件失败：{err}")))
        }.await;
        if let Err(err) = outcome { let _ = tokio::fs::remove_file(&part_path).await; return Err(err); }
    }
    let downloaded_path = if matches!(spec.kind, SpeechModelKind::SherpaStreaming | SpeechModelKind::SherpaOffline) { dir.to_path_buf() } else { spec.files.first().map(|f| dir.join(&f.file_name)).unwrap_or_else(|| dir.to_path_buf()) };
    let path_str = downloaded_path.to_string_lossy().into_owned();
    if spec.kind == SpeechModelKind::Whisper && !whisper_models::is_usable_model_file(&active(state)) {
        let mut next = state.settings.read().unwrap().clone(); next.asr.local.model_path = path_str.clone();
        match persist_settings_redacted(state, next) { Ok(saved) => emit_changed(app, &saved), Err(err) => log::warn!("自动切换当前 Whisper 模型失败：{err}") }
    } else if matches!(spec.kind, SpeechModelKind::SherpaStreaming | SpeechModelKind::SherpaOffline) {
        // 当前配置的 Sherpa 模型可用时不自动切换：下载/更新其他模型不应改变正在使用的识别模型。
        let current = state.settings.read().unwrap().clone();
        let current_dir = expand_tilde(&current.asr.sherpa.model_dir);
        let current_ready = crate::providers::asr_sensevoice::looks_like_sense_voice(&current_dir) || crate::providers::asr_sherpa::looks_like_streaming(&current_dir);
        if !current_ready {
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

#[tauri::command]
pub fn engine_readiness(state: State<'_, AppState>, settings: Option<Settings>) -> AppResult<EngineReadiness> { Ok(evaluate_readiness(&resolve_draft_settings(&state, settings))) }
fn ri(ready: bool, ok_code: &str, ok_detail: &str, no_code: &str, no_detail: &str) -> ReadinessItem {
    let (code, detail) = if ready { (ok_code, ok_detail) } else { (no_code, no_detail) };
    ReadinessItem { ready, code: code.into(), detail: detail.into() }
}
const ASR_READINESS: [(&str, &str, &str, &str); 3] = [
    ("asr.model_ready", "模型已就绪", "asr.model_missing", "尚未下载模型，请在设置中下载"),
    ("asr.config_ready", "服务已配置", "asr.config_missing", "请填写服务地址与 API Key"),
    ("asr.sherpa_ready", "模型已就绪", "asr.sherpa_missing", "尚未下载 Sherpa 识别模型，请在设置中下载"),
];
fn translation_readiness(t: &TranslationSettings) -> ReadinessItem {
    if !t.enabled { return ReadinessItem { ready: true, code: "translation.disabled".into(), detail: "翻译已关闭（仅识别）".into() }; }
    let has = |v: &str| !v.trim().is_empty();
    let (ready, ok, missing_code, no) = match t.provider {
        TranslationProviderKind::Google => (true, "可直接使用", "", ""), TranslationProviderKind::DeepL => (has(&t.deepl.api_key), "密钥已配置", "translation.deepl_key_missing", "请填写 DeepL API Key"),
        TranslationProviderKind::Microsoft => (has(&t.microsoft.api_key) && has(&t.microsoft.region), "密钥与区域已配置", "translation.microsoft_config_missing", "请填写 API Key 与区域"), TranslationProviderKind::Llm => (has(&t.llm.base_url) && has(&t.llm.model), "服务地址与模型已配置", "translation.llm_config_missing", "请填写服务地址与模型"),
        TranslationProviderKind::LibreTranslate => (has(&t.libretranslate.base_url), "服务地址已配置", "translation.libretranslate_config_missing", "请填写服务地址"), TranslationProviderKind::Baidu => (has(&t.baidu.app_id) && has(&t.baidu.secret_key), "App ID 与密钥已配置", "translation.baidu_config_missing", "请填写百度翻译 App ID 与密钥"),
        TranslationProviderKind::Youdao => (has(&t.youdao.app_key) && has(&t.youdao.app_secret), "应用 ID 与密钥已配置", "translation.youdao_config_missing", "请填写有道翻译应用 ID 与密钥"), TranslationProviderKind::Tencent => (has(&t.tencent.secret_id) && has(&t.tencent.secret_key), "SecretId 与密钥已配置", "translation.tencent_config_missing", "请填写腾讯云 SecretId 与密钥"),
        TranslationProviderKind::Azure => (has(&t.azure.api_key) && has(&t.azure.region), "密钥与区域已配置", "translation.azure_config_missing", "请填写 Azure API Key 与区域"), TranslationProviderKind::Volcengine => (has(&t.volcengine.access_key) && has(&t.volcengine.secret_key), "Access Key 与密钥已配置", "translation.volcengine_config_missing", "请填写火山翻译 Access Key 与密钥"),
        TranslationProviderKind::Custom => (has(&t.custom.url), "服务地址已配置", "translation.custom_url_missing", "请填写自定义服务地址"),
    };
    ReadinessItem { ready, code: if ready { "translation.ready" } else { missing_code }.into(), detail: if ready { ok } else { no }.into() }
}
pub(crate) fn evaluate_readiness(settings: &Settings) -> EngineReadiness {
    let has = |v: &str| !v.trim().is_empty();
    let (model, oa) = (expand_tilde(&settings.asr.local.model_path), &settings.asr.openai);
    let sherpa_dir = expand_tilde(&settings.asr.sherpa.model_dir);
    let sherpa_ready = crate::providers::asr_sensevoice::looks_like_sense_voice(&sherpa_dir) || crate::providers::asr_sherpa::looks_like_streaming(&sherpa_dir);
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
    use crate::providers::model_catalog::SHERPA_MODEL_ID;
    use crate::providers::whisper_models::MIN_MODEL_BYTES;
    fn write_model(path: &Path, len: usize) { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); std::fs::write(path, vec![0u8; len]).unwrap(); }
    fn ready_settings() -> (tempfile::TempDir, Settings) {
        let dir = tempfile::tempdir().unwrap(); let mut s = Settings::default(); s.asr.provider = AsrProviderKind::WhisperLocal;
        s.asr.local.model_path = { let p = dir.path().join("ggml-base.bin"); write_model(&p, MIN_MODEL_BYTES as usize); p }.to_string_lossy().into_owned(); (dir, s)
    }
    fn code(item: &ReadinessItem, ready: bool, code: &str) { assert_eq!((item.ready, item.code.as_str()), (ready, code)); }
    #[test]
    fn readiness_rules_and_serialization() { let (dir, mut s) = ready_settings(); let tiny = dir.path().join("tiny.bin"); s.asr.local.model_path = tiny.to_string_lossy().into_owned();
        let report = evaluate_readiness(&s); code(&report.asr, false, "asr.model_missing"); assert_eq!((report.asr.detail.as_str(), report.translation.ready, report.translation.code.as_str(), report.translation.detail.as_str()), ("尚未下载模型，请在设置中下载", true, "translation.ready", "可直接使用"));
        assert_eq!(report.issues, vec![ReadinessIssue { section: "asr".into(), code: "asr.model_missing".into(), detail: "尚未下载模型，请在设置中下载".into() }]); write_model(&tiny, MIN_MODEL_BYTES as usize); let report = evaluate_readiness(&s); code(&report.asr, true, "asr.model_ready"); assert_eq!((report.asr.detail.as_str(), report.issues.len(), serde_json::to_value(&report).unwrap()["asr"]["code"].as_str()), ("模型已就绪", 0, Some("asr.model_ready")));
        s.asr.provider = AsrProviderKind::OpenAi; s.asr.openai.api_key = "  ".into(); code(&evaluate_readiness(&s).asr, false, "asr.config_missing"); s.asr.openai.base_url = "https://example.com/v1".into(); s.asr.openai.api_key = "sk-test".into(); code(&evaluate_readiness(&s).asr, true, "asr.config_ready");

        s.asr.provider = AsrProviderKind::Sherpa; s.asr.sherpa.model_dir = dir.path().join("missing-sherpa").to_string_lossy().into_owned();
        let report = evaluate_readiness(&s); code(&report.asr, false, "asr.sherpa_missing"); assert_eq!(report.asr.detail, "尚未下载 Sherpa 识别模型，请在设置中下载");
        let streaming = dir.path().join("streaming"); std::fs::create_dir_all(&streaming).unwrap();
        for name in ["encoder-epoch-99.int8.onnx", "decoder-epoch-99.onnx", "joiner-epoch-99.int8.onnx", "tokens.txt"] { write_model(&streaming.join(name), 1); }
        s.asr.sherpa.model_dir = streaming.to_string_lossy().into_owned(); code(&evaluate_readiness(&s).asr, true, "asr.sherpa_ready");
        let offline = dir.path().join("sense-voice"); write_model(&offline.join("model.int8.onnx"), 1); write_model(&offline.join("tokens.txt"), 1);
        s.asr.sherpa.model_dir = offline.to_string_lossy().into_owned(); code(&evaluate_readiness(&s).asr, true, "asr.sherpa_ready");
        let (_dir, mut s) = ready_settings(); s.translation.enabled = false; let report = evaluate_readiness(&s); code(&report.translation, true, "translation.disabled"); assert_eq!(report.translation.detail, "翻译已关闭（仅识别）"); s.translation.enabled = true; type Case = (TranslationProviderKind, &'static str, &'static str, fn(&mut Settings)); let cases: [Case; 10] = [
            (TranslationProviderKind::DeepL, "translation.deepl_key_missing", "请填写 DeepL API Key", |s| s.translation.deepl.api_key = " key ".into()), (TranslationProviderKind::Microsoft, "translation.microsoft_config_missing", "请填写 API Key 与区域", |s| { s.translation.microsoft.api_key = "key".into(); s.translation.microsoft.region = "eastasia".into(); }),
            (TranslationProviderKind::Llm, "translation.llm_config_missing", "请填写服务地址与模型", |s| { s.translation.llm.base_url = "http://localhost:11434/v1".into(); s.translation.llm.model = "model".into(); }), (TranslationProviderKind::LibreTranslate, "translation.libretranslate_config_missing", "请填写服务地址", |s| s.translation.libretranslate.base_url = "https://libretranslate.com".into()),
            (TranslationProviderKind::Baidu, "translation.baidu_config_missing", "请填写百度翻译 App ID 与密钥", |s| { s.translation.baidu.app_id = "app".into(); s.translation.baidu.secret_key = "secret".into(); }), (TranslationProviderKind::Youdao, "translation.youdao_config_missing", "请填写有道翻译应用 ID 与密钥", |s| { s.translation.youdao.app_key = "key".into(); s.translation.youdao.app_secret = "secret".into(); }),
            (TranslationProviderKind::Tencent, "translation.tencent_config_missing", "请填写腾讯云 SecretId 与密钥", |s| { s.translation.tencent.secret_id = "id".into(); s.translation.tencent.secret_key = "secret".into(); }), (TranslationProviderKind::Azure, "translation.azure_config_missing", "请填写 Azure API Key 与区域", |s| { s.translation.azure.api_key = "key".into(); s.translation.azure.region = "eastasia".into(); }),
            (TranslationProviderKind::Volcengine, "translation.volcengine_config_missing", "请填写火山翻译 Access Key 与密钥", |s| { s.translation.volcengine.access_key = "ak".into(); s.translation.volcengine.secret_key = "sk".into(); }), (TranslationProviderKind::Custom, "translation.custom_url_missing", "请填写自定义服务地址", |s| s.translation.custom.url = "https://example.com/translate".into()),
        ];
        for (kind, missing_code, missing_detail, fill) in cases {
            s.translation = TranslationSettings::default(); s.translation.provider = kind;
            if kind == TranslationProviderKind::Llm { s.translation.llm.base_url = " ".into(); }
            if kind == TranslationProviderKind::LibreTranslate { s.translation.libretranslate.base_url = " ".into(); }
            let report = evaluate_readiness(&s); assert_eq!((report.translation.ready, report.translation.code.as_str(), report.translation.detail.as_str(), report.issues.len()), (false, missing_code, missing_detail, 1), "{kind:?}");
            fill(&mut s); let report = evaluate_readiness(&s); assert!(report.translation.ready && report.translation.code == "translation.ready" && report.issues.is_empty(), "{kind:?}");
        }
        s.translation.provider = TranslationProviderKind::Google; assert_eq!(evaluate_readiness(&s).translation.code, "translation.ready");
    }
    #[test]
    fn model_verification_tolerance_and_recommendation() { let dir = tempfile::tempdir().unwrap(); let path = dir.path().join("ggml-tiny.bin.part"); std::fs::write(&path, b"hello world").unwrap();
        let expected = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"; assert_eq!(sha256_file(&path).unwrap(), expected); verify_model_file(&path, &expected.to_uppercase()).unwrap();
        assert!(matches!(verify_model_file(&path, &"0".repeat(64)).unwrap_err(), AppError::Provider { provider, message, .. } if provider == DOWNLOAD_PROVIDER && message.contains("SHA-256"))); let (mb, gib) = (75u64 * 1024 * 1024, 1024u64 * 1024 * 1024); assert!(model_catalog::size_within_tolerance(mb, 75) && model_catalog::size_within_tolerance(mb * 95 / 100, 75) && !model_catalog::size_within_tolerance(mb * 94 / 100, 75) && !model_catalog::size_within_tolerance(0, 75));
        let large = recommend_from(32 * gib, 8); assert_eq!((large.recommended_id.as_str(), large.alternatives, large.reason.contains("16 GB")), ("large-v3-turbo", vec!["medium".to_string(), "small".to_string(), "base".to_string(), "tiny".to_string()], true));
        let ids: Vec<String> = [(16 * gib, 8), (16 * gib, 4), (8 * gib, 4), (8 * gib - 1, 16), (6 * gib, 2), (6 * gib - 1, 16)].iter().map(|&(ram, cores)| recommend_from(ram, cores).recommended_id).collect(); assert_eq!(ids, vec!["large-v3-turbo", "small", "small", "base", "base", "tiny"]);
        let tiny = recommend_from(6 * gib - 1, 16); assert!(!tiny.alternatives.contains(&"tiny".to_string()) && tiny.alternatives.contains(&"large-v3-turbo".to_string()));
    }
    #[test]
    fn download_guard_data_stats_and_custom_models() { let dir = tempfile::tempdir().unwrap(); let state = AppState::initialize(dir.path().to_path_buf(), std::sync::Arc::new(|_| {})).unwrap(); let guard = try_acquire_download(&state, "tiny").unwrap();
        assert!(matches!(try_acquire_download(&state, "tiny"), Err(AppError::Validation(message)) if message == "该模型正在下载中")); drop(try_acquire_download(&state, "base").unwrap()); drop(guard); try_acquire_download(&state, "tiny").unwrap();
        let db = dir.path().join("shio.db"); let history = SqliteHistoryStore::open(&db, None).unwrap(); let session = history.create_session("en", "zh-CN").unwrap();
        history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 1, original: "hello", translated: Some("你好"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        let stats = compute_data_stats(&db, &history).unwrap(); assert_eq!((stats.session_count, stats.segment_count, stats.db_size_bytes > 0), (1, 1, true));
        assert_eq!((custom_model_id("ggml-custom.bin"), custom_model_id("ggml-my_model-2.BIN"), custom_model_id("ggml-.bin"), custom_model_id("other.bin"), custom_model_id("ggml-custom.bin.part")), (Some("ggml-custom"), Some("ggml-my_model-2"), None, None, None));
        assert!(!is_safe_custom_model_id("ggml-../evil") && !is_safe_custom_model_id("ggml-a/b") && !is_safe_custom_model_id("ggml-a\\b"));
        let (source_dir, models) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()); let source = source_dir.path().join("ggml-custom.bin"); write_model(&source, MIN_MODEL_BYTES as usize);
        let imported = import_speech_model_into(&source, models.path(), &source).unwrap(); let dir_str = models.path().to_string_lossy().into_owned(); assert_eq!((imported.id.as_str(), imported.kind, imported.size_bytes, imported.downloaded, imported.active, imported.dir.as_str()), ("ggml-custom", SpeechModelKind::Whisper, MIN_MODEL_BYTES, true, false, dir_str.as_str()));
        assert_eq!(import_speech_model_into(&source, models.path(), &source).unwrap_err().code(), "model.exists"); let small = source_dir.path().join("ggml-small-custom.bin"); write_model(&small, 1024); assert_eq!(import_speech_model_into(&small, models.path(), &source).unwrap_err().code(), "model.invalid"); assert_eq!(import_speech_model_into(&source_dir.path().join("ggml-missing.bin"), models.path(), &source).unwrap_err().code(), "model.missing");
        let list_dir = tempfile::tempdir().unwrap(); let models_dir = list_dir.path(); for name in ["ggml-custom.bin", "ggml-base.bin"] { write_model(&models_dir.join(name), MIN_MODEL_BYTES as usize); }
        std::fs::write(models_dir.join("notes.txt"), b"ignore").unwrap(); std::fs::write(models_dir.join("ggml-empty.bin"), b"x").unwrap();
        let active = models_dir.join("ggml-custom.bin"); let custom = custom_speech_models(models_dir, &active); assert_eq!(custom.iter().map(|model| model.id.as_str()).collect::<Vec<_>>(), vec!["ggml-custom", "ggml-empty"]);
        assert!(custom[0].active && custom[0].downloaded && custom[0].size_bytes == MIN_MODEL_BYTES && !custom[1].active); assert_eq!(delete_custom_model_file(models_dir, &active, "ggml-custom").unwrap_err().code(), "model.in_use");
        delete_custom_model_file(models_dir, &models_dir.join("ggml-base.bin"), "ggml-custom").unwrap(); assert!(!models_dir.join("ggml-custom.bin").exists());
        assert!(matches!(delete_custom_model_file(models_dir, &active, "bad-id").unwrap_err(), AppError::Validation(message) if message.contains("未知的模型")));
        assert!(matches!(delete_custom_model_file(models_dir, &active, "ggml-../evil").unwrap_err(), AppError::Validation(_)) && matches!(delete_custom_model_file(models_dir, &active, "ggml-absent").unwrap_err(), AppError::NotFound(_)));
    }

    use crate::domain::settings::ModelDownloadSource;
    use tauri::Manager;
    fn mock_state(dir: &tempfile::TempDir) -> (tauri::App<tauri::test::MockRuntime>, tempfile::TempDir) {
        let state = AppState::initialize(dir.path().to_path_buf(), std::sync::Arc::new(|_| {})).unwrap();
        let app = tauri::test::mock_app(); app.manage(state); (app, tempfile::tempdir().unwrap())
    }
    fn sparse(path: &Path, len: u64) { std::fs::create_dir_all(path.parent().unwrap()).unwrap(); let file = std::fs::File::create(path).unwrap(); file.set_len(len).unwrap(); }
    #[test]
    fn list_and_delete_speech_models_with_custom_directory() {
        let models = tempfile::tempdir().unwrap();
        let root = models.path();
        let tiny_path = model_catalog::model_file_path_in(root, model_catalog::find_spec("tiny").unwrap(), "ggml-tiny.bin");
        sparse(&tiny_path, 75 * 1024 * 1024);
        let sherpa_spec = model_catalog::find_spec(SHERPA_MODEL_ID).unwrap();
        let sherpa_dir = model_catalog::model_dir_in(root, sherpa_spec);
        for file in &sherpa_spec.files { std::fs::create_dir_all(&sherpa_dir).unwrap(); if file.size_mb == 0 { std::fs::write(sherpa_dir.join(&file.file_name), b"tokens").unwrap(); } else { sparse(&sherpa_dir.join(&file.file_name), u64::from(file.size_mb) * 1024 * 1024); } }
        let custom = root.join("ggml-custom.bin"); sparse(&custom, whisper_models::MIN_MODEL_BYTES);
        let speaker_spec = model_catalog::find_spec(model_catalog::SPEAKER_MODEL_ID).unwrap();
        let speaker_file = model_catalog::model_file_path_in(root, speaker_spec, &speaker_spec.files[0].file_name);
        sparse(&speaker_file, 38 * 1024 * 1024);
        let mut settings = Settings::default();
        settings.asr.local.model_path = tiny_path.to_string_lossy().into_owned();
        settings.asr.sherpa.model_dir = sherpa_dir.to_string_lossy().into_owned();
        settings.asr.diarization.embedding_model_id = model_catalog::SPEAKER_MODEL_ID.into();
        let listed = list_speech_models_in(root, &settings);
        let tiny = listed.iter().find(|m| m.id == "tiny").unwrap();
        assert!(tiny.active && tiny.downloaded && tiny.size_bytes == 75 * 1024 * 1024);
        assert!(listed.iter().find(|m| m.id == SHERPA_MODEL_ID).unwrap().active);
        assert!(listed.iter().find(|m| m.id == model_catalog::SPEAKER_MODEL_ID).unwrap().active);
        let custom_status = listed.iter().find(|m| m.id == "ggml-custom").unwrap();
        assert_eq!((custom_status.label.as_str(), custom_status.active, custom_status.downloaded), ("ggml-custom · 自定义模型", false, true));
        // 删除规则
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = mock_state(&dir);
        let st = app.state::<AppState>();
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        assert!(matches!(delete_speech_model_in(root, &st, "tiny").unwrap_err(), AppError::Validation(_)));
        assert!(matches!(delete_speech_model_in(root, &st, "base").unwrap_err(), AppError::NotFound(_)));
        assert!(matches!(delete_speech_model_in(root, &st, SHERPA_MODEL_ID).unwrap_err(), AppError::Validation(_)));
        settings.asr.diarization.enabled = true; st.update_settings(|_| Ok(settings.clone())).unwrap();
        assert!(matches!(delete_speech_model_in(root, &st, model_catalog::SPEAKER_MODEL_ID).unwrap_err(), AppError::Validation(_)));
        assert!(matches!(delete_speech_model_in(root, &st, "not-a-model").unwrap_err(), AppError::Validation(_)));
        let sense_spec = model_catalog::find_spec(model_catalog::SENSE_VOICE_MODEL_ID).unwrap();
        let sense_dir = model_catalog::model_dir_in(root, sense_spec);
        for file in &sense_spec.files { std::fs::create_dir_all(&sense_dir).unwrap(); if file.size_mb == 0 { std::fs::write(sense_dir.join(&file.file_name), b"tokens").unwrap(); } else { sparse(&sense_dir.join(&file.file_name), u64::from(file.size_mb) * 1024 * 1024); } }
        settings.asr.sherpa.model_dir = sense_dir.to_string_lossy().into_owned();
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        let listed = list_speech_models_in(root, &settings);
        assert!(listed.iter().find(|m| m.id == model_catalog::SENSE_VOICE_MODEL_ID).unwrap().active);
        assert!(matches!(delete_speech_model_in(root, &st, model_catalog::SENSE_VOICE_MODEL_ID).unwrap_err(), AppError::Validation(_)));
        settings.asr.local.model_path = root.join("other.bin").to_string_lossy().into_owned();
        settings.asr.sherpa.model_dir = root.join("other-sherpa").to_string_lossy().into_owned();
        settings.asr.diarization.enabled = false;
        st.update_settings(|_| Ok(settings.clone())).unwrap();
        delete_speech_model_in(root, &st, "tiny").unwrap();
        assert!(!tiny_path.exists());
        delete_speech_model_in(root, &st, SHERPA_MODEL_ID).unwrap();
        assert!(!sherpa_dir.exists());
        delete_speech_model_in(root, &st, model_catalog::SENSE_VOICE_MODEL_ID).unwrap();
        assert!(!sense_dir.exists());
        delete_speech_model_in(root, &st, model_catalog::SPEAKER_MODEL_ID).unwrap();
        assert!(!speaker_file.exists());
        delete_speech_model_in(root, &st, "ggml-custom").unwrap();
        assert!(!custom.exists());
        let _ = recommend_speech_model();
        assert_eq!(resolve_download_source(None, ModelDownloadSource::Mirror), ModelDownloadSource::Mirror);
        assert_eq!(resolve_download_source(Some(ModelDownloadSource::Official), ModelDownloadSource::Mirror), ModelDownloadSource::Official);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn import_command_and_state_commands() {
        let dir = tempfile::tempdir().unwrap();
        let (app, _) = mock_state(&dir);
        let st = app.state::<AppState>();
        let err = import_speech_model_inner(app.handle(), &st, Some(dir.path().join("missing.bin").to_string_lossy().into_owned())).await.unwrap_err();
        assert_eq!(err.code(), "model.missing");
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
        let spec = |kind: SpeechModelKind, file_name: &str, sha256: Option<&str>, size_mb: u32| SpeechModelSpec { id: "test-model".into(), kind, label: "Test".into(), size_mb, files: vec![ModelFileSpec { file_name: file_name.into(), url_name: file_name.into(), size_mb, sha256: sha256.map(str::to_string) }] };
        let url_for = |_: &SpeechModelSpec, file: &ModelFileSpec, _: ModelDownloadSource| format!("{}/{}", server.uri(), file.file_name);
        let models_dir = dir.path().join("models");
        // Whisper 下载成功并自动切换当前模型
        let whisper = spec(SpeechModelKind::Whisper, "ggml-test.bin", None, 0);
        let path = download_speech_model_inner(app.handle(), &st, "test-model", &whisper, None, &models_dir, url_for).await.unwrap();
        assert_eq!(path, models_dir.join("ggml-test.bin").to_string_lossy());
        assert_eq!(st.settings.read().unwrap().asr.local.model_path, path);
        assert!(models_dir.join("ggml-test.bin").is_file());
        // 已可用的当前模型不会再次自动切换
        let usable_path = models_dir.join("usable.bin"); sparse(&usable_path, whisper_models::MIN_MODEL_BYTES);
        st.update_settings(|s| { let mut n = s.clone(); n.asr.local.model_path = usable_path.to_string_lossy().into_owned(); Ok(n) }).unwrap();
        let whisper2 = spec(SpeechModelKind::Whisper, "ggml-test2.bin", None, 0);
        let path2 = download_speech_model_inner(app.handle(), &st, "test-model", &whisper2, Some(ModelDownloadSource::Mirror), &models_dir, url_for).await.unwrap();
        assert_ne!(st.settings.read().unwrap().asr.local.model_path, path2);
        // SHA 校验通过/失败
        let good_sha = crate::providers::sha256_hex(body);
        let verified = spec(SpeechModelKind::Whisper, "ggml-verify.bin", Some(&good_sha), 0);
        assert!(download_speech_model_inner(app.handle(), &st, "test-model", &verified, None, &models_dir, url_for).await.is_ok());
        let bad_sha = spec(SpeechModelKind::Whisper, "ggml-badsha.bin", Some(&"0".repeat(64)), 0);
        let err = download_speech_model_inner(app.handle(), &st, "test-model", &bad_sha, None, &models_dir, url_for).await.unwrap_err();
        assert!(err.to_string().contains("SHA-256"));
        assert!(!models_dir.join("ggml-badsha.bin.part").exists());
        // 大小不符
        let wrong_size = spec(SpeechModelKind::Whisper, "ggml-size.bin", None, 1);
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
        // Sherpa 与说话人模型：当前 Sherpa 模型不可用时下载后自动切换
        st.update_settings(|s| { let mut n = s.clone(); n.asr.sherpa.model_dir = dir.path().join("missing-sherpa").to_string_lossy().into_owned(); Ok(n) }).unwrap();
        let sherpa = spec(SpeechModelKind::SherpaStreaming, "tokens.txt", None, 0);
        let sherpa_dir = dir.path().join("sherpa-model");
        let path = download_speech_model_inner(app.handle(), &st, "test-model", &sherpa, None, &sherpa_dir, url_for).await.unwrap();
        assert_eq!(path, sherpa_dir.to_string_lossy());
        assert_eq!(st.settings.read().unwrap().asr.sherpa.model_dir, path);
        // SenseVoice 离线模型：当前模型仍不可用，返回目录并自动切换 Sherpa 模型目录
        let sense = spec(SpeechModelKind::SherpaOffline, "model.int8.onnx", None, 0);
        let sense_dir = dir.path().join("sense-voice-model");
        std::fs::create_dir_all(&sense_dir).unwrap(); std::fs::write(sense_dir.join("tokens.txt"), b"tok").unwrap();
        let path = download_speech_model_inner(app.handle(), &st, "test-model", &sense, None, &sense_dir, url_for).await.unwrap();
        assert_eq!(path, sense_dir.to_string_lossy());
        assert_eq!(st.settings.read().unwrap().asr.sherpa.model_dir, path);
        // 当前 SenseVoice 模型已可用：下载其他 Sherpa 模型不再改变正在使用的模型目录
        let other = spec(SpeechModelKind::SherpaStreaming, "tokens2.txt", None, 0);
        let other_dir = dir.path().join("other-sherpa");
        let path = download_speech_model_inner(app.handle(), &st, "test-model", &other, None, &other_dir, url_for).await.unwrap();
        assert_eq!(path, other_dir.to_string_lossy());
        assert_eq!(st.settings.read().unwrap().asr.sherpa.model_dir, sense_dir.to_string_lossy());
        // 已存在且大小合格的文件跳过下载，不发起网络请求
        let skip_dir = dir.path().join("skip-model");
        std::fs::create_dir_all(&skip_dir).unwrap();
        std::fs::write(skip_dir.join("tokens.txt"), b"existing").unwrap();
        let skip_spec = spec(SpeechModelKind::SherpaStreaming, "tokens.txt", None, 0);
        assert_eq!(download_speech_model_inner(app.handle(), &st, "test-model", &skip_spec, None, &skip_dir, bad_url).await.unwrap(), skip_dir.to_string_lossy());
        let speaker = spec(SpeechModelKind::SpeakerEmbedding, "embed.bin", None, 0);
        let speaker_dir = dir.path().join("speaker-model");
        assert_eq!(download_speech_model_inner(app.handle(), &st, "test-model", &speaker, None, &speaker_dir, url_for).await.unwrap(), speaker_dir.join("embed.bin").to_string_lossy());
        // 无文件列表
        let empty = SpeechModelSpec { id: "empty".into(), kind: SpeechModelKind::SpeakerEmbedding, label: "E".into(), size_mb: 0, files: vec![] };
        let empty_dir = dir.path().join("empty-model");
        assert_eq!(download_speech_model_inner(app.handle(), &st, "test-model", &empty, None, &empty_dir, url_for).await.unwrap(), empty_dir.to_string_lossy());
    }
}
