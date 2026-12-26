//! 翻译与语音识别服务商抽象与工厂。
pub mod asr_openai;
pub mod asr_whisper;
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
            Ok(Arc::new(WhisperLocalAsr::new(expand_tilde(&cfg.local.model_path))))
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
pub fn build_translate_provider(
    cfg: &TranslationSettings,
    proxy: &ProxySettings,
) -> AppResult<Arc<dyn TranslateProvider>> {
    let client = http_client(proxy)?;
    Ok(match cfg.provider {
        TranslationProviderKind::Google => Arc::new(GoogleTranslator::new(client)),
        TranslationProviderKind::DeepL => {
            let p = DeepLTranslator::new(client, cfg.deepl.api_key.clone(), cfg.deepl.pro);
            Arc::new(p)
        }
        TranslationProviderKind::Microsoft => {
            let m = &cfg.microsoft;
            let p = MicrosoftTranslator::new(client, m.api_key.clone(), m.region.clone());
            Arc::new(p)
        }
        TranslationProviderKind::Llm => {
            let l = &cfg.llm;
            let p = LlmTranslator::new(
                client,
                l.base_url.clone(),
                l.api_key.clone(),
                l.model.clone(),
                cfg.glossary.clone(),
            );
            Arc::new(p)
        }
        TranslationProviderKind::LibreTranslate => {
            let l = &cfg.libretranslate;
            let p = LibreTranslateTranslator::new(client, l.base_url.clone(), l.api_key.clone());
            Arc::new(p)
        }
    })
}
pub(crate) fn provider_error(provider: &str, message: impl Into<String>) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: message.into(),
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
    provider_error(provider, network_error_message(&err))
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
    provider_error(provider, format!("HTTP {status}: {detail}"))
}
pub(crate) async fn send_json(
    provider: &str,
    builder: reqwest::RequestBuilder,
) -> AppResult<serde_json::Value> {
    read_json_response(provider, send_request(provider, builder).await?).await
}
