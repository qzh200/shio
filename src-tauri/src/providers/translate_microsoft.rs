//! Microsoft Translator。

use async_trait::async_trait;
use serde_json::json;

use crate::domain::error::AppResult;
use crate::domain::language::microsoft_code;
use crate::providers::{
    network_error, read_json_response, unexpected_response, TranslateOutput, TranslateProvider,
    TranslateRequest,
};

const PROVIDER_NAME: &str = "microsoft";
const DEFAULT_ENDPOINT: &str = "https://api.cognitive.microsofttranslator.com";

#[derive(Clone)]
pub struct MicrosoftTranslator {
    client: reqwest::Client,
    endpoint: String,
    api_key: String,
    region: String,
}

impl MicrosoftTranslator {
    pub fn new(
        client: reqwest::Client,
        api_key: impl Into<String>,
        region: impl Into<String>,
    ) -> Self {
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
impl TranslateProvider for MicrosoftTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }

    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let url = format!("{}/translate", self.endpoint);
        let mut query: Vec<(&str, &str)> =
            vec![("api-version", "3.0"), ("to", microsoft_code(&req.target))];
        if req.source != "auto" {
            query.push(("from", microsoft_code(&req.source)));
        }

        let mut builder = self
            .client
            .post(&url)
            .query(&query)
            .header("Ocp-Apim-Subscription-Key", &self.api_key);
        if !self.region.is_empty() {
            builder = builder.header("Ocp-Apim-Subscription-Region", &self.region);
        }
        let resp = builder
            .json(&json!([{ "Text": req.text }]))
            .send()
            .await
            .map_err(|e| network_error(PROVIDER_NAME, e))?;
        let value = read_json_response(PROVIDER_NAME, resp).await?;

        let first = value
            .get(0)
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少翻译结果"))?;
        let text = first
            .get("translations")
            .and_then(|t| t.get(0))
            .and_then(|t| t.get("text"))
            .and_then(|t| t.as_str())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少译文 text"))?;
        let detected_source = first
            .get("detectedLanguage")
            .and_then(|d| d.get("language"))
            .and_then(|l| l.as_str())
            .map(|s| s.to_string());

        Ok(TranslateOutput {
            text: text.to_string(),
            detected_source,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::providers::{http_client, TranslateRequest};
    use serde_json::json;
    use wiremock::matchers::{
        body_json, header, method, path, query_param, query_param_is_missing,
    };
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn microsoft_sends_key_region_and_parses_translation() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/translate"))
            .and(query_param("api-version", "3.0"))
            .and(query_param("to", "zh-Hans"))
            .and(query_param("from", "en"))
            .and(header("Ocp-Apim-Subscription-Key", "ms-key"))
            .and(header("Ocp-Apim-Subscription-Region", "eastasia"))
            .and(body_json(json!([{"Text": "hello world"}])))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "detectedLanguage": {"language": "en", "score": 1.0},
                "translations": [{"text": "你好世界", "to": "zh-Hans"}]
            }])))
            .mount(&server)
            .await;
        let p =
            MicrosoftTranslator::with_endpoint(http_client(), server.uri(), "ms-key", "eastasia");
        let out = p
            .translate(TranslateRequest {
                text: "hello world".into(),
                source: "en".into(),
                target: "zh-CN".into(),
                context: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(out.text, "你好世界");
        assert_eq!(out.detected_source.as_deref(), Some("en"));
    }

    #[tokio::test]
    async fn microsoft_omits_from_when_source_auto() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/translate"))
            .and(query_param("api-version", "3.0"))
            .and(query_param("to", "zh-Hans"))
            .and(query_param_is_missing("from"))
            .and(header("Ocp-Apim-Subscription-Key", "ms-key"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([{
                "detectedLanguage": {"language": "en", "score": 1.0},
                "translations": [{"text": "你好世界", "to": "zh-Hans"}]
            }])))
            .mount(&server)
            .await;
        let p = MicrosoftTranslator::with_endpoint(http_client(), server.uri(), "ms-key", "");
        let out = p
            .translate(TranslateRequest {
                text: "hello world".into(),
                source: "auto".into(),
                target: "zh-CN".into(),
                context: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(out.text, "你好世界");
        let requests = server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 1);
        assert!(!requests[0]
            .headers
            .contains_key("ocp-apim-subscription-region"));
    }

    #[tokio::test]
    async fn microsoft_maps_http_error_to_provider_error() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(401).set_body_string("unauthorized"))
            .mount(&server)
            .await;
        let p = MicrosoftTranslator::with_endpoint(http_client(), server.uri(), "bad", "");
        let err = p
            .translate(TranslateRequest {
                text: "hi".into(),
                source: "auto".into(),
                target: "zh-CN".into(),
                context: Vec::new(),
            })
            .await
            .unwrap_err();
        assert!(
            matches!(&err, AppError::Provider { provider, message } if provider == "microsoft" && message.contains("401"))
        );
    }
}
