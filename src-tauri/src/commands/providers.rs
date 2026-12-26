//! Whisper 模型、引擎就绪度与数据目录命令。

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;

use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{
    AsrProviderKind, ModelDownloadSource, Settings, TranslationProviderKind,
};
use crate::frontend_events::{ModelDownloadPayload, EVENT_MODEL_DOWNLOAD};
use crate::paths;
use crate::providers::expand_tilde;
use crate::providers::whisper_models::{self, WhisperModelStatus};
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;

use super::settings::{persist_settings, resolve_draft_settings};

const DOWNLOAD_PROVIDER: &str = "whisper_download";

/// 单个引擎（识别或翻译）的就绪状态。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadinessItem {
    pub ready: bool,
    pub detail: String,
}

/// 「现在能不能开始翻译」的后端评估结果。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineReadiness {
    pub asr: ReadinessItem,
    pub translation: ReadinessItem,
    pub issues: Vec<String>,
}

fn download_error(message: impl Into<String>) -> AppError {
    AppError::Provider {
        provider: DOWNLOAD_PROVIDER.into(),
        message: message.into(),
    }
}

fn emit_progress(app: &AppHandle, name: &str, downloaded: u64, total: u64, done: bool) {
    if let Err(err) = app.emit(
        EVENT_MODEL_DOWNLOAD,
        ModelDownloadPayload {
            name: name.to_string(),
            downloaded,
            total,
            done,
        },
    ) {
        log::warn!("发送模型下载进度事件失败：{err}");
    }
}

#[tauri::command]
pub fn list_whisper_models(state: State<'_, AppState>) -> AppResult<Vec<WhisperModelStatus>> {
    let active = {
        let settings = state.settings.read().unwrap();
        expand_tilde(&settings.asr.local.model_path)
    };
    Ok(whisper_models::list_models(&paths::models_dir(), &active))
}

/// 解析待删除模型路径：拒绝当前激活模型，文件缺失返回 NotFound。
pub(crate) fn resolve_delete_target(
    name: &str,
    active_path: &Path,
    models_dir: &Path,
) -> AppResult<PathBuf> {
    let spec = whisper_models::find_spec(name)
        .ok_or_else(|| AppError::Validation(format!("未知的 Whisper 模型：{name}")))?;
    let target = models_dir.join(spec.file);
    if active_path == target {
        return Err(AppError::Validation(
            "当前正在使用该模型，请先切换其他模型".into(),
        ));
    }
    if !target.is_file() {
        return Err(AppError::NotFound(format!("模型文件不存在：{}", spec.file)));
    }
    Ok(target)
}

fn delete_model_file(name: &str, active_path: &Path, models_dir: &Path) -> AppResult<()> {
    let target = resolve_delete_target(name, active_path, models_dir)?;
    std::fs::remove_file(&target)?;
    Ok(())
}

#[tauri::command]
pub fn delete_whisper_model(state: State<'_, AppState>, name: String) -> AppResult<()> {
    let active = {
        let settings = state.settings.read().unwrap();
        expand_tilde(&settings.asr.local.model_path)
    };
    delete_model_file(&name, &active, &paths::models_dir())
}

/// 下载结束后校验实际大小是否在预期值的 ±5% 内。
pub(crate) fn size_within_tolerance(actual_bytes: u64, expected_mb: u32) -> bool {
    let expected = u64::from(expected_mb) * 1024 * 1024;
    let lower = expected * 95 / 100;
    let upper = expected * 105 / 100;
    actual_bytes >= lower && actual_bytes <= upper
}

/// 流式计算文件 SHA-256（十六进制小写），避免把大模型整体读入内存。
pub(crate) fn sha256_file(path: &Path) -> AppResult<String> {
    let mut file = std::fs::File::open(path)
        .map_err(|err| download_error(format!("读取模型文件失败：{err}")))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|err| download_error(format!("读取模型文件失败：{err}")))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 校验文件 SHA-256 是否与模型清单一致；不一致返回带 `whisper_download` 的 Provider 错误。
