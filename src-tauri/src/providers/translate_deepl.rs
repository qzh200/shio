//! DeepL 翻译。

use async_trait::async_trait;
use serde_json::json;

use crate::domain::error::{AppError, AppResult};
use crate::domain::language::deepl_code;
use crate::providers::{
    network_error, read_json_response, unexpected_response, TranslateOutput, TranslateProvider,
    TranslateRequest,
};

const PROVIDER_NAME: &str = "deepl";
const DEFAULT_FREE_ENDPOINT: &str = "https://api-free.deepl.com";
const DEFAULT_PRO_ENDPOINT: &str = "https://api.deepl.com";

#[derive(Clone)]
pub struct DeepLTranslator {
    client: reqwest::Client,
    endpoint: String,
    api_key: String,
}

impl DeepLTranslator {
    pub fn new(client: reqwest::Client, api_key: impl Into<String>, pro: bool) -> Self {
        let endpoint = if pro {
            DEFAULT_PRO_ENDPOINT
        } else {
            DEFAULT_FREE_ENDPOINT
        };
        Self::with_endpoint(client, endpoint, api_key)
    }

    pub fn with_endpoint(
        client: reqwest::Client,
        endpoint: impl Into<String>,
        api_key: impl Into<String>,
    ) -> Self {
        Self {
            client,
            endpoint: endpoint.into().trim_end_matches('/').to_string(),
            api_key: api_key.into(),
        }
    }
}

#[async_trait]
impl TranslateProvider for DeepLTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }

    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let target_lang = deepl_code(&req.target).ok_or_else(|| AppError::Provider {
            provider: PROVIDER_NAME.into(),
            message: format!("DeepL 不支持目标语言：{}", req.target),
        })?;
        let mut body = serde_json::Map::new();
        body.insert("text".into(), json!([req.text]));
        body.insert("target_lang".into(), json!(target_lang));
        if req.source != "auto" {
            if let Some(source_lang) = deepl_code(&req.source) {
                body.insert("source_lang".into(), json!(source_lang));
            }
        }

        let url = format!("{}/v2/translate", self.endpoint);
        let resp = self
            .client
            .post(&url)
            .header(
                reqwest::header::AUTHORIZATION,
                format!("DeepL-Auth-Key {}", self.api_key),
            )
            .json(&body)
            .send()
            .await
            .map_err(|e| network_error(PROVIDER_NAME, e))?;
        let value = read_json_response(PROVIDER_NAME, resp).await?;

        let first = value
            .get("translations")
            .and_then(|t| t.get(0))
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 translations"))?;
        let text = first
            .get("text")
            .and_then(|t| t.as_str())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少译文 text"))?;
        let detected_source = first
            .get("detected_source_language")
            .and_then(|s| s.as_str())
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
    use wiremock::matchers::{body_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn deepl_sends_auth_and_maps_language_codes() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v2/translate"))
            .and(header("Authorization", "DeepL-Auth-Key key:fx"))
            .and(body_json(json!({
                "text": ["hello world"],
                "target_lang": "ZH-HANS"
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "translations": [
                    {"detected_source_language": "EN", "text": "你好世界"}
                ]
            })))
            .mount(&server)
            .await;
        let p =
            DeepLTranslator::with_endpoint(http_client(), format!("{}/", server.uri()), "key:fx");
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
        assert_eq!(out.detected_source.as_deref(), Some("EN"));
    }

    #[tokio::test]
    async fn deepl_sends_source_lang_when_not_auto() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v2/translate"))
            .and(body_json(json!({
                "text": ["hello"],
                "source_lang": "EN",
                "target_lang": "ZH-HANS"
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "translations": [{"text": "你好"}]
            })))
            .mount(&server)
            .await;
        let p = DeepLTranslator::with_endpoint(http_client(), server.uri(), "key");
        let out = p
            .translate(TranslateRequest {
                text: "hello".into(),
                source: "en".into(),
                target: "zh-CN".into(),
                context: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(out.text, "你好");
        assert_eq!(out.detected_source, None);
    }

    #[tokio::test]
    async fn deepl_maps_http_error_to_provider_error() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(403).set_body_string("forbidden"))
            .mount(&server)
            .await;
        let p = DeepLTranslator::with_endpoint(http_client(), server.uri(), "bad-key");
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
            matches!(&err, AppError::Provider { provider, message } if provider == "deepl" && message.contains("403"))
        );
    }
}
