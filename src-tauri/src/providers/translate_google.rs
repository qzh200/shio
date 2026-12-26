//! Google 翻译（免费 `translate_a/single` 端点）。

use async_trait::async_trait;

use crate::domain::error::AppResult;
use crate::domain::language::google_code;
use crate::providers::{
    network_error, read_json_response, unexpected_response, TranslateOutput, TranslateProvider,
    TranslateRequest,
};

const PROVIDER_NAME: &str = "google";
const DEFAULT_BASE_URL: &str = "https://translate.googleapis.com";

#[derive(Clone)]
pub struct GoogleTranslator {
    client: reqwest::Client,
    base_url: String,
}

impl GoogleTranslator {
    pub fn new(client: reqwest::Client) -> Self {
        Self::with_base_url(client, DEFAULT_BASE_URL)
    }

    pub fn with_base_url(client: reqwest::Client, base_url: impl Into<String>) -> Self {
        Self {
            client,
            base_url: base_url.into().trim_end_matches('/').to_string(),
        }
    }
}

#[async_trait]
impl TranslateProvider for GoogleTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }

    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let url = format!("{}/translate_a/single", self.base_url);
        let resp = self
            .client
            .get(&url)
            .query(&[
                ("client", "gtx"),
                ("sl", google_code(&req.source)),
                ("tl", google_code(&req.target)),
                ("dt", "t"),
                ("q", req.text.as_str()),
            ])
            .send()
            .await
            .map_err(|e| network_error(PROVIDER_NAME, e))?;
        let value = read_json_response(PROVIDER_NAME, resp).await?;

        let segments = value
            .get(0)
            .and_then(|s| s.as_array())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少翻译分段"))?;
        let mut text = String::new();
        for segment in segments {
            let piece = segment
                .get(0)
                .and_then(|s| s.as_str())
                .ok_or_else(|| unexpected_response(PROVIDER_NAME, "分段缺少译文"))?;
            text.push_str(piece);
        }
        let detected_source = value.get(2).and_then(|s| s.as_str()).map(|s| s.to_string());

        Ok(TranslateOutput {
            text,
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
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn google_parses_segments_and_detected_language() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/translate_a/single"))
            .and(query_param("client", "gtx"))
            .and(query_param("sl", "auto"))
            .and(query_param("tl", "zh-CN"))
            .and(query_param("q", "hello world"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([
                [
                    ["你好", "hello", null, null, 10],
                    ["世界", " world", null, null, 10]
                ],
                null,
                "en"
            ])))
            .mount(&server)
            .await;
        let p = GoogleTranslator::with_base_url(http_client(), server.uri());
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
    async fn google_maps_http_error_to_provider_error() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(429).set_body_string("rate limited"))
            .mount(&server)
            .await;
        let p = GoogleTranslator::with_base_url(http_client(), server.uri());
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
            matches!(&err, AppError::Provider { provider, message } if provider == "google" && message.contains("429"))
        );
    }

    #[tokio::test]
    async fn google_maps_unexpected_json_to_provider_error() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"unexpected": true})))
            .mount(&server)
            .await;
        let p = GoogleTranslator::with_base_url(http_client(), server.uri());
        let err = p
            .translate(TranslateRequest {
                text: "hi".into(),
                source: "auto".into(),
                target: "zh-CN".into(),
                context: Vec::new(),
            })
            .await
            .unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, .. } if provider == "google"));
    }
}