pub(crate) fn verify_model_file(path: &Path, expected_sha256: &str) -> AppResult<()> {
    let actual = sha256_file(path)?;
    if !actual.eq_ignore_ascii_case(expected_sha256) {
        return Err(download_error(format!(
            "模型文件校验失败（SHA-256 不匹配）：期望 {expected_sha256}，实际 {actual}"
        )));
    }
    Ok(())
}

/// 下载中的模型记录；离开作用域时自动从 AppState 的并发集合移除。
struct DownloadGuard<'a> {
    state: &'a AppState,
    name: String,
}

impl Drop for DownloadGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut downloading) = self.state.downloading_models.lock() {
            downloading.remove(&self.name);
        }
    }
}

/// 占用某模型的下载名额；同一模型并发下载时返回校验错误。
fn try_acquire_download<'a>(state: &'a AppState, name: &str) -> AppResult<DownloadGuard<'a>> {
    let inserted = {
        let mut downloading = state
            .downloading_models
            .lock()
            .map_err(|_| AppError::Storage("模型下载状态锁已失效".into()))?;
        downloading.insert(name.to_string())
    };
    if !inserted {
        return Err(AppError::Validation("该模型正在下载中".into()));
    }
    Ok(DownloadGuard {
        state,
        name: name.to_string(),
    })
}

/// 显式传入下载源时优先使用，否则退回设置中的下载源。
pub(crate) fn resolve_download_source(
    explicit: Option<ModelDownloadSource>,
    saved: ModelDownloadSource,
) -> ModelDownloadSource {
    explicit.unwrap_or(saved)
}

#[tauri::command]
pub async fn download_whisper_model(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    source: Option<ModelDownloadSource>,
) -> AppResult<String> {
    let spec = whisper_models::find_spec(&name)
        .ok_or_else(|| AppError::Validation(format!("未知的 Whisper 模型：{name}")))?;
    let _guard = try_acquire_download(state.inner(), &name)?;
    let download_source = resolve_download_source(
        source,
        state.settings.read().unwrap().asr.local.download_source,
    );

    let dir = paths::models_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let final_path = dir.join(spec.file);
    let part_path = dir.join(format!("{}.part", spec.file));

    match fetch_model(&app, &name, spec.file, &part_path, download_source).await {
        Ok((downloaded, total)) => {
            if !size_within_tolerance(downloaded, spec.size_mb) {
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err(download_error("下载的模型大小与预期不符"));
            }
            if let Err(err) = verify_model_file(&part_path, spec.sha256) {
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err(err);
            }
            if let Err(err) = tokio::fs::rename(&part_path, &final_path).await {
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err(download_error(format!("保存模型文件失败：{err}")));
            }
            let final_path_str = final_path.to_string_lossy().into_owned();
            // 当前生效的模型不可用（例如默认 base 尚未下载）时，自动把刚下载的模型设为当前，
            // 避免下载完成后仍然提示「缺少本地 Whisper 模型」。
            let active_path = expand_tilde(&state.settings.read().unwrap().asr.local.model_path);
            if !whisper_models::is_usable_model_file(&active_path) {
                let mut next = state.settings.read().unwrap().clone();
                next.asr.local.model_path = final_path_str.clone();
                if let Err(err) = persist_settings(&app, state.inner(), next) {
                    log::warn!("自动切换当前 Whisper 模型失败：{err}");
                }
            }
            let done_total = if total == 0 { downloaded } else { total };
            emit_progress(&app, &name, downloaded, done_total, true);
            Ok(final_path_str)
        }
        Err(err) => {
            let _ = tokio::fs::remove_file(&part_path).await;
            Err(err)
        }
    }
}

