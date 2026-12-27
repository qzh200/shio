//! Azure Translator v3（`/translate?api-version=3.0`）。
use crate::domain::error::AppResult;
use crate::providers::{send_json, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
use serde_json::json;

const PROVIDER_NAME: &str = "azure";
const DEFAULT_ENDPOINT: &str = "https://api.cognitive.microsofttranslator.com";

/// 应用规范语言代码 → Azure Translator 语言代码。
pub fn azure_code(code: &str) -> &str {
    match code {
        "zh-CN" => "zh-Hans",
        "zh-TW" => "zh-Hant",
        other => other,
    }
}

#[derive(Clone)]
pub struct AzureTranslator {
    client: reqwest::Client,
    endpoint: String,
    api_key: String,
    region: String,
}

impl AzureTranslator {
    pub fn new(client: reqwest::Client, api_key: impl Into<String>, region: impl Into<String>) -> Self {
        Self::with_endpoint(client, DEFAULT_ENDPOINT, api_key, region)
    }

    pub fn with_endpoint(
        client: reqwest::Client,
        endpoint: impl Into<String>,
        api_key: impl Into<String>,
        region: impl Into<String>,
    ) -> Self {
        Self {
            client,
            endpoint: endpoint.into().trim_end_matches('/').to_string(),
            api_key: api_key.into(),
            region: region.into(),
        }
    }
}

#[async_trait]
impl TranslateProvider for AzureTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }

    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let mut query: Vec<(&str, &str)> = vec![("api-version", "3.0"), ("to", azure_code(&req.target))];
        if req.source != "auto" {
            query.push(("from", azure_code(&req.source)));
        }
        let mut builder = self
            .client
            .post(format!("{}/translate", self.endpoint))
            .query(&query)
            .header("Ocp-Apim-Subscription-Key", &self.api_key);
        if !self.region.trim().is_empty() {
            builder = builder.header("Ocp-Apim-Subscription-Region", self.region.trim());
        }
        let value = send_json(PROVIDER_NAME, builder.json(&json!([{ "Text": req.text }]))).await?;
        let first = value.get(0).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少翻译结果"))?;
        let text = first
            .pointer("/translations/0/text")
            .and_then(|t| t.as_str())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少译文 translations[0].text"))?;
        let detected_source = first.pointer("/detectedLanguage/language").and_then(|l| l.as_str()).map(str::to_string);
        Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::domain::settings::ProxySettings;
    use crate::providers::{http_client, TranslateRequest};
    use serde_json::json;
    use wiremock::matchers::{body_json, header, method, path, query_param, query_param_is_missing};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client() -> reqwest::Client {
        http_client(&ProxySettings::default()).unwrap()
    }

    fn req(source: &str) -> TranslateRequest {
        TranslateRequest { text: "hello world".into(), source: source.into(), target: "zh-CN".into(), context: Vec::new() }
    }

    #[test]
    fn azure_language_mapping() {
        assert_eq!(azure_code("zh-CN"), "zh-Hans");
        assert_eq!(azure_code("zh-TW"), "zh-Hant");
        assert_eq!(azure_code("en"), "en");
        assert_eq!(azure_code("ja"), "ja");
        assert_eq!(azure_code("auto"), "auto");
    }

    #[tokio::test]
    async fn azure_sends_key_region_and_parses_translation() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/translate"))
            .and(query_param("api-version", "3.0"))
            .and(query_param("to", "zh-Hans"))
            .and(query_param("from", "en"))
            .and(header("Ocp-Apim-Subscription-Key", "azure-key"))
            .and(header("Ocp-Apim-Subscription-Region", "eastasia"))
            .and(body_json(json!([{ "Text": "hello world" }])))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "detectedLanguage": { "language": "en", "score": 1.0 },
                "translations": [{ "text": "你好世界", "to": "zh-Hans" }]
            }])))
            .mount(&server)
            .await;
        let p = AzureTranslator::with_endpoint(client(), server.uri(), "azure-key", "eastasia");
        let out = p.translate(req("en")).await.unwrap();
        assert_eq!(out.text, "你好世界");
        assert_eq!(out.detected_source.as_deref(), Some("en"));
        assert_eq!(out.provider.as_deref(), Some("azure"));
        assert_eq!(p.name(), "azure");
    }

    #[tokio::test]
    async fn azure_omits_from_when_source_auto() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/translate"))
            .and(query_param("to", "zh-Hans"))
            .and(query_param_is_missing("from"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{ "translations": [{ "text": "你好" }] }])))
            .mount(&server)
            .await;
        let p = AzureTranslator::with_endpoint(client(), server.uri(), "key", "");
        let out = p.translate(req("auto")).await.unwrap();
        assert_eq!(out.text, "你好");
        let requests = server.received_requests().await.unwrap();
        assert!(!requests[0].headers.contains_key("ocp-apim-subscription-region"));
    }

    #[tokio::test]
    async fn azure_rejects_malformed_response() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{ "translations": [] }])))
            .mount(&server)
            .await;
        let p = AzureTranslator::with_endpoint(client(), server.uri(), "key", "eastasia");
        let err = p.translate(req("auto")).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "azure" && !retryable));
    }

    #[tokio::test]
    async fn azure_classifies_rate_limit_and_auth_errors() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(429).set_body_string("too many requests"))
            .mount(&server)
            .await;
        let p = AzureTranslator::with_endpoint(client(), server.uri(), "key", "eastasia");
        let err = p.translate(req("auto")).await.unwrap_err();
        assert_eq!(err.code(), "provider.rate_limited");

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(401).set_body_string("unauthorized"))
            .mount(&server)
            .await;
        let p = AzureTranslator::with_endpoint(client(), server.uri(), "bad", "eastasia");
        let err = p.translate(req("auto")).await.unwrap_err();
        assert_eq!(err.code(), "provider.auth");
    }
}
