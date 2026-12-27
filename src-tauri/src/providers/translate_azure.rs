//! Azure Translator v3（`/translate?api-version=3.0`）。
use crate::domain::error::AppResult;
use crate::providers::{microsoft_v3_translate, TranslateOutput, TranslateProvider, TranslateRequest, MicrosoftV3Spec};
use async_trait::async_trait;
const PROVIDER_NAME: &str = "azure";
const DEFAULT_ENDPOINT: &str = "https://api.cognitive.microsofttranslator.com";
/// 应用规范语言代码 → Azure Translator 语言代码。
pub fn azure_code(code: &str) -> &str { match code { "zh-CN" => "zh-Hans", "zh-TW" => "zh-Hant", other => other } }
const V3: MicrosoftV3Spec = MicrosoftV3Spec { provider: PROVIDER_NAME, missing_text: "缺少译文 translations[0].text", code: azure_code };
#[derive(Clone)]
pub struct AzureTranslator { client: reqwest::Client, endpoint: String, api_key: String, region: String }
impl AzureTranslator {
    pub fn new(client: reqwest::Client, api_key: impl Into<String>, region: impl Into<String>) -> Self { Self::with_endpoint(client, DEFAULT_ENDPOINT, api_key, region) }
    pub fn with_endpoint(client: reqwest::Client, endpoint: impl Into<String>, api_key: impl Into<String>, region: impl Into<String>) -> Self {
        Self { client, endpoint: endpoint.into().trim_end_matches('/').to_string(), api_key: api_key.into(), region: region.into().trim().to_string() }
    }
}
#[async_trait]
impl TranslateProvider for AzureTranslator {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        microsoft_v3_translate(&self.client, &self.endpoint, &self.api_key, &self.region, &req, &V3).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::providers::test_support::*;
    #[tokio::test]
    async fn azure_mapping_requests_and_errors() {
        assert_eq!((azure_code("zh-CN"), azure_code("zh-TW"), azure_code("en"), azure_code("ja"), azure_code("auto")), ("zh-Hans", "zh-Hant", "en", "ja", "auto"));
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/translate")).and(query_param("api-version", "3.0")).and(query_param("to", "zh-Hans")).and(query_param("from", "en")).and(header("Ocp-Apim-Subscription-Key", "azure-key")).and(header("Ocp-Apim-Subscription-Region", "eastasia")).and(body_json(json!([{ "Text": "hello world" }]))).respond_with(ResponseTemplate::new(200).set_body_json(json!([{ "detectedLanguage": { "language": "en", "score": 1.0 }, "translations": [{ "text": "你好世界", "to": "zh-Hans" }] }]))).mount(&server).await;
        let p = AzureTranslator::with_endpoint(client(), server.uri(), "azure-key", " eastasia ");
        let out = p.translate(req("hello world", "en", "zh-CN")).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref(), out.provider.as_deref(), p.name()), ("你好世界", Some("en"), Some("azure"), "azure"));
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/translate")).and(query_param("to", "zh-Hans")).and(query_param_is_missing("from")).respond_with(ResponseTemplate::new(200).set_body_json(json!([{ "translations": [{ "text": "你好" }] }]))).mount(&server).await;
        let out = AzureTranslator::with_endpoint(client(), server.uri(), "key", "").translate(hello_req()).await.unwrap();
        assert_eq!((out.text.as_str(), server.received_requests().await.unwrap()[0].headers.contains_key("ocp-apim-subscription-region")), ("你好", false));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!([{ "translations": [] }]))).mount(&server).await;
        let err = AzureTranslator::with_endpoint(client(), server.uri(), "key", "eastasia").translate(hello_req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "azure" && !retryable));
        for (status, expected) in [(429, "provider.rate_limited"), (401, "provider.auth")] {
            let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(status).set_body_string("failed")).mount(&server).await;
            let err = AzureTranslator::with_endpoint(client(), server.uri(), "key", "eastasia").translate(hello_req()).await.unwrap_err();
            assert_eq!(err.code(), expected, "status={status}");
        }
    }
}