/// 下载到 `part_path`，返回（已下载字节数, 总字节数；未知时为 0）。
async fn fetch_model(
    app: &AppHandle,
    name: &str,
    file_name: &str,
    part_path: &Path,
    download_source: ModelDownloadSource,
) -> AppResult<(u64, u64)> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(30 * 60))
        .build()
        .map_err(|err| download_error(format!("初始化下载客户端失败：{err}")))?;
    let response = client
        .get(whisper_models::model_url(file_name, download_source))
        .send()
        .await
        .map_err(|err| download_error(format!("请求下载地址失败：{err}")))?;
    let status = response.status();
    if !status.is_success() {
        return Err(download_error(format!(
            "下载服务返回 HTTP {}",
            status.as_u16()
        )));
    }
    let total = response.content_length().unwrap_or(0);
    let mut stream = response.bytes_stream();
    let mut file = tokio::fs::File::create(part_path)
        .await
        .map_err(|err| download_error(format!("创建临时文件失败：{err}")))?;
    let mut downloaded: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| download_error(format!("下载中断：{err}")))?;
        file.write_all(&chunk)
            .await
            .map_err(|err| download_error(format!("写入模型文件失败：{err}")))?;
        downloaded += chunk.len() as u64;
        emit_progress(app, name, downloaded, total, false);
    }
    file.flush()
        .await
        .map_err(|err| download_error(format!("写入模型文件失败：{err}")))?;
    Ok((downloaded, total))
}

#[tauri::command]
pub fn engine_readiness(
    state: State<'_, AppState>,
    settings: Option<Settings>,
) -> AppResult<EngineReadiness> {
    let settings = resolve_draft_settings(&state, settings);
    Ok(evaluate_readiness(&settings))
}

fn readiness_item(ready: bool, ready_detail: &str, missing_detail: &str) -> ReadinessItem {
    ReadinessItem {
        ready,
        detail: if ready { ready_detail } else { missing_detail }.into(),
    }
}

/// 根据当前设置评估识别与翻译引擎的就绪度。
pub(crate) fn evaluate_readiness(settings: &Settings) -> EngineReadiness {
    let asr = match settings.asr.provider {
        AsrProviderKind::WhisperLocal => {
            let path = expand_tilde(&settings.asr.local.model_path);
            let ready = whisper_models::is_usable_model_file(&path);
            readiness_item(
                ready,
                "本地 Whisper 模型已就绪",
                "缺少本地 Whisper 模型，请在设置中下载",
            )
        }
        AsrProviderKind::OpenAi => {
            let ready = !settings.asr.openai.base_url.trim().is_empty()
                && !settings.asr.openai.api_key.trim().is_empty();
            readiness_item(ready, "OpenAI 兼容识别已配置", "请填写 Base URL 与 API Key")
        }
    };

    let translation = match settings.translation.provider {
        TranslationProviderKind::Google => ReadinessItem {
            ready: true,
            detail: "Google 翻译（免费端点）".into(),
        },
        TranslationProviderKind::DeepL => {
            let ready = !settings.translation.deepl.api_key.trim().is_empty();
            readiness_item(ready, "DeepL 已配置", "请填写 DeepL API Key")
        }
        TranslationProviderKind::Microsoft => {
            let ready = !settings.translation.microsoft.api_key.trim().is_empty()
                && !settings.translation.microsoft.region.trim().is_empty();
            readiness_item(
                ready,
                "Microsoft Translator 已配置",
                "请填写 API Key 与区域",
            )
        }
        TranslationProviderKind::Llm => {
            let ready = !settings.translation.llm.base_url.trim().is_empty()
                && !settings.translation.llm.model.trim().is_empty();
            readiness_item(ready, "LLM 翻译已配置", "请填写 Base URL 与模型")
        }
        TranslationProviderKind::LibreTranslate => {
            let ready = !settings
                .translation
                .libretranslate
                .base_url
                .trim()
                .is_empty();
            readiness_item(ready, "LibreTranslate 已配置", "请填写 Base URL")
        }
    };

    let mut issues = Vec::new();
    if !asr.ready {
        issues.push(format!("语音识别：{}", asr.detail));
    }
    if !translation.ready {
        issues.push(format!("翻译服务：{}", translation.detail));
    }
    EngineReadiness {
        asr,
        translation,
        issues,
    }
}

#[tauri::command]
pub fn open_data_dir() -> AppResult<()> {
    open_in_file_manager(&paths::data_dir())
}

/// 在系统文件管理器中打开日志目录（不存在时先创建）。
#[tauri::command]
pub fn open_logs_dir() -> AppResult<()> {
    let log_path = paths::log_path();
    let dir = log_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(paths::log_dir);
    open_in_file_manager(&dir)
}

