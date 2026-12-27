//! Microsoft Translator。
use crate::domain::error::AppResult;
use crate::domain::language::microsoft_code;
use crate::providers::{microsoft_v3_translate, TranslateOutput, TranslateProvider, TranslateRequest, MicrosoftV3Spec};
use async_trait::async_trait;
const PROVIDER_NAME: &str = "microsoft";
const DEFAULT_ENDPOINT: &str = "https://api.cognitive.microsofttranslator.com";
const V3: MicrosoftV3Spec = MicrosoftV3Spec { provider: PROVIDER_NAME, missing_text: "缺少译文 text", code: microsoft_code };
#[derive(Clone)]
pub struct MicrosoftTranslator { client: reqwest::Client, endpoint: String, api_key: String, region: String }
impl MicrosoftTranslator {
    pub fn new(client: reqwest::Client, api_key: impl Into<String>, region: impl Into<String>) -> Self { Self::with_endpoint(client, DEFAULT_ENDPOINT, api_key, region) }
    pub fn with_endpoint(client: reqwest::Client, endpoint: impl Into<String>, api_key: impl Into<String>, region: impl Into<String>) -> Self {
        Self { client, endpoint: endpoint.into().trim_end_matches('/').to_string(), api_key: api_key.into(), region: region.into() }
    }
}
#[async_trait]
impl TranslateProvider for MicrosoftTranslator {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        microsoft_v3_translate(&self.client, &self.endpoint, &self.api_key, &self.region, &req, &V3).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::test_support::*;
    #[tokio::test]
    async fn microsoft_v3_requests_and_errors() {
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/translate")).and(query_param("api-version", "3.0")).and(query_param("to", "zh-Hans")).and(query_param("from", "en")).and(header("Ocp-Apim-Subscription-Key", "ms-key")).and(header("Ocp-Apim-Subscription-Region", "eastasia")).and(body_json(json!([{"Text": "hello world"}]))).respond_with(ResponseTemplate::new(200).set_body_json(json!([{"detectedLanguage": {"language": "en", "score": 1.0}, "translations": [{"text": "你好世界", "to": "zh-Hans"}]}]))).mount(&server).await;
        let out = MicrosoftTranslator::with_endpoint(client(), server.uri(), "ms-key", "eastasia").translate(req("hello world", "en", "zh-CN")).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref()), ("你好世界", Some("en")));
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/translate")).and(query_param("to", "zh-Hans")).and(query_param_is_missing("from")).and(header("Ocp-Apim-Subscription-Key", "ms-key")).respond_with(ResponseTemplate::new(200).set_body_json(json!([{"translations": [{"text": "你好世界", "to": "zh-Hans"}]}]))).mount(&server).await;
        let out = MicrosoftTranslator::with_endpoint(client(), server.uri(), "ms-key", "").translate(hello_req()).await.unwrap();
        let requests = server.received_requests().await.unwrap();
        assert_eq!((out.text.as_str(), requests.len(), requests[0].headers.contains_key("ocp-apim-subscription-region")), ("你好世界", 1, false));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(401).set_body_string("unauthorized")).mount(&server).await;
        let err = MicrosoftTranslator::with_endpoint(client(), server.uri(), "bad", "").translate(hello_req()).await.unwrap_err();
        assert_eq!(err.code(), "provider.auth"); assert!(err.to_string().contains("401"));
    }
}
