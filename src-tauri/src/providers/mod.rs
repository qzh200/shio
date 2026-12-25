//! 翻译服务商抽象与工厂。

pub mod translate_deepl;
pub mod translate_google;
pub mod translate_libretranslate;
pub mod translate_llm;
pub mod translate_microsoft;

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;

use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{TranslationProviderKind, TranslationSettings};

use self::translate_deepl::DeepLTranslator;
use self::translate_google::GoogleTranslator;
use self::translate_libretranslate::LibreTranslateTranslator;
use self::translate_llm::LlmTranslator;
use self::translate_microsoft::MicrosoftTranslator;

#[derive(Clone, Debug)]
pub struct TranslateRequest {
    pub text: String,
    pub source: String,
    pub target: String,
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

pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .expect("http client")
}

pub fn build_translate_provider(
    cfg: &TranslationSettings,
    client: reqwest::Client,
) -> Arc<dyn TranslateProvider> {
    match cfg.provider {
        TranslationProviderKind::Google => Arc::new(GoogleTranslator::new(client)),
        TranslationProviderKind::DeepL => Arc::new(DeepLTranslator::new(
            client,
            cfg.deepl.api_key.clone(),
            cfg.deepl.pro,
        )),
        TranslationProviderKind::Microsoft => Arc::new(MicrosoftTranslator::new(
            client,
            cfg.microsoft.api_key.clone(),
            cfg.microsoft.region.clone(),
        )),
        TranslationProviderKind::Llm => Arc::new(LlmTranslator::new(
            client,
            cfg.llm.base_url.clone(),
            cfg.llm.api_key.clone(),
            cfg.llm.model.clone(),
        )),
        TranslationProviderKind::LibreTranslate => Arc::new(LibreTranslateTranslator::new(
            client,
            cfg.libretranslate.base_url.clone(),
            cfg.libretranslate.api_key.clone(),
        )),
    }
}

pub(crate) fn provider_error(provider: &str, status: reqwest::StatusCode, body: &str) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: format!(
            "HTTP {status}: {}",
            body.chars().take(200).collect::<String>()
        ),
    }
}

pub(crate) fn network_error(provider: &str, err: reqwest::Error) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: err.to_string(),
    }
}

pub(crate) fn parse_error(provider: &str, err: serde_json::Error) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: format!("响应解析失败：{err}"),
    }
}

pub(crate) fn unexpected_response(provider: &str, detail: &str) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: format!("响应格式不符合预期：{detail}"),
    }
}

/// 发送请求后校验状态码并解析 JSON 响应；非 2xx、网络错误、非法 JSON 均映射为 `AppError::Provider`。
pub(crate) async fn read_json_response(
    provider: &str,
    resp: reqwest::Response,
) -> AppResult<serde_json::Value> {
    let status = resp.status();
    let body = resp.text().await.map_err(|e| network_error(provider, e))?;
    if !status.is_success() {
        return Err(provider_error(provider, status, &body));
    }
    serde_json::from_str(&body).map_err(|e| parse_error(provider, e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::{TranslationProviderKind, TranslationSettings};

    #[test]
    fn factory_builds_provider_by_kind() {
        let client = http_client();
        for (kind, expected) in [
            (TranslationProviderKind::Google, "google"),
            (TranslationProviderKind::DeepL, "deepl"),
            (TranslationProviderKind::Microsoft, "microsoft"),
            (TranslationProviderKind::Llm, "llm"),
            (TranslationProviderKind::LibreTranslate, "libretranslate"),
        ] {
            let s = TranslationSettings {
                provider: kind,
                ..Default::default()
            };
            assert_eq!(
                build_translate_provider(&s, client.clone()).name(),
                expected
            );
        }
    }
}