/// 数据目录占用与历史库统计（设置页「关于与数据」分区）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataStats {
    pub db_size_bytes: u64,
    pub model_size_bytes: u64,
    pub models_downloaded: u32,
    pub session_count: u32,
    pub segment_count: u32,
}

fn file_size(path: &Path) -> u64 {
    std::fs::metadata(path)
        .map(|meta| if meta.is_file() { meta.len() } else { 0 })
        .unwrap_or(0)
}

fn path_with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

/// 数据库占用：主库文件与 WAL/SHM 附属文件大小之和。
pub(crate) fn db_total_size(db_path: &Path) -> u64 {
    file_size(db_path)
        + file_size(&path_with_suffix(db_path, "-wal"))
        + file_size(&path_with_suffix(db_path, "-shm"))
}

/// 根据数据库、模型目录与当前激活模型路径统计占用与历史数据量。
pub(crate) fn compute_data_stats(
    db_path: &Path,
    models_dir: &Path,
    active_model: &Path,
    history: &dyn HistoryStore,
) -> AppResult<DataStats> {
    let models = whisper_models::list_models(models_dir, active_model);
    let models_downloaded = models.iter().filter(|model| model.downloaded).count();
    let model_size_bytes = models
        .iter()
        .filter(|model| model.downloaded)
        .map(|model| model.size_bytes)
        .sum();
    let sessions = history.list_sessions()?;
    let session_count = u32::try_from(sessions.len()).unwrap_or(u32::MAX);
    let segment_count = sessions.iter().fold(0u32, |total, session| {
        total.saturating_add(session.segment_count)
    });
    Ok(DataStats {
        db_size_bytes: db_total_size(db_path),
        model_size_bytes,
        models_downloaded: u32::try_from(models_downloaded).unwrap_or(u32::MAX),
        session_count,
        segment_count,
    })
}

#[tauri::command]
pub fn data_stats(state: State<'_, AppState>) -> AppResult<DataStats> {
    let active = {
        let settings = state.settings.read().unwrap();
        expand_tilde(&settings.asr.local.model_path)
    };
    compute_data_stats(
        &paths::db_path(),
        &paths::models_dir(),
        &active,
        state.history.as_ref(),
    )
}

