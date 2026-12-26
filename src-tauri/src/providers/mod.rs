//! 翻译与语音识别服务商抽象与工厂。
pub mod asr_openai;
pub mod asr_sherpa;
pub mod asr_whisper;
pub mod cache;
pub mod glossary;
pub mod model_catalog;
pub mod resilience;
pub mod speaker;
pub mod translate_deepl;
pub mod translate_google;
pub mod translate_libretranslate;
pub mod translate_llm;
pub mod translate_microsoft;
pub mod whisper_models;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use async_trait::async_trait;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{
    AsrProviderKind, AsrSettings, ProxyMode, ProxySettings, TranslationProviderKind, TranslationSettings,
};
use self::asr_openai::OpenAiAsr;
use self::asr_whisper::WhisperLocalAsr;
use self::glossary::GlossaryPair;
use self::resilience::{CachingTranslator, FallbackTranslator, GlossaryTranslator, RetryingTranslator};
use self::translate_deepl::DeepLTranslator;
use self::translate_google::GoogleTranslator;
use self::translate_libretranslate::LibreTranslateTranslator;
use self::translate_llm::LlmTranslator;
use self::translate_microsoft::MicrosoftTranslator;
#[derive(Clone, Debug, Default)]
pub struct TranslateRequest {
    pub text: String,
    pub source: String,
    pub target: String,
    pub context: Vec<String>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct TranslateOutput {
    pub text: String,
    pub detected_source: Option<String>,
}
#[async_trait]
pub trait TranslateProvider: Send + Sync {
    fn name(&self) -> &'static str;
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput>;
}
#[derive(Clone, Debug)]
pub struct AsrInput {
    pub wav: Vec<u8>,
    pub language: Option<String>,
    pub prompt: Option<String>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct AsrOutput {
    pub text: String,
    pub detected_language: Option<String>,
}
#[async_trait]
pub trait AsrProvider: Send + Sync {
    fn name(&self) -> &'static str;
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput>;
    /// 流式识别能力：返回 `Some` 时管线走增量解码路径（partial 字幕 + 端点切分）。
    fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> {
        None
    }
}
/// 流式识别器工厂：每次会话创建一个识别流。
pub trait StreamingRecognizer: Send + Sync {
    fn create_stream(&self) -> AppResult<Box<dyn StreamingStream + Send>>;
}
/// 增量识别流：接收 16k 单声道采样，输出 partial 文本与端点判定。
pub trait StreamingStream: Send {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()>;
    /// 解码当前可用帧并返回当前 partial 文本（可能为空）。
    fn partial(&mut self) -> AppResult<String>;
    fn is_endpoint(&self) -> bool;
    /// 结束当前语音段并重置内部状态，返回最终文本。
    fn finish_segment(&mut self) -> AppResult<String>;
    /// 丢弃当前段的未完成文本与状态。
    fn reset(&mut self) -> AppResult<()>;
}
pub const TEST_SPEECH_WAV: &[u8] = include_bytes!("../../assets/test_speech.wav");
pub fn glossary_lines(glossary: &str) -> Vec<&str> {
    let lines = glossary.lines();
    lines.map(str::trim).filter(|l| !l.is_empty()).collect()
}
pub fn asr_glossary_prompt(glossary: &str) -> Option<String> {
    let lines = glossary_lines(glossary);
    (!lines.is_empty()).then(|| lines.join("\n").chars().take(800).collect())
}
pub fn expand_tilde(path: &str) -> PathBuf {
    let rest = match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        Some(rest) => rest,
        None if path == "~" => "",
        None => return PathBuf::from(path),
    };
    match dirs::home_dir() {
        Some(home) if rest.is_empty() => home,
        Some(home) => home.join(rest),
        None => PathBuf::from(path),
    }
}
pub fn apply_proxy(builder: reqwest::ClientBuilder, proxy: &ProxySettings) -> AppResult<reqwest::ClientBuilder> {
    match proxy.mode {
        ProxyMode::Auto => Ok(builder),
        ProxyMode::Off => Ok(builder.no_proxy()),
        ProxyMode::Custom => {
            let raw = proxy.url.trim();
            if raw.is_empty() {
                return Err(provider_error("proxy", "自定义代理地址为空，请在设置中填写代理地址"));
            }
            let configured = reqwest::Proxy::all(raw).map_err(|err| provider_error("proxy", format!("代理地址无效：{err}")))?;
            Ok(builder.proxy(configured))
        }
    }
}
pub fn build_asr_provider(cfg: &AsrSettings, proxy: &ProxySettings) -> AppResult<Arc<dyn AsrProvider>> {
    match cfg.provider {
        AsrProviderKind::WhisperLocal => {
            Ok(Arc::new(WhisperLocalAsr::new(expand_tilde(&cfg.local.model_path), cfg.local.use_gpu)))
        }
        AsrProviderKind::OpenAi => {
            let c = &cfg.openai;
            let p = OpenAiAsr::new(
                http_client(proxy)?,
                c.base_url.clone(),
                c.api_key.clone(),
                c.model.clone(),
            );
            Ok(Arc::new(p))
        }
        AsrProviderKind::Sherpa => Ok(Arc::new(asr_sherpa::SherpaProvider::load(&cfg.sherpa)?)),
    }
}
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
pub fn http_client(proxy: &ProxySettings) -> AppResult<reqwest::Client> {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::ACCEPT_LANGUAGE,
        reqwest::header::HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
    );
    let builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(USER_AGENT)
        .default_headers(headers);
    apply_proxy(builder, proxy)?
        .build()
        .map_err(|err| provider_error("proxy", format!("初始化网络客户端失败：{err}")))
}
fn build_translation_kind(kind: TranslationProviderKind, cfg: &TranslationSettings, client: &reqwest::Client) -> Arc<dyn TranslateProvider> {
    match kind {
        TranslationProviderKind::Google => Arc::new(GoogleTranslator::new(client.clone())),
        TranslationProviderKind::DeepL => Arc::new(DeepLTranslator::new(client.clone(), cfg.deepl.api_key.clone(), cfg.deepl.pro)),
        TranslationProviderKind::Microsoft => Arc::new(MicrosoftTranslator::new(client.clone(), cfg.microsoft.api_key.clone(), cfg.microsoft.region.clone())),
        TranslationProviderKind::Llm => Arc::new(LlmTranslator::new(
            client.clone(),
            cfg.llm.base_url.clone(),
            cfg.llm.api_key.clone(),
            cfg.llm.model.clone(),
            cfg.glossary.clone(),
        )),
        TranslationProviderKind::LibreTranslate => Arc::new(LibreTranslateTranslator::new(client.clone(), cfg.libretranslate.base_url.clone(), cfg.libretranslate.api_key.clone())),
    }
}
pub fn build_translate_provider(
    cfg: &TranslationSettings,
    proxy: &ProxySettings,
    cache: &Arc<cache::TranslationCache>,
    runtime: &Arc<crate::runtime_stats::RuntimeStats>,
) -> AppResult<Arc<dyn TranslateProvider>> {
    let client = http_client(proxy)?;
    let mut kinds = vec![cfg.provider];
    for kind in &cfg.fallback_providers {
        if !kinds.contains(kind) {
            kinds.push(*kind);
        }
    }
    let mut chain: Vec<Arc<dyn TranslateProvider>> = Vec::with_capacity(kinds.len());
    for kind in kinds {
        let base = build_translation_kind(kind, cfg, &client);
        chain.push(Arc::new(RetryingTranslator::new(base, cfg.retry_max_attempts, cfg.retry_base_delay_ms, runtime.clone())));
    }
    let primary_name = chain.first().map(|p| p.name()).unwrap_or("translate");
    let mut provider: Arc<dyn TranslateProvider> = Arc::new(FallbackTranslator::new(chain));
    if cfg.cache_enabled {
        provider = Arc::new(CachingTranslator::new(provider, cache.clone(), primary_name));
    }
    if cfg.glossary_check {
        let pairs: Vec<GlossaryPair> = glossary::parse_pairs(&cfg.glossary);
        provider = Arc::new(GlossaryTranslator::new(provider, pairs));
    }
    Ok(provider)
}
pub(crate) fn provider_error(provider: &str, message: impl Into<String>) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: message.into(),
        retryable: false,
    }
}
pub(crate) fn retryable_provider_error(provider: &str, message: impl Into<String>) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: message.into(),
        retryable: true,
    }
}
pub(crate) fn network_error_message(err: &reqwest::Error) -> &'static str {
    if err.is_timeout() {
        "请求超时，请检查网络或代理设置"
    } else if err.is_connect() {
        "无法连接到服务，请检查网络或代理设置"
    } else if err.is_body() || err.is_decode() {
        "读取响应失败"
    } else {
        "网络请求失败，请检查网络或代理设置"
    }
}
pub(crate) fn network_error(provider: &str, err: reqwest::Error) -> AppError {
    retryable_provider_error(provider, network_error_message(&err))
}
pub(crate) fn unexpected_response(provider: &str, detail: &str) -> AppError {
    provider_error(provider, format!("响应格式不符合预期：{detail}"))
}
pub(crate) async fn send_request(
    provider: &str,
    builder: reqwest::RequestBuilder,
) -> AppResult<reqwest::Response> {
    builder.send().await.map_err(|e| network_error(provider, e))
}
pub(crate) async fn read_json_response(
    provider: &str,
    resp: reqwest::Response,
) -> AppResult<serde_json::Value> {
    let status = resp.status();
    let body = resp.text().await.map_err(|e| network_error(provider, e))?;
    if !status.is_success() {
        return Err(http_status_error(provider, status, &body));
    }
    serde_json::from_str(&body).map_err(|e| provider_error(provider, format!("响应解析失败：{e}")))
}
fn http_status_error(provider: &str, status: reqwest::StatusCode, body: &str) -> AppError {
    let trimmed = body.trim();
    let detail = if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        "请求过于频繁（已触发服务商限流），请稍后重试或切换其他服务".to_string()
    } else if trimmed.is_empty() {
        "服务商未返回错误详情".to_string()
    } else if trimmed.starts_with('<') {
        "服务商返回了 HTML 错误页面".to_string()
    } else {
        trimmed.chars().take(200).collect()
    };
    let retryable = status.as_u16() == 408 || status.as_u16() == 429 || status.is_server_error();
    let message = format!("HTTP {status}: {detail}");
    if retryable { retryable_provider_error(provider, message) } else { provider_error(provider, message) }
}
pub(crate) async fn send_json(
    provider: &str,
    builder: reqwest::RequestBuilder,
) -> AppResult<serde_json::Value> {
    read_json_response(provider, send_request(provider, builder).await?).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::{AsrProviderKind, AsrSettings, TranslationProviderKind, TranslationSettings};

    #[test]
    fn asr_factory_builds_by_kind() {
        let proxy = ProxySettings::default();
        for (kind, expected) in [(AsrProviderKind::WhisperLocal, "whisper_local"), (AsrProviderKind::OpenAi, "openai")] {
            let s = AsrSettings { provider: kind, ..Default::default() };
            assert_eq!(build_asr_provider(&s, &proxy).unwrap().name(), expected);
        }
    }

    #[test]
    fn translate_factory_wraps_every_kind_in_fallback_chain() {
        let proxy = ProxySettings::default();
        let cache = Arc::new(cache::TranslationCache::new(8));
        let runtime = Arc::new(crate::runtime_stats::RuntimeStats::default());
        for kind in [
            TranslationProviderKind::Google,
            TranslationProviderKind::DeepL,
            TranslationProviderKind::Microsoft,
            TranslationProviderKind::Llm,
            TranslationProviderKind::LibreTranslate,
        ] {
            let s = TranslationSettings { provider: kind, ..Default::default() };
            let provider = build_translate_provider(&s, &proxy, &cache, &runtime).unwrap();
            assert_eq!(provider.name(), "fallback");
        }
    }

    #[test]
    fn expand_tilde_resolves_home_and_keeps_absolute_paths() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(expand_tilde("~/.shio/models/ggml-base.bin"), home.join(".shio/models/ggml-base.bin"));
        assert_eq!(expand_tilde("~"), home);
        assert_eq!(expand_tilde("Z:/models/ggml-base.bin"), PathBuf::from("Z:/models/ggml-base.bin"));
        assert_eq!(expand_tilde("relative/path"), PathBuf::from("relative/path"));
    }

    #[test]
    fn glossary_prompt_keeps_non_empty_lines_and_caps_length() {
        assert_eq!(asr_glossary_prompt("  \n \n"), None);
        assert_eq!(asr_glossary_prompt("  Shio = 汐 \n\n OpenAI = OpenAI \n"), Some("Shio = 汐\nOpenAI = OpenAI".into()));
        assert_eq!(glossary_lines(" a = b \n\n c = d "), vec!["a = b", "c = d"]);
        let prompt = asr_glossary_prompt(&"术".repeat(1200)).unwrap();
        assert_eq!(prompt.chars().count(), 800);
    }

    #[test]
    fn proxy_validation_and_client_creation() {
        assert!(http_client(&ProxySettings::default()).is_ok());
        assert!(http_client(&ProxySettings { mode: ProxyMode::Off, url: String::new() }).is_ok());
        let err = http_client(&ProxySettings { mode: ProxyMode::Custom, url: "   ".into() }).unwrap_err();
        assert!(matches!(err, AppError::Provider { ref provider, retryable, .. } if provider == "proxy" && !retryable));
        assert!(http_client(&ProxySettings { mode: ProxyMode::Custom, url: "socks5://127.0.0.1:1080".into() }).is_ok());
    }

    #[test]
    fn provider_errors_carry_retryable_flag() {
        let fatal = provider_error("google", "bad");
        let retry = retryable_provider_error("google", "later");
        assert!(!fatal.is_retryable());
        assert!(retry.is_retryable());
        assert!(matches!(fatal, AppError::Provider { ref provider, ref message, .. } if provider == "google" && message == "bad"));
        assert!(unexpected_response("x", "detail").to_string().contains("响应格式不符合预期"));
    }

    #[test]
    fn http_status_error_marks_rate_limits_and_server_errors_retryable() {
        let cases = [
            (reqwest::StatusCode::BAD_REQUEST, false),
            (reqwest::StatusCode::UNAUTHORIZED, false),
            (reqwest::StatusCode::TOO_MANY_REQUESTS, true),
            (reqwest::StatusCode::REQUEST_TIMEOUT, true),
            (reqwest::StatusCode::INTERNAL_SERVER_ERROR, true),
            (reqwest::StatusCode::SERVICE_UNAVAILABLE, true),
        ];
        for (status, retryable) in cases {
            let err = http_status_error("p", status, "oops");
            assert_eq!(err.is_retryable(), retryable, "status={status}");
            assert!(err.to_string().contains(&status.as_u16().to_string()));
        }
        let html = http_status_error("p", reqwest::StatusCode::BAD_GATEWAY, "<html>bad</html>");
        assert!(html.to_string().contains("HTML 错误页面"));
        let empty = http_status_error("p", reqwest::StatusCode::BAD_REQUEST, "  ");
        assert!(empty.to_string().contains("未返回错误详情"));
        let limited = http_status_error("p", reqwest::StatusCode::TOO_MANY_REQUESTS, "x");
        assert!(limited.to_string().contains("请求过于频繁"));
    }
}
