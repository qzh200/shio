use super::settings::{persist_settings, resolve_draft_settings};
use crate::domain::error::{AppError, AppResult};
use crate::domain::model::{ModelRecommendation, SpeechModelKind, SpeechModelSpec, SpeechModelStatus};
use crate::domain::settings::*;
use crate::frontend_events::{ModelDownloadPayload, EVENT_MODEL_DOWNLOAD};
use crate::paths;
use crate::providers::model_catalog::{self, SHERPA_MODEL_ID};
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
fn prog(app: &AppHandle, name: &str, downloaded: u64, total: u64, done: bool) {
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
#[tauri::command]
pub fn list_speech_models(state: State<'_, AppState>) -> Vec<SpeechModelStatus> {
    let (active_whisper, sherpa_dir, speaker_id) = { let s = state.settings.read().unwrap(); (expand_tilde(&s.asr.local.model_path), expand_tilde(&s.asr.sherpa.model_dir), s.asr.diarization.embedding_model_id.clone()) };
    let mut models: Vec<SpeechModelStatus> = model_catalog::specs().iter().map(|spec| {
        let dir = model_catalog::model_dir(spec);
        let active = match spec.kind {
            SpeechModelKind::Whisper => spec.files.first().map(|f| model_catalog::model_file_path(spec, &f.file_name) == active_whisper).unwrap_or(false),
            SpeechModelKind::SherpaStreaming => dir == sherpa_dir,
            SpeechModelKind::SpeakerEmbedding => spec.id == speaker_id,
        };
        let size_bytes = spec.files.iter().filter_map(|f| std::fs::metadata(model_catalog::model_file_path(spec, &f.file_name)).ok()).filter(|m| m.is_file()).map(|m| m.len()).sum();
        SpeechModelStatus { id: spec.id.clone(), kind: spec.kind, label: spec.label.clone(), dir: dir.to_string_lossy().into_owned(), downloaded: model_catalog::is_downloaded(spec), size_bytes, active }
    }).collect();
    models.extend(custom_speech_models(&paths::models_dir(), &active_whisper)); models
}
fn saved_source(settings: &Settings, kind: SpeechModelKind) -> ModelDownloadSource { if kind == SpeechModelKind::SherpaStreaming { settings.asr.sherpa.download_source } else { settings.asr.local.download_source } }
fn delete_custom_model_file(models_dir: &Path, active_whisper: &Path, id: &str) -> AppResult<()> {
    if !is_safe_custom_model_id(id) { return Err(AppError::Validation(format!("未知的模型：{id}"))); }
    let path = models_dir.join(format!("{id}.bin"));
    if path == active_whisper { return Err(AppError::coded("model.in_use", "当前正在使用该模型，请先切换其他模型")); }
    if !path.is_file() { return Err(AppError::NotFound(format!("模型文件不存在：{id}"))); }
    std::fs::remove_file(&path)?; Ok(())
}
#[tauri::command]
pub fn delete_speech_model(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let Some(spec) = model_catalog::find_spec(&id) else { return delete_custom_model_file(&paths::models_dir(), &active(state.inner()), &id) };
    let dir = model_catalog::model_dir(spec);
    let in_use = {
        let s = state.settings.read().unwrap();
        match spec.kind {
            SpeechModelKind::Whisper => { let a = expand_tilde(&s.asr.local.model_path); spec.files.iter().any(|f| model_catalog::model_file_path(spec, &f.file_name) == a) }
            SpeechModelKind::SherpaStreaming => expand_tilde(&s.asr.sherpa.model_dir) == dir,
            SpeechModelKind::SpeakerEmbedding => s.asr.diarization.enabled,
        }
    };
    if in_use {
        let msg = if spec.kind == SpeechModelKind::SpeakerEmbedding { "说话人分离正在使用该模型，请先关闭说话人分离" } else { "当前正在使用该模型，请先切换其他模型" };
        return Err(AppError::Validation(msg.into()));
    }
    let existing: Vec<PathBuf> = spec.files.iter().map(|f| model_catalog::model_file_path(spec, &f.file_name)).filter(|p| p.is_file()).collect();
    if existing.is_empty() { return Err(AppError::NotFound(format!("模型文件不存在：{}", spec.id))); }
    if spec.kind == SpeechModelKind::Whisper { for path in existing { std::fs::remove_file(path)?; } } else { std::fs::remove_dir_all(&dir)?; }
    Ok(())
}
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
#[tauri::command]
pub async fn import_speech_model(app: AppHandle, state: State<'_, AppState>, path: Option<String>) -> AppResult<Option<SpeechModelStatus>> {
    let active_whisper = active(state.inner()); let models_dir = paths::models_dir();
    let chosen = match path.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()) {
        Some(value) => Some(PathBuf::from(value)),
        None => tauri::async_runtime::spawn_blocking(move || app.dialog().file().add_filter("Whisper 模型", &["bin"]).blocking_pick_file().and_then(|file| file.into_path().ok()))
            .await.map_err(|err| AppError::Io(format!("选择模型文件任务异常终止：{err}")))?,
    };
    let Some(source) = chosen else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || import_speech_model_into(&source, &models_dir, &active_whisper))
        .await.map_err(|err| AppError::Io(format!("导入模型任务异常终止：{err}")))?.map(Some)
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
struct DownloadProgress<'a> { app: &'a AppHandle, name: &'a str, done: u64, total: u64 }
async fn fetch_file(client: &reqwest::Client, url: &str, part_path: &Path, progress: &mut DownloadProgress<'_>, expected_file: u64) -> AppResult<u64> {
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
#[tauri::command]
pub async fn download_speech_model(app: AppHandle, state: State<'_, AppState>, id: String, source: Option<ModelDownloadSource>) -> AppResult<String> {
    let spec: &'static SpeechModelSpec = model_catalog::find_spec(&id).ok_or_else(|| AppError::Validation(format!("未知的模型：{id}")))?;
    let _guard = try_acquire_download(state.inner(), &id)?;
    let (src, proxy) = { let s = state.settings.read().unwrap(); (resolve_download_source(source, saved_source(&s, spec.kind)), s.proxy.clone()) };
    let dir = model_catalog::model_dir(spec); tokio::fs::create_dir_all(&dir).await?;
    let builder = reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(30 * 60));
    let client = providers::apply_proxy(builder, &proxy)?.build().map_err(|err| derr(format!("初始化下载客户端失败：{err}")))?;
    let expected_total: u64 = spec.files.iter().map(|f| u64::from(f.size_mb) * 1024 * 1024).sum();
    let mut progress = DownloadProgress { app: &app, name: &id, done: 0, total: expected_total };
    for file in &spec.files {
        let (url, final_path, part_path) = (model_catalog::file_url(spec, file, src), model_catalog::model_file_path(spec, &file.file_name), dir.join(format!("{}.part", file.file_name)));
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
    let downloaded_path = if spec.kind == SpeechModelKind::SherpaStreaming { dir.clone() } else { spec.files.first().map(|f| model_catalog::model_file_path(spec, &f.file_name)).unwrap_or_else(|| dir.clone()) };
    let path_str = downloaded_path.to_string_lossy().into_owned();
    if spec.kind == SpeechModelKind::Whisper && !whisper_models::is_usable_model_file(&active(state.inner())) {
        let mut next = state.settings.read().unwrap().clone(); next.asr.local.model_path = path_str.clone();
        if let Err(err) = persist_settings(&app, state.inner(), next) { log::warn!("自动切换当前 Whisper 模型失败：{err}"); }
    } else if spec.kind == SpeechModelKind::SherpaStreaming {
        let mut next = state.settings.read().unwrap().clone(); next.asr.sherpa.model_dir = path_str.clone();
        if let Err(err) = persist_settings(&app, state.inner(), next) { log::warn!("自动切换 Sherpa 模型目录失败：{err}"); }
    }
    prog(&app, &id, progress.done, progress.total.max(progress.done), true); Ok(path_str)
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
    ("asr.sherpa_ready", "流式模型已就绪", "asr.sherpa_missing", "尚未下载流式识别模型，请在设置中下载"),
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
    let sherpa_ready = model_catalog::find_spec(SHERPA_MODEL_ID).map(model_catalog::is_downloaded).unwrap_or(false);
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
}