fn open_in_file_manager(path: &Path) -> AppResult<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut cmd = std::process::Command::new("explorer");
        cmd.arg(path);
        cmd
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut cmd = std::process::Command::new("open");
        cmd.arg(path);
        cmd
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = {
        let mut cmd = std::process::Command::new("xdg-open");
        cmd.arg(path);
        cmd
    };
    command
        .spawn()
        .map_err(|err| AppError::Io(format!("无法打开文件管理器：{err}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::{AsrProviderKind, TranslationProviderKind};
    use crate::providers::whisper_models::MIN_MODEL_BYTES;

    fn model_file(dir: &tempfile::TempDir, len: usize) -> PathBuf {
        let path = dir.path().join("ggml-base.bin");
        std::fs::write(&path, vec![0u8; len]).unwrap();
        path
    }

    #[test]
    fn readiness_whisper_local_requires_model_over_1mib() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing.bin");
        let mut settings = Settings::default();
        settings.asr.provider = AsrProviderKind::WhisperLocal;
        settings.asr.local.model_path = missing.to_string_lossy().into_owned();
        let report = evaluate_readiness(&settings);
        assert!(!report.asr.ready);
        assert_eq!(report.asr.detail, "缺少本地 Whisper 模型，请在设置中下载");
        assert!(report.translation.ready);
        assert_eq!(report.translation.detail, "Google 翻译（免费端点）");
        assert_eq!(
            report.issues,
            vec!["语音识别：缺少本地 Whisper 模型，请在设置中下载"]
        );

        let small = model_file(&dir, 1024);
        settings.asr.local.model_path = small.to_string_lossy().into_owned();
        let report = evaluate_readiness(&settings);
        assert!(!report.asr.ready);

        let enough = dir.path().join("ggml-small.bin");
        std::fs::write(&enough, vec![0u8; MIN_MODEL_BYTES as usize]).unwrap();
        settings.asr.local.model_path = enough.to_string_lossy().into_owned();
        let report = evaluate_readiness(&settings);
        assert!(report.asr.ready);
        assert_eq!(report.asr.detail, "本地 Whisper 模型已就绪");
        assert!(report.issues.is_empty());
    }

    #[test]
    fn readiness_openai_requires_base_url_and_key() {
        let mut settings = Settings::default();
        settings.asr.provider = AsrProviderKind::OpenAi;
        settings.asr.openai.base_url = "https://example.com/v1".into();
        settings.asr.openai.api_key = "  ".into();
        let report = evaluate_readiness(&settings);
        assert!(!report.asr.ready);
        assert_eq!(report.asr.detail, "请填写 Base URL 与 API Key");
        assert_eq!(report.issues.len(), 1);

        settings.asr.openai.base_url = "  https://example.com/v1  ".into();
        settings.asr.openai.api_key = "sk-test".into();
        let report = evaluate_readiness(&settings);
        assert!(report.asr.ready);
        assert_eq!(report.asr.detail, "OpenAI 兼容识别已配置");
        assert!(report.issues.is_empty());
    }

    fn ready_asr_settings() -> (tempfile::TempDir, Settings) {
        let dir = tempfile::tempdir().unwrap();
        let path = model_file(&dir, MIN_MODEL_BYTES as usize);
        let mut settings = Settings::default();
        settings.asr.provider = AsrProviderKind::WhisperLocal;
        settings.asr.local.model_path = path.to_string_lossy().into_owned();
        (dir, settings)
    }

    #[test]
    fn readiness_translation_rules() {
        let (_dir, mut settings) = ready_asr_settings();
        settings.translation.provider = TranslationProviderKind::DeepL;
        let report = evaluate_readiness(&settings);
        assert!(!report.translation.ready);
        assert_eq!(report.translation.detail, "请填写 DeepL API Key");
        assert_eq!(report.issues, vec!["翻译服务：请填写 DeepL API Key"]);
        settings.translation.deepl.api_key = " key ".into();
        let report = evaluate_readiness(&settings);
        assert!(report.translation.ready);
        assert_eq!(report.translation.detail, "DeepL 已配置");
        assert!(report.issues.is_empty());

        settings.translation.provider = TranslationProviderKind::Microsoft;
        settings.translation.microsoft.api_key = "key".into();
        let report = evaluate_readiness(&settings);
        assert!(!report.translation.ready);
        assert_eq!(report.translation.detail, "请填写 API Key 与区域");
        settings.translation.microsoft.region = "eastasia".into();
        let report = evaluate_readiness(&settings);
        assert!(report.translation.ready);
        assert_eq!(report.translation.detail, "Microsoft Translator 已配置");

        settings.translation.provider = TranslationProviderKind::Llm;
        settings.translation.llm.base_url = " ".into();
        settings.translation.llm.model = "model".into();
        let report = evaluate_readiness(&settings);
        assert!(!report.translation.ready);
        assert_eq!(report.translation.detail, "请填写 Base URL 与模型");
        settings.translation.llm.base_url = "http://localhost:11434/v1".into();
        settings.translation.llm.model = "qwen".into();
        let report = evaluate_readiness(&settings);
        assert!(report.translation.ready);
        assert_eq!(report.translation.detail, "LLM 翻译已配置");

        settings.translation.provider = TranslationProviderKind::LibreTranslate;
        settings.translation.libretranslate.base_url = "  ".into();
        let report = evaluate_readiness(&settings);
        assert!(!report.translation.ready);
        assert_eq!(report.translation.detail, "请填写 Base URL");
        settings.translation.libretranslate.base_url = "https://libretranslate.com".into();
        let report = evaluate_readiness(&settings);
        assert!(report.translation.ready);
        assert_eq!(report.translation.detail, "LibreTranslate 已配置");

        settings.translation.provider = TranslationProviderKind::Google;
        settings.translation.source_language = "auto".into();
        let report = evaluate_readiness(&settings);
        assert!(report.translation.ready);
        assert!(report.issues.is_empty());
    }

    #[test]
    fn readiness_serializes_camel_case() {
        let (_dir, settings) = ready_asr_settings();
        let value = serde_json::to_value(evaluate_readiness(&settings)).unwrap();
        assert_eq!(value["asr"]["ready"], true);
        assert_eq!(value["translation"]["ready"], true);
        assert_eq!(value["issues"], serde_json::json!([]));
        assert_eq!(value["asr"]["detail"], "本地 Whisper 模型已就绪");
    }

    #[test]
    fn delete_rejects_active_and_missing_models() {
        let dir = tempfile::tempdir().unwrap();
        let models_dir = dir.path();
        let tiny = models_dir.join("ggml-tiny.bin");
        std::fs::write(&tiny, b"123").unwrap();
        let base = models_dir.join("ggml-base.bin");

        let err = delete_model_file("tiny", &tiny, models_dir).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(tiny.exists(), "被拒绝时不能删除文件");

        let err = delete_model_file("base", &tiny, models_dir).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));

        let err = delete_model_file("unknown", &tiny, models_dir).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));

        delete_model_file("tiny", &base, models_dir).unwrap();
        assert!(!tiny.exists());
    }

    #[test]
    fn verify_model_file_streams_hash_and_reports_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ggml-tiny.bin.part");
        std::fs::write(&path, b"hello world").unwrap();
        let expected = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9";
        assert_eq!(sha256_file(&path).unwrap(), expected);
        verify_model_file(&path, expected).unwrap();
        verify_model_file(&path, &expected.to_uppercase()).unwrap();

        let err = verify_model_file(&path, &"0".repeat(64)).unwrap_err();
        assert!(matches!(
            &err,
            AppError::Provider { provider, message }
                if provider == DOWNLOAD_PROVIDER && message.contains("SHA-256")
        ));

        // 分块流式读取：超过单次 64KB 缓冲区的文件也能正确计算。
        let large = dir.path().join("large.part");
        std::fs::write(&large, vec![0xabu8; 150 * 1024]).unwrap();
        let expected_large = {
            let mut hasher = Sha256::new();
            hasher.update(vec![0xabu8; 150 * 1024]);
            format!("{:x}", hasher.finalize())
        };
        assert_eq!(sha256_file(&large).unwrap(), expected_large);
    }

    #[test]
    fn download_size_tolerance_is_plus_minus_five_percent() {
        let expected = 75u64 * 1024 * 1024;
        assert!(size_within_tolerance(expected, 75));
        assert!(size_within_tolerance(expected * 95 / 100, 75));
        assert!(size_within_tolerance(expected * 105 / 100, 75));
        assert!(!size_within_tolerance(expected * 94 / 100, 75));
        assert!(!size_within_tolerance(expected * 106 / 100, 75));
        assert!(!size_within_tolerance(0, 75));
    }

    #[test]
    fn download_guard_rejects_concurrent_and_releases_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        let sink: crate::pipeline::EventSink = std::sync::Arc::new(|_| {});
        let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();

        let guard = try_acquire_download(&state, "tiny").unwrap();
        let err = match try_acquire_download(&state, "tiny") {
            Ok(_) => panic!("同一模型并发下载应被拒绝"),
            Err(err) => err,
        };
        assert!(matches!(err, AppError::Validation(message) if message == "该模型正在下载中"));

        // 不同模型可并行下载，互不阻塞。
        let other = try_acquire_download(&state, "base").unwrap();
        drop(other);
        drop(guard);
        try_acquire_download(&state, "tiny").unwrap();
    }

    #[test]
    fn download_source_prefers_explicit_override_over_saved_setting() {
        assert_eq!(
            resolve_download_source(None, ModelDownloadSource::Official),
            ModelDownloadSource::Official
        );
        assert_eq!(
            resolve_download_source(None, ModelDownloadSource::Mirror),
            ModelDownloadSource::Mirror
        );
        assert_eq!(
            resolve_download_source(
                Some(ModelDownloadSource::Mirror),
                ModelDownloadSource::Official
            ),
            ModelDownloadSource::Mirror
        );
        assert_eq!(
            resolve_download_source(
                Some(ModelDownloadSource::Official),
                ModelDownloadSource::Mirror
            ),
            ModelDownloadSource::Official
        );
    }

    fn seeded_history(
        dir: &tempfile::TempDir,
        sessions: usize,
        segments_per_session: usize,
    ) -> crate::storage::history_store::SqliteHistoryStore {
        let history =
            crate::storage::history_store::SqliteHistoryStore::open(&dir.path().join("history.db"))
                .unwrap();
        for _ in 0..sessions {
            let session = history.create_session("en", "zh-CN").unwrap();
            for index in 0..segments_per_session {
                history
                    .add_segment(
                        session,
                        1_000 + index as i64,
                        "hello world",
                        Some("你好世界"),
                        Some("en"),
                        500,
                        10,
                    )
                    .unwrap();
            }
        }
        history
    }

    #[test]
    fn data_stats_sums_db_files_models_and_history() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("shio.db");
        std::fs::write(&db_path, vec![0u8; 10]).unwrap();
        std::fs::write(dir.path().join("shio.db-wal"), vec![0u8; 20]).unwrap();
        std::fs::write(dir.path().join("shio.db-shm"), vec![0u8; 5]).unwrap();
        // 非 WAL/SHM 附属文件不计入。
        std::fs::write(dir.path().join("shio.db-journal"), vec![0u8; 99]).unwrap();

        let models_dir = dir.path().join("models");
        std::fs::create_dir_all(&models_dir).unwrap();
        let tiny = models_dir.join("ggml-tiny.bin");
        std::fs::File::create(&tiny)
            .unwrap()
            .set_len(MIN_MODEL_BYTES)
            .unwrap();
        // 模型目录中的非模型文件不计入。
        std::fs::write(models_dir.join("notes.txt"), vec![0u8; 100]).unwrap();
        let active = models_dir.join("ggml-base.bin");

        let history = seeded_history(&dir, 1, 2);
        let stats = compute_data_stats(&db_path, &models_dir, &active, &history).unwrap();
        assert_eq!(stats.db_size_bytes, 35);
        assert_eq!(stats.model_size_bytes, MIN_MODEL_BYTES);
        assert_eq!(stats.models_downloaded, 1);
        assert_eq!(stats.session_count, 1);
        assert_eq!(stats.segment_count, 2);
        let value = serde_json::to_value(&stats).unwrap();
        assert_eq!(value["dbSizeBytes"], 35);
        assert_eq!(value["modelSizeBytes"], MIN_MODEL_BYTES);
        assert_eq!(value["modelsDownloaded"], 1);
        assert_eq!(value["sessionCount"], 1);
        assert_eq!(value["segmentCount"], 2);
    }

    #[test]
    fn data_stats_handles_missing_files_and_empty_history() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("missing.db");
        let history = seeded_history(&dir, 0, 0);
        let models_dir = dir.path().join("models");
        let active = dir.path().join("active.bin");
        let stats = compute_data_stats(&db_path, &models_dir, &active, &history).unwrap();
        assert_eq!(stats.db_size_bytes, 0);
        assert_eq!(stats.model_size_bytes, 0);
        assert_eq!(stats.models_downloaded, 0);
        assert_eq!(stats.session_count, 0);
        assert_eq!(stats.segment_count, 0);
    }

    #[test]
    fn data_stats_counts_multiple_sessions_and_downloaded_models() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("shio.db");
        let models_dir = dir.path().join("models");
        std::fs::create_dir_all(&models_dir).unwrap();
        for file in ["ggml-tiny.bin", "ggml-small.bin"] {
            std::fs::File::create(models_dir.join(file))
                .unwrap()
                .set_len(2048)
                .unwrap();
        }
        let history = seeded_history(&dir, 2, 3);
        let stats = compute_data_stats(
            &db_path,
            &models_dir,
            &models_dir.join("ggml-tiny.bin"),
            &history,
        )
        .unwrap();
        assert_eq!(stats.db_size_bytes, 0);
        assert_eq!(stats.model_size_bytes, 4096);
        assert_eq!(stats.models_downloaded, 2);
        assert_eq!(stats.session_count, 2);
        assert_eq!(stats.segment_count, 6);
    }
}
