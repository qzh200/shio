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
/// Google 免费端点被限流/阻断时的备用免费端点（`dict-chrome-ex`）。
const FALLBACK_BASE_URL: &str = "https://clients5.google.com";

#[derive(Clone)]
pub struct GoogleTranslator {
    client: reqwest::Client,
    base_url: String,
    /// 主端点返回 429/403 时尝试的备用端点；自定义 base_url（测试或代理）时不回退。
    fallback_base_url: Option<String>,
}

impl GoogleTranslator {
    pub fn new(client: reqwest::Client) -> Self {
        Self::with_endpoints(client, DEFAULT_BASE_URL, Some(FALLBACK_BASE_URL))
    }

    pub fn with_base_url(client: reqwest::Client, base_url: impl Into<String>) -> Self {
        Self::with_endpoints(client, base_url, None)
    }

    fn with_endpoints(
        client: reqwest::Client,
        base_url: impl Into<String>,
        fallback_base_url: Option<&str>,
    ) -> Self {
        Self {
            client,
            base_url: base_url.into().trim_end_matches('/').to_string(),
            fallback_base_url: fallback_base_url.map(|url| url.trim_end_matches('/').to_string()),
        }
    }

    /// 备用端点：`/translate_a/t?client=dict-chrome-ex`，返回格式随 `sl` 不同：
    /// `sl=auto` 为 `[[译文, "en"]]`；显式源语言为 `["译文"]`。
    async fn fetch_fallback(
        &self,
        base_url: &str,
        req: &TranslateRequest,
    ) -> AppResult<TranslateOutput> {
        let url = format!("{base_url}/translate_a/t");
        let resp = self
            .client
            .get(&url)
            .query(&[
                ("client", "dict-chrome-ex"),
                ("sl", google_code(&req.source)),
                ("tl", google_code(&req.target)),
                ("q", req.text.as_str()),
            ])
            .send()
            .await
            .map_err(|e| network_error(PROVIDER_NAME, e))?;
        let value = read_json_response(PROVIDER_NAME, resp).await?;
        parse_fallback_response(&value)
    }
}

fn parse_single_response(value: &serde_json::Value) -> AppResult<TranslateOutput> {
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

fn parse_fallback_response(value: &serde_json::Value) -> AppResult<TranslateOutput> {
    let detected_top = value.get(1).and_then(|s| s.as_str()).map(str::to_string);
    if let Some(items) = value.as_array() {
        if !items.is_empty() && items.iter().all(|item| item.is_string()) {
            let text: String = items
                .iter()
                .filter_map(|item| item.as_str())
                .collect::<String>();
            if text.is_empty() {
                return Err(unexpected_response(PROVIDER_NAME, "译文为空"));
            }
            return Ok(TranslateOutput {
                text,
                detected_source: detected_top,
            });
        }
    }
    if let Some(pair) = value.get(0).and_then(|first| first.as_array()) {
        let text = pair
            .first()
            .and_then(|item| item.as_str())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "分段缺少译文"))?;
        if text.is_empty() {
            return Err(unexpected_response(PROVIDER_NAME, "译文为空"));
        }
        let detected_source = pair
            .get(1)
            .and_then(|item| item.as_str())
            .map(str::to_string)
            .or(detected_top);
        return Ok(TranslateOutput {
            text: text.to_string(),
            detected_source,
        });
    }
    Err(unexpected_response(PROVIDER_NAME, "无法解析译文"))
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
        let status = resp.status();
        // 免费接口在部分网络会被限流（429）或阻断（403），尝试备用免费端点。
        if matches!(
            status,
            reqwest::StatusCode::TOO_MANY_REQUESTS | reqwest::StatusCode::FORBIDDEN
        ) {
            if let Some(fallback) = &self.fallback_base_url {
                return self.fetch_fallback(fallback, &req).await;
            }
        }
        let value = read_json_response(PROVIDER_NAME, resp).await?;
        parse_single_response(&value)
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
    async fn google_falls_back_to_clients5_when_primary_rate_limited() {
        let primary = MockServer::start().await;
        let fallback = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/translate_a/single"))
            .respond_with(ResponseTemplate::new(429).set_body_string("<html>Sorry...</html>"))
            .mount(&primary)
            .await;
        Mock::given(method("GET"))
            .and(path("/translate_a/t"))
            .and(query_param("client", "dict-chrome-ex"))
            .and(query_param("sl", "auto"))
            .and(query_param("tl", "zh-CN"))
            .and(query_param("q", "hello world"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([["你好世界", "en"]])))
            .mount(&fallback)
            .await;
        let fallback_uri = fallback.uri();
        let p = GoogleTranslator::with_endpoints(http_client(), primary.uri(), Some(&fallback_uri));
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
    async fn google_fallback_parses_explicit_source_and_auto_detected() {
        let explicit = parse_fallback_response(&json!(["おはよう"])).unwrap();
        assert_eq!(explicit.text, "おはよう");
        assert_eq!(explicit.detected_source, None);

        let detected = parse_fallback_response(&json!([["你好", "zh-CN"]])).unwrap();
        assert_eq!(detected.text, "你好");
        assert_eq!(detected.detected_source.as_deref(), Some("zh-CN"));

        let joined = parse_fallback_response(&json!(["a", "b"])).unwrap();
        assert_eq!(joined.text, "ab");

        let err = parse_fallback_response(&json!({"unexpected": true})).unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, .. } if provider == "google"));
    }

    #[tokio::test]
    async fn google_rate_limit_reports_clean_error_when_fallback_also_limited() {
        let primary = MockServer::start().await;
        let fallback = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(
                ResponseTemplate::new(429)
                    .set_body_string("<html><head><title>Sorry...</title></head></html>"),
            )
            .mount(&primary)
            .await;
        Mock::given(method("GET"))
            .and(path("/translate_a/t"))
            .respond_with(
                ResponseTemplate::new(429)
                    .set_body_string("<html><head><title>Sorry...</title></head></html>"),
            )
            .mount(&fallback)
            .await;
        let fallback_uri = fallback.uri();
        let p = GoogleTranslator::with_endpoints(http_client(), primary.uri(), Some(&fallback_uri));
        let err = p
            .translate(TranslateRequest {
                text: "hello".into(),
                source: "auto".into(),
                target: "zh-CN".into(),
                context: Vec::new(),
            })
            .await
            .unwrap_err();
        match &err {
            AppError::Provider { provider, message } => {
                assert_eq!(provider, "google");
                assert!(message.contains("429"));
                assert!(message.contains("限流"));
                assert!(!message.contains("<html"));
                assert!(!message.contains("Sorry"));
            }
            other => panic!("unexpected error: {other:?}"),
        }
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
