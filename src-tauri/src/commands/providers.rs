use super::settings::{persist_settings, resolve_draft_settings};
use crate::audio::pcm;
use crate::domain::error::{AppError, AppResult};
use crate::domain::model::{BenchmarkResult, SpeechModelKind, SpeechModelSpec, SpeechModelStatus};
use crate::domain::settings::*;
use crate::frontend_events::{ModelDownloadPayload, EVENT_MODEL_DOWNLOAD};
use crate::paths;
use crate::providers::model_catalog::{self, SHERPA_MODEL_ID};
use crate::providers::{self, expand_tilde, whisper_models};
use crate::state::AppState;
use crate::storage::history_store::HistoryStore;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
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
type D = DataStats;
type Hist = dyn HistoryStore;
const DOWNLOAD_PROVIDER: &str = "model_download";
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
    AppError::Provider { provider: DOWNLOAD_PROVIDER.into(), message: message.into(), retryable: false }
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
pub fn list_speech_models(state: St<'_>) -> Vec<SpeechModelStatus> {
    let (active_whisper, sherpa_dir, speaker_id) = {
        let s = state.settings.read().unwrap();
        (expand_tilde(&s.asr.local.model_path), expand_tilde(&s.asr.sherpa.model_dir), s.asr.diarization.embedding_model_id.clone())
    };
    model_catalog::specs()
        .iter()
        .map(|spec| {
            let dir = model_catalog::model_dir(spec);
            let active = match spec.kind {
                SpeechModelKind::Whisper => spec.files.first().map(|f| model_catalog::model_file_path(spec, &f.file_name) == active_whisper).unwrap_or(false),
                SpeechModelKind::SherpaStreaming => dir == sherpa_dir,
                SpeechModelKind::SpeakerEmbedding => spec.id == speaker_id,
            };
            let size_bytes = spec
                .files
                .iter()
                .filter_map(|f| std::fs::metadata(model_catalog::model_file_path(spec, &f.file_name)).ok())
                .filter(|m| m.is_file())
                .map(|m| m.len())
                .sum();
            SpeechModelStatus {
                id: spec.id.clone(),
                kind: spec.kind,
                label: spec.label.clone(),
                dir: dir.to_string_lossy().into_owned(),
                downloaded: model_catalog::is_downloaded(spec),
                size_bytes,
                active,
            }
        })
        .collect()
}
fn saved_source(settings: &Settings, kind: SpeechModelKind) -> Src {
    match kind {
        SpeechModelKind::SherpaStreaming => settings.asr.sherpa.download_source,
        SpeechModelKind::Whisper | SpeechModelKind::SpeakerEmbedding => settings.asr.local.download_source,
    }
}
#[tauri::command]
pub fn delete_speech_model(state: St<'_>, id: Str) -> Res<()> {
    let spec = model_catalog::find_spec(&id).ok_or_else(|| AppError::Validation(format!("未知的模型：{id}")))?;
    let dir = model_catalog::model_dir(spec);
    let in_use = {
        let s = state.settings.read().unwrap();
        match spec.kind {
            SpeechModelKind::Whisper => {
                let active = expand_tilde(&s.asr.local.model_path);
                spec.files.iter().any(|f| model_catalog::model_file_path(spec, &f.file_name) == active)
            }
            SpeechModelKind::SherpaStreaming => expand_tilde(&s.asr.sherpa.model_dir) == dir,
            SpeechModelKind::SpeakerEmbedding => s.asr.diarization.enabled,
        }
    };
    if in_use {
        let msg = match spec.kind {
            SpeechModelKind::SpeakerEmbedding => "说话人分离正在使用该模型，请先关闭说话人分离",
            SpeechModelKind::Whisper | SpeechModelKind::SherpaStreaming => "当前正在使用该模型，请先切换其他模型",
        };
        return Err(AppError::Validation(msg.into()));
    }
    let existing: Vec<PathBuf> = spec.files.iter().map(|f| model_catalog::model_file_path(spec, &f.file_name)).filter(|p| p.is_file()).collect();
    if existing.is_empty() {
        return Err(AppError::NotFound(format!("模型文件不存在：{}", spec.id)));
    }
    if spec.kind == SpeechModelKind::Whisper {
        for path in existing {
            std::fs::remove_file(path)?;
        }
    } else {
        std::fs::remove_dir_all(&dir)?;
    }
    Ok(())
}
pub(crate) fn size_within_tolerance(actual_bytes: u64, expected_mb: u32) -> bool {
    model_catalog::size_within_tolerance(actual_bytes, expected_mb)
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
struct DownloadProgress<'a> {
    app: &'a AppHandle,
    name: &'a str,
    done: u64,
    total: u64,
}
async fn fetch_file(client: &reqwest::Client, url: &str, part_path: &Path, progress: &mut DownloadProgress<'_>, expected_file: u64) -> AppResult<u64> {
    let response = client.get(url).send().await.map_err(|err| derr(format!("请求下载地址失败：{}", providers::network_error_message(&err))))?;
    let status = response.status();
    if !status.is_success() {
        return Err(derr(format!("下载服务返回 HTTP {}", status.as_u16())));
    }
    let content_len = response.content_length().unwrap_or(expected_file);
    progress.total = progress.total.saturating_sub(expected_file) + content_len;
    let mut stream = response.bytes_stream();
    let mut out = tokio::fs::File::create(part_path).await.map_err(|err| derr(format!("创建临时文件失败：{err}")))?;
    let mut file_bytes: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| derr(format!("下载中断：{}", providers::network_error_message(&err))))?;
        out.write_all(&chunk).await.map_err(|err| derr(format!("写入模型文件失败：{err}")))?;
        let len = chunk.len() as u64;
        file_bytes += len;
        progress.done += len;
        prog(progress.app, progress.name, progress.done, progress.total.max(progress.done), false);
    }
    out.flush().await.map_err(|err| derr(format!("写入模型文件失败：{err}")))?;
    Ok(file_bytes)
}
#[tauri::command]
pub async fn download_speech_model(app: H, state: St<'_>, id: Str, source: OptSrc) -> Res<Str> {
    let spec: &'static SpeechModelSpec = model_catalog::find_spec(&id).ok_or_else(|| AppError::Validation(format!("未知的模型：{id}")))?;
    let _guard = try_acquire_download(state.inner(), &id)?;
    let (src, proxy) = {
        let s = state.settings.read().unwrap();
        (resolve_download_source(source, saved_source(&s, spec.kind)), s.proxy.clone())
    };
    let dir = model_catalog::model_dir(spec);
    tokio::fs::create_dir_all(&dir).await?;
    let builder = reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(30 * 60));
    let client = providers::apply_proxy(builder, &proxy)?.build().map_err(|err| derr(format!("初始化下载客户端失败：{err}")))?;
    let expected_total: u64 = spec.files.iter().map(|f| u64::from(f.size_mb) * 1024 * 1024).sum();
    let mut progress = DownloadProgress { app: &app, name: &id, done: 0, total: expected_total };
    for file in &spec.files {
        let url = model_catalog::file_url(spec, file, src);
        let final_path = model_catalog::model_file_path(spec, &file.file_name);
        let part_path = dir.join(format!("{}.part", file.file_name));
        let expected_file = u64::from(file.size_mb) * 1024 * 1024;
        let file_bytes = match fetch_file(&client, &url, &part_path, &mut progress, expected_file).await {
            Ok(bytes) => bytes,
            Err(err) => {
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err(err);
            }
        };
        let outcome: AppResult<()> = async {
            if !size_within_tolerance(file_bytes, file.size_mb) {
                return Err(derr(format!("下载的文件 {} 大小与预期不符", file.file_name)));
            }
            if let Some(expected) = file.sha256.as_deref() {
                verify_model_file(&part_path, expected)?;
            }
            tokio::fs::rename(&part_path, &final_path).await.map_err(|err| derr(format!("保存模型文件失败：{err}")))
        }
        .await;
        if let Err(err) = outcome {
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(err);
        }
    }
    let downloaded_path = match spec.kind {
        SpeechModelKind::SherpaStreaming => dir.clone(),
        SpeechModelKind::Whisper | SpeechModelKind::SpeakerEmbedding => spec.files.first().map(|f| model_catalog::model_file_path(spec, &f.file_name)).unwrap_or_else(|| dir.clone()),
    };
    let path_str = downloaded_path.to_string_lossy().into_owned();
    match spec.kind {
        SpeechModelKind::Whisper => {
            if !whisper_models::is_usable_model_file(&active(state.inner())) {
                let mut next = state.settings.read().unwrap().clone();
                next.asr.local.model_path = path_str.clone();
                if let Err(err) = persist_settings(&app, state.inner(), next) {
                    log::warn!("自动切换当前 Whisper 模型失败：{err}");
                }
            }
        }
        SpeechModelKind::SherpaStreaming => {
            let mut next = state.settings.read().unwrap().clone();
            next.asr.sherpa.model_dir = path_str.clone();
            if let Err(err) = persist_settings(&app, state.inner(), next) {
                log::warn!("自动切换 Sherpa 模型目录失败：{err}");
            }
        }
        SpeechModelKind::SpeakerEmbedding => {}
    }
    prog(&app, &id, progress.done, progress.total.max(progress.done), true);
    Ok(path_str)
}
fn active_model_id(settings: &Settings) -> String {
    match settings.asr.provider {
        AsrProviderKind::WhisperLocal => {
            let active = expand_tilde(&settings.asr.local.model_path);
            let found = model_catalog::specs().iter().find(|s| {
                s.kind == SpeechModelKind::Whisper && s.files.iter().any(|f| model_catalog::model_file_path(s, &f.file_name) == active)
            });
            found.map(|s| s.id.clone()).unwrap_or_else(|| "whisper_local".into())
        }
        AsrProviderKind::Sherpa => {
            let dir = expand_tilde(&settings.asr.sherpa.model_dir);
            let found = model_catalog::specs().iter().find(|s| s.kind == SpeechModelKind::SherpaStreaming && model_catalog::model_dir(s) == dir);
            found.map(|s| s.id.clone()).unwrap_or_else(|| "sherpa".into())
        }
        AsrProviderKind::OpenAi => "openai".into(),
    }
}
#[tauri::command]
pub async fn benchmark_asr(state: St<'_>, model_id: Option<String>) -> Res<BenchmarkResult> {
    let mut settings = state.settings.read().unwrap().clone();
    let reported_id = match model_id.as_deref() {
        Some(id) => {
            let spec = model_catalog::find_spec(id).ok_or_else(|| AppError::Validation(format!("未知的模型：{id}")))?;
            if spec.kind == SpeechModelKind::Whisper {
                let file = spec.files.first().ok_or_else(|| AppError::Validation(format!("模型 {id} 缺少文件定义")))?;
                settings.asr.provider = AsrProviderKind::WhisperLocal;
                settings.asr.local.model_path = model_catalog::model_file_path(spec, &file.file_name).to_string_lossy().into_owned();
            }
            spec.id.clone()
        }
        None => active_model_id(&settings),
    };
    let asr = providers::build_asr_provider(&settings.asr, &settings.proxy)?;
    let (samples, rate) = pcm::decode_wav_mono(providers::TEST_SPEECH_WAV)?;
    let samples = if rate == pcm::TARGET_SAMPLE_RATE { samples } else { pcm::resample(&samples, rate, pcm::TARGET_SAMPLE_RATE) };
    let wav = pcm::encode_wav_16k_mono(&samples);
    let input = providers::AsrInput { wav, language: None, prompt: providers::asr_glossary_prompt(&settings.translation.glossary) };
    let started = Instant::now();
    let output = asr.transcribe(input).await?;
    let elapsed_ms = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
    Ok(BenchmarkResult { model_id: reported_id, elapsed_ms, text: output.text, detected_language: output.detected_language })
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
const ASR_DETAILS: [(&str, &str); 3] = [
    ("模型已就绪", "尚未下载模型，请在设置中下载"),
    ("服务已配置", "请填写服务地址与 API Key"),
    ("流式模型已就绪", "尚未下载流式识别模型，请在设置中下载"),
];
const TR_DETAILS: [(&str, &str); 5] = [
    ("可直接使用", ""),
    ("密钥已配置", "请填写 DeepL API Key"),
    ("密钥与区域已配置", "请填写 API Key 与区域"),
    ("服务地址与模型已配置", "请填写服务地址与模型"),
    ("服务地址已配置", "请填写服务地址"),
];
pub(crate) fn evaluate_readiness(settings: &Settings) -> EngineReadiness {
    let has = |v: &str| !v.trim().is_empty();
    let model = expand_tilde(&settings.asr.local.model_path);
    let oa = &settings.asr.openai;
    let sherpa_ready = model_catalog::find_spec(SHERPA_MODEL_ID).map(model_catalog::is_downloaded).unwrap_or(false);
    let (ready, idx) = match settings.asr.provider {
        AsrProviderKind::WhisperLocal => (whisper_models::is_usable_model_file(&model), 0),
        AsrProviderKind::OpenAi => (has(&oa.base_url) && has(&oa.api_key), 1),
        AsrProviderKind::Sherpa => (sherpa_ready, 2),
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
pub(crate) fn compute_data_stats(db: &P, hist: &Hist) -> AppResult<D> {
    let bytes = |p: &Path| std::fs::metadata(p).map(|m| if m.is_file() { m.len() } else { 0 }).unwrap_or(0);
    let db_bytes = |suffix: &str| {
        let mut name = db.as_os_str().to_os_string();
        name.push(suffix);
        bytes(Path::new(&name))
    };
    let (mut model_size_bytes, mut models_downloaded) = (0u64, 0u32);
    for spec in model_catalog::specs() {
        if !model_catalog::is_downloaded(spec) {
            continue;
        }
        models_downloaded = models_downloaded.saturating_add(1);
        model_size_bytes += spec
            .files
            .iter()
            .filter_map(|f| std::fs::metadata(model_catalog::model_file_path(spec, &f.file_name)).ok())
            .map(|m| m.len())
            .sum::<u64>();
    }
    let sessions = hist.list_sessions()?;
    let segment_count = sessions.iter().fold(0u32, |n, s| n.saturating_add(s.segment_count));
    Ok(D {
        db_size_bytes: db_bytes("") + db_bytes("-wal") + db_bytes("-shm"),
        model_size_bytes,
        models_downloaded,
        session_count: u32::try_from(sessions.len()).unwrap_or(u32::MAX),
        segment_count,
    })
}
#[tauri::command]
pub fn data_stats(state: St<'_>) -> Res<DataStats> {
    compute_data_stats(&paths::db_path(), state.history.as_ref())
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

    fn ready_asr_settings() -> (tempfile::TempDir, Settings) {
        let dir = tempfile::tempdir().unwrap();
        let path = model_file(&dir, MIN_MODEL_BYTES as usize);
        let mut settings = Settings::default();
        settings.asr.provider = AsrProviderKind::WhisperLocal;
        settings.asr.local.model_path = path.to_string_lossy().into_owned();
        (dir, settings)
    }

    #[test]
    fn readiness_whisper_local_requires_usable_model() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = Settings::default();
        settings.asr.provider = AsrProviderKind::WhisperLocal;
        settings.asr.local.model_path = dir.path().join("missing.bin").to_string_lossy().into_owned();
        let report = evaluate_readiness(&settings);
        assert!(!report.asr.ready);
        assert_eq!(report.asr.detail, "尚未下载模型，请在设置中下载");
        assert!(report.translation.ready);
        assert_eq!(report.translation.detail, "可直接使用");
        assert_eq!(report.issues, vec!["语音识别：尚未下载模型，请在设置中下载"]);

        settings.asr.local.model_path = model_file(&dir, 1024).to_string_lossy().into_owned();
        assert!(!evaluate_readiness(&settings).asr.ready);

        let enough = dir.path().join("ggml-small.bin");
        std::fs::write(&enough, vec![0u8; MIN_MODEL_BYTES as usize]).unwrap();
        settings.asr.local.model_path = enough.to_string_lossy().into_owned();
        let report = evaluate_readiness(&settings);
        assert!(report.asr.ready);
        assert_eq!(report.asr.detail, "模型已就绪");
        assert!(report.issues.is_empty());
    }

    #[test]
    fn readiness_openai_requires_base_url_and_key() {
        let mut settings = Settings::default();
        settings.asr.provider = AsrProviderKind::OpenAi;
        settings.asr.openai.api_key = "  ".into();
        let report = evaluate_readiness(&settings);
        assert!(!report.asr.ready);
        assert_eq!(report.asr.detail, "请填写服务地址与 API Key");
        assert_eq!(report.issues.len(), 1);
        settings.asr.openai.base_url = "https://example.com/v1".into();
        settings.asr.openai.api_key = "sk-test".into();
        let report = evaluate_readiness(&settings);
        assert!(report.asr.ready);
        assert_eq!(report.asr.detail, "服务已配置");
        assert!(report.issues.is_empty());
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
        assert!(evaluate_readiness(&settings).translation.ready);

        settings.translation.provider = TranslationProviderKind::Microsoft;
        settings.translation.microsoft.api_key = "key".into();
        assert_eq!(evaluate_readiness(&settings).translation.detail, "请填写 API Key 与区域");
        settings.translation.microsoft.region = "eastasia".into();
        assert!(evaluate_readiness(&settings).translation.ready);

        settings.translation.provider = TranslationProviderKind::Llm;
        settings.translation.llm.base_url = " ".into();
        settings.translation.llm.model = "model".into();
        assert_eq!(evaluate_readiness(&settings).translation.detail, "请填写服务地址与模型");
        settings.translation.llm.base_url = "http://localhost:11434/v1".into();
        assert!(evaluate_readiness(&settings).translation.ready);

        settings.translation.provider = TranslationProviderKind::LibreTranslate;
        settings.translation.libretranslate.base_url = "  ".into();
        assert_eq!(evaluate_readiness(&settings).translation.detail, "请填写服务地址");
        settings.translation.libretranslate.base_url = "https://libretranslate.com".into();
        assert!(evaluate_readiness(&settings).translation.ready);

        settings.translation.provider = TranslationProviderKind::Google;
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
        assert_eq!(value["asr"]["detail"], "模型已就绪");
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
        assert!(matches!(&err, AppError::Provider { provider, message, .. } if provider == DOWNLOAD_PROVIDER && message.contains("SHA-256")));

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
    fn download_size_tolerance_and_source_resolution() {
        let expected = 75u64 * 1024 * 1024;
        assert!(size_within_tolerance(expected, 75));
        assert!(size_within_tolerance(expected * 95 / 100, 75));
        assert!(size_within_tolerance(expected * 105 / 100, 75));
        assert!(!size_within_tolerance(expected * 94 / 100, 75));
        assert!(!size_within_tolerance(expected * 106 / 100, 75));
        assert!(!size_within_tolerance(0, 75));
        assert_eq!(resolve_download_source(None, ModelDownloadSource::Official), ModelDownloadSource::Official);
        assert_eq!(resolve_download_source(None, ModelDownloadSource::Mirror), ModelDownloadSource::Mirror);
        assert_eq!(resolve_download_source(Some(ModelDownloadSource::Mirror), ModelDownloadSource::Official), ModelDownloadSource::Mirror);
        assert_eq!(resolve_download_source(Some(ModelDownloadSource::Official), ModelDownloadSource::Mirror), ModelDownloadSource::Official);
    }

    #[test]
    fn download_guard_rejects_concurrent_and_releases_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        let sink: crate::pipeline::EventSink = std::sync::Arc::new(|_| {});
        let state = AppState::initialize(dir.path().to_path_buf(), sink).unwrap();
        let guard = try_acquire_download(&state, "tiny").unwrap();
        match try_acquire_download(&state, "tiny") {
            Ok(_) => panic!("同一模型并发下载应被拒绝"),
            Err(err) => assert!(matches!(err, AppError::Validation(message) if message == "该模型正在下载中")),
        }
        let other = try_acquire_download(&state, "base").unwrap();
        drop(other);
        drop(guard);
        try_acquire_download(&state, "tiny").unwrap();
    }

    #[test]
    fn data_stats_counts_sessions_segments_and_db_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("shio.db");
        let history = crate::storage::history_store::SqliteHistoryStore::open(&db, None).unwrap();
        let session = history.create_session("en", "zh-CN").unwrap();
        history.add_segment(session, crate::domain::subtitle::NewSegment { ts_ms: 1, original: "hello", translated: Some("你好"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10 }).unwrap();
        let stats = compute_data_stats(&db, &history).unwrap();
        assert_eq!(stats.session_count, 1);
        assert_eq!(stats.segment_count, 1);
        assert!(stats.db_size_bytes > 0);
    }
}
