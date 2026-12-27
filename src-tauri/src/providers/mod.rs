//! 翻译与语音识别服务商抽象与工厂。
pub mod asr_openai; pub mod asr_sherpa; pub mod asr_whisper; pub mod cache; pub mod model_catalog;
pub mod resilience; pub mod translate_custom; pub mod translate_deepl; pub mod translate_google; pub mod translate_llm; pub mod whisper_models;
use std::{path::PathBuf, sync::Arc, time::Duration};
use async_trait::async_trait;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{AsrProviderKind, AsrSettings, AudioSettings, ProxyMode, ProxySettings, TranslationProviderKind, TranslationSettings};
use self::{
    asr_openai::OpenAiAsr, asr_whisper::WhisperLocalAsr, resilience::{CachingTranslator, FallbackTranslator, RetryingTranslator},
    translate_custom::CustomTranslator, translate_deepl::DeepLTranslator, translate_google::GoogleTranslator, translate_llm::{LlmOptions, LlmTranslator},
};
#[derive(Clone, Debug, Default)]
pub struct TranslateRequest { pub text: String, pub source: String, pub target: String, pub context: Vec<String> }
#[derive(Clone, Debug, PartialEq)]
pub struct TranslateOutput { pub text: String, pub detected_source: Option<String>, pub provider: Option<String>, pub tokens_in: Option<u32>, pub tokens_out: Option<u32> }
impl TranslateOutput {
    pub fn new(text: impl Into<String>, detected_source: Option<String>, provider: &str) -> Self {
        Self { text: text.into(), detected_source, provider: Some(provider.to_string()), tokens_in: None, tokens_out: None }
    }
}
#[async_trait]
pub trait TranslateProvider: Send + Sync {
    fn name(&self) -> &'static str;
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput>;
}
#[derive(Clone, Debug)]
pub struct AsrInput { pub wav: Vec<u8>, pub language: Option<String>, pub prompt: Option<String> }
#[derive(Clone, Debug, PartialEq)]
pub struct AsrOutput { pub text: String, pub detected_language: Option<String> }
#[async_trait]
pub trait AsrProvider: Send + Sync {
    fn name(&self) -> &'static str;
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput>;
    fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> { None }
    fn prepare(&self) -> AppResult<()> { Ok(()) }
}
/// 流式识别可用的分段参数（来自音频设置）；离线模型按此自行切分语音段，流式模型可忽略。
#[derive(Clone, Debug, PartialEq)]
pub struct StreamConfig { pub silence_ms: u32, pub max_segment_ms: u32, pub threshold: f32 }
impl Default for StreamConfig {
    fn default() -> Self {
        let audio = crate::domain::settings::AudioSettings::default();
        Self { silence_ms: audio.silence_ms, max_segment_ms: audio.max_segment_ms, threshold: audio.threshold }
    }
}
impl From<crate::audio::segmenter::SegmenterConfig> for StreamConfig {
    fn from(config: crate::audio::segmenter::SegmenterConfig) -> Self { Self { silence_ms: config.silence_ms, max_segment_ms: config.max_segment_ms, threshold: config.threshold } }
}
impl From<&AudioSettings> for StreamConfig {
    fn from(audio: &AudioSettings) -> Self { Self { silence_ms: audio.silence_ms, max_segment_ms: audio.max_segment_ms, threshold: audio.threshold } }
}
pub trait StreamingRecognizer: Send + Sync {
    fn create_stream(&self) -> AppResult<Box<dyn StreamingStream + Send>>;
    fn create_stream_with_config(&self, config: &StreamConfig) -> AppResult<Box<dyn StreamingStream + Send>> {
        let _ = config;
        self.create_stream()
    }
}
/// 一个已收束的识别段：文本与该段实际音频（16 kHz 单声道采样，由识别流负责切分）。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FinishedSegment { pub text: String, pub samples: Vec<f32> }
pub trait StreamingStream: Send {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()>;
    fn partial(&mut self) -> AppResult<String>;
    fn is_endpoint(&self) -> bool;
    fn finish_segment(&mut self) -> AppResult<FinishedSegment>;
    fn reset(&mut self) -> AppResult<()>;
    fn take_decode_ms(&mut self) -> u32 { 0 }
    fn detected_language(&self) -> Option<String> { None }
    /// 当前未收束语音段的音频时长（毫秒），用于 interim 事件。
    fn segment_duration_ms(&self) -> u32 { 0 }
    /// 刚收束段的尾随静音时长（毫秒）；识别流自行做端点检测时提供，供延迟统计使用。
    fn endpoint_wait_ms(&self) -> Option<u32> { None }
}
pub const TEST_SPEECH_WAV: &[u8] = include_bytes!("../../assets/test_speech.wav");
pub fn expand_tilde(path: &str) -> PathBuf {
    let rest = match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        Some(rest) => rest, None if path == "~" => "", None => return PathBuf::from(path),
    };
    match dirs::home_dir() { Some(home) if rest.is_empty() => home, Some(home) => home.join(rest), None => PathBuf::from(path) }
}
pub fn apply_proxy(builder: reqwest::ClientBuilder, proxy: &ProxySettings) -> AppResult<reqwest::ClientBuilder> {
    match proxy.mode {
        ProxyMode::Auto => Ok(builder),
        ProxyMode::Off => Ok(builder.no_proxy()),
        ProxyMode::Custom => {
            let raw = proxy.url.trim();
            if raw.is_empty() { return Err(provider_error("proxy", "自定义代理地址为空，请在设置中填写代理地址")); }
            let configured = reqwest::Proxy::all(raw).map_err(|err| provider_error("proxy", format!("代理地址无效：{err}")))?;
            Ok(builder.proxy(configured))
        }
    }
}
pub fn build_asr_provider(cfg: &AsrSettings, audio: &AudioSettings, proxy: &ProxySettings) -> AppResult<Arc<dyn AsrProvider>> {
    match cfg.provider {
        AsrProviderKind::WhisperLocal => Ok(Arc::new(WhisperLocalAsr::new(expand_tilde(&cfg.local.model_path), cfg.local.use_gpu, cfg.local.num_threads))),
        AsrProviderKind::OpenAi => {
            let c = &cfg.openai;
            Ok(Arc::new(OpenAiAsr::new(http_client(proxy)?, c.base_url.clone(), c.api_key.clone(), c.model.clone())))
        }
        AsrProviderKind::Sherpa => Ok(Arc::new(asr_sherpa::SherpaProvider::load(&cfg.sherpa, &StreamConfig::from(audio))?)),
    }
}
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
pub fn http_client(proxy: &ProxySettings) -> AppResult<reqwest::Client> {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(reqwest::header::ACCEPT_LANGUAGE, reqwest::header::HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"));
    let builder = reqwest::Client::builder().timeout(Duration::from_secs(30)).user_agent(USER_AGENT).default_headers(headers);
    apply_proxy(builder, proxy)?.build().map_err(|err| provider_error("proxy", format!("初始化网络客户端失败：{err}")))
}
fn build_translation_kind(kind: TranslationProviderKind, cfg: &TranslationSettings, client: &reqwest::Client) -> Arc<dyn TranslateProvider> {
    match kind {
        TranslationProviderKind::Google => Arc::new(GoogleTranslator::new(client.clone())),
        TranslationProviderKind::DeepL => Arc::new(DeepLTranslator::new(client.clone(), cfg.deepl.api_key.clone(), cfg.deepl.pro)),
        TranslationProviderKind::Llm => Arc::new(LlmTranslator::new(client.clone(), cfg.llm.base_url.clone(), cfg.llm.api_key.clone(), cfg.llm.model.clone(), LlmOptions::from(&cfg.llm))),
        TranslationProviderKind::Custom => Arc::new(CustomTranslator::new(client.clone(), cfg.custom.url.clone(), cfg.custom.api_key.clone(), cfg.custom.headers.clone())),
    }
}
pub fn build_translate_provider(cfg: &TranslationSettings, proxy: &ProxySettings, cache: &Arc<cache::TranslationCache>) -> AppResult<Arc<dyn TranslateProvider>> {
    let client = http_client(proxy)?;
    let mut kinds = vec![cfg.provider];
    for kind in &cfg.fallback_providers { if !kinds.contains(kind) { kinds.push(*kind); } }
    let mut chain: Vec<Arc<dyn TranslateProvider>> = Vec::with_capacity(kinds.len());
    for kind in kinds {
        let base = build_translation_kind(kind, cfg, &client);
        chain.push(Arc::new(RetryingTranslator::new(base, cfg.retry_max_attempts, cfg.retry_base_delay_ms)));
    }
    let primary_name = chain.first().map(|p| p.name()).unwrap_or("translate");
    let mut provider: Arc<dyn TranslateProvider> = Arc::new(FallbackTranslator::new(chain));
    if cfg.cache_enabled { provider = Arc::new(CachingTranslator::new(provider, cache.clone(), primary_name)); }
    Ok(provider)
}
pub(crate) fn coded_error(code: &str, message: impl Into<String>) -> AppError { AppError::coded(code, message) }
pub(crate) fn is_retryable_translation_error(err: &AppError) -> bool {
    match err {
        AppError::Provider { retryable: true, .. } => true,
        AppError::Coded { code, .. } => matches!(code.as_str(), "provider.rate_limited" | "provider.timeout" | "provider.network"),
        _ => false,
    }
}
pub(crate) fn provider_error(provider: &str, message: impl Into<String>) -> AppError {
    AppError::Provider { provider: provider.into(), message: message.into(), retryable: false }
}
pub(crate) fn retryable_provider_error(provider: &str, message: impl Into<String>) -> AppError {
    AppError::Provider { provider: provider.into(), message: message.into(), retryable: true }
}
pub(crate) fn network_error_message(err: &reqwest::Error) -> &'static str {
    if err.is_timeout() { "请求超时，请检查网络或代理设置" }
    else if err.is_connect() { "无法连接到服务，请检查网络或代理设置" }
    else if err.is_body() || err.is_decode() { "读取响应失败" }
    else { "网络请求失败，请检查网络或代理设置" }
}
pub(crate) fn network_error(provider: &str, err: reqwest::Error) -> AppError {
    let message = format!("{provider}：{}", network_error_message(&err));
    if err.is_timeout() { coded_error("provider.timeout", message) } else { coded_error("provider.network", message) }
}
pub(crate) fn unexpected_response(provider: &str, detail: &str) -> AppError { provider_error(provider, format!("响应格式不符合预期：{detail}")) }
pub(crate) async fn send_request(provider: &str, builder: reqwest::RequestBuilder) -> AppResult<reqwest::Response> {
    builder.send().await.map_err(|e| network_error(provider, e))
}
pub(crate) async fn read_json_response(provider: &str, resp: reqwest::Response) -> AppResult<serde_json::Value> {
    let status = resp.status();
    let body = resp.text().await.map_err(|e| network_error(provider, e))?;
    if !status.is_success() { return Err(http_status_error(provider, status, &body)); }
    serde_json::from_str(&body).map_err(|e| provider_error(provider, format!("响应解析失败：{e}")))
}
fn http_status_error(provider: &str, status: reqwest::StatusCode, body: &str) -> AppError {
    let trimmed = body.trim();
    let detail = if status == reqwest::StatusCode::TOO_MANY_REQUESTS { "请求过于频繁（已触发服务商限流），请稍后重试或切换其他服务".to_string() }
        else if trimmed.is_empty() { "服务商未返回错误详情".to_string() }
        else if trimmed.starts_with('<') { "服务商返回了 HTML 错误页面".to_string() }
        else { trimmed.chars().take(200).collect() };
    let message = format!("{provider} HTTP {status}: {detail}");
    match status.as_u16() {
        401 | 403 => coded_error("provider.auth", message),
        408 => coded_error("provider.timeout", message),
        429 => coded_error("provider.rate_limited", message),
        code if (500..=599).contains(&code) => retryable_provider_error(provider, message),
        _ => provider_error(provider, message),
    }
}
pub(crate) async fn send_json(provider: &str, builder: reqwest::RequestBuilder) -> AppResult<serde_json::Value> {
    read_json_response(provider, send_request(provider, builder).await?).await
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;
    use crate::domain::settings::ProxySettings;
    pub use serde_json::json;
    pub use wiremock::matchers::{body_json, header, method, path, query_param};
    pub use wiremock::{Mock, MockServer, ResponseTemplate};
    pub fn client() -> reqwest::Client { http_client(&ProxySettings::default()).unwrap() }
    pub fn req(text: &str, source: &str, target: &str) -> TranslateRequest { TranslateRequest { text: text.into(), source: source.into(), target: target.into(), context: Vec::new() } }
    pub fn hello_req() -> TranslateRequest { req("hello world", "auto", "zh-CN") }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::{AsrProviderKind, AsrSettings, TranslationProviderKind, TranslationSettings};
    #[test]
    fn factories_tilde_and_split_endpoint() {
        let proxy = ProxySettings::default();
        for (kind, expected) in [(AsrProviderKind::WhisperLocal, "whisper_local"), (AsrProviderKind::OpenAi, "openai")] { assert_eq!(build_asr_provider(&AsrSettings { provider: kind, ..Default::default() }, &AudioSettings::default(), &proxy).unwrap().name(), expected); }
        let cache = Arc::new(cache::TranslationCache::new(8));
        let kinds = [TranslationProviderKind::Google, TranslationProviderKind::DeepL, TranslationProviderKind::Llm, TranslationProviderKind::Custom];
        for kind in kinds { assert_eq!(build_translate_provider(&TranslationSettings { provider: kind, ..Default::default() }, &proxy, &cache).unwrap().name(), "fallback"); }
        let s = TranslationSettings { provider: TranslationProviderKind::Google, fallback_providers: vec![TranslationProviderKind::DeepL, TranslationProviderKind::Custom, TranslationProviderKind::Google], ..Default::default() };
        assert_eq!(build_translate_provider(&s, &proxy, &cache).unwrap().name(), "fallback");
        let home = dirs::home_dir().unwrap(); assert_eq!(expand_tilde("~"), home); assert_eq!(expand_tilde("~/.shio/models/ggml-large-v3-turbo-q5_0.bin"), home.join(".shio/models/ggml-large-v3-turbo-q5_0.bin"));
        assert_eq!(expand_tilde("Z:/models/ggml-base.bin"), PathBuf::from("Z:/models/ggml-base.bin")); assert_eq!(expand_tilde("relative/path"), PathBuf::from("relative/path"));
    }
    #[test]
    fn proxy_form_helpers_and_errors() {
        assert!(http_client(&ProxySettings::default()).is_ok()); assert!(http_client(&ProxySettings { mode: ProxyMode::Off, url: String::new() }).is_ok());
        let err = http_client(&ProxySettings { mode: ProxyMode::Custom, url: "   ".into() }).unwrap_err();
        assert!(matches!(err, AppError::Provider { ref provider, retryable, .. } if provider == "proxy" && !retryable));
        assert!(http_client(&ProxySettings { mode: ProxyMode::Custom, url: "socks5://127.0.0.1:1080".into() }).is_ok());
        let (fatal, retry) = (provider_error("google", "bad"), retryable_provider_error("google", "later"));
        assert!(!fatal.is_retryable() && retry.is_retryable()); assert!(matches!(fatal, AppError::Provider { ref provider, ref message, .. } if provider == "google" && message == "bad")); assert!(unexpected_response("x", "detail").to_string().contains("响应格式不符合预期"));
        let cases = [(400, "provider", false), (401, "provider.auth", false), (403, "provider.auth", false), (429, "provider.rate_limited", true), (408, "provider.timeout", true), (500, "provider", true), (503, "provider", true)];
        for (code_num, code, retryable) in cases {
            let status = reqwest::StatusCode::from_u16(code_num).unwrap(); let err = http_status_error("p", status, "oops");
            assert_eq!(err.code(), code, "status={status}"); assert_eq!(is_retryable_translation_error(&err), retryable, "status={status}"); assert!(err.to_string().contains(&code_num.to_string()));
        }
        assert!(http_status_error("p", reqwest::StatusCode::BAD_GATEWAY, "<html>bad</html>").to_string().contains("HTML 错误页面")); assert!(http_status_error("p", reqwest::StatusCode::BAD_REQUEST, "  ").to_string().contains("未返回错误详情")); assert!(http_status_error("p", reqwest::StatusCode::TOO_MANY_REQUESTS, "x").to_string().contains("请求过于频繁"));
        for code in ["provider.rate_limited", "provider.timeout", "provider.network"] { assert!(is_retryable_translation_error(&coded_error(code, "later")), "code={code}"); }
        for code in ["provider.auth", "provider.quota", "model.missing"] { assert!(!is_retryable_translation_error(&coded_error(code, "fatal")), "code={code}"); }
    }
}
