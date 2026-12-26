//! LibreTranslate 翻译。

use async_trait::async_trait;
use serde_json::json;

use crate::domain::error::AppResult;
use crate::domain::language::libretranslate_code;
use crate::providers::{
    network_error, read_json_response, unexpected_response, TranslateOutput, TranslateProvider,
    TranslateRequest,
};

const PROVIDER_NAME: &str = "libretranslate";

#[derive(Clone)]
pub struct LibreTranslateTranslator {
    client: reqwest::Client,
    base_url: String,
    api_key: String,
}

impl LibreTranslateTranslator {
    pub fn new(
        client: reqwest::Client,
        base_url: impl Into<String>,
        api_key: impl Into<String>,
    ) -> Self {
        Self {
            client,
            base_url: base_url.into().trim_end_matches('/').to_string(),
            api_key: api_key.into(),
        }
    }
}

#[async_trait]
impl TranslateProvider for LibreTranslateTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }

    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let url = format!("{}/translate", self.base_url);
        let mut body = serde_json::Map::new();
        body.insert("q".into(), json!(req.text));
        body.insert("source".into(), json!(libretranslate_code(&req.source)));
        body.insert("target".into(), json!(libretranslate_code(&req.target)));
        body.insert("format".into(), json!("text"));
        if !self.api_key.is_empty() {
            body.insert("api_key".into(), json!(self.api_key));
        }

        let resp = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| network_error(PROVIDER_NAME, e))?;
        let value = read_json_response(PROVIDER_NAME, resp).await?;

        let text = value
            .get("translatedText")
            .and_then(|t| t.as_str())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 translatedText"))?;
        let detected_source = value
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
    use wiremock::matchers::{body_json, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn libretranslate_posts_json_and_parses() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/translate"))
            .and(body_json(json!({
                "q": "hello world",
                "source": "auto",
                "target": "zh",
                "format": "text"
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "translatedText": "你好世界",
                "detectedLanguage": {"language": "en"}
            })))
            .mount(&server)
            .await;
        let p = LibreTranslateTranslator::new(http_client(), server.uri(), "");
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
        assert_eq!(out.detected_source.as_deref(), Some("en"));
    }

    #[tokio::test]
    async fn libretranslate_includes_api_key_when_set() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/translate"))
            .and(body_json(json!({
                "q": "hello",
                "source": "en",
                "target": "ja",
                "format": "text",
                "api_key": "lt-key"
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "translatedText": "こんにちは"
            })))
            .mount(&server)
            .await;
        let p = LibreTranslateTranslator::new(http_client(), server.uri(), "lt-key");
        let out = p
            .translate(TranslateRequest {
                text: "hello".into(),
                source: "en".into(),
                target: "ja".into(),
                context: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(out.text, "こんにちは");
        assert_eq!(out.detected_source, None);
    }

    #[tokio::test]
    async fn libretranslate_maps_http_error_to_provider_error() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(503).set_body_string("unavailable"))
            .mount(&server)
            .await;
        let p = LibreTranslateTranslator::new(http_client(), server.uri(), "");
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
            matches!(&err, AppError::Provider { provider, message } if provider == "libretranslate" && message.contains("503"))
        );
    }
}
