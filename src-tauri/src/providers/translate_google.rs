//! Google 翻译（免费 `translate_a/single` 端点）。
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::google_code;
use crate::providers::{read_json_response, send_json, send_request, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
const PROVIDER_NAME: &str = "google";
const DEFAULT_BASE_URL: &str = "https://translate.googleapis.com";
const FALLBACK_BASE_URL: &str = "https://clients5.google.com";
#[derive(Clone)]
pub struct GoogleTranslator {
    client: reqwest::Client,
    base_url: String,
    fallback_base_url: Option<String>,
}
impl GoogleTranslator {
    pub fn new(client: reqwest::Client) -> Self {
        Self::with_endpoints(client, DEFAULT_BASE_URL, Some(FALLBACK_BASE_URL))
    }
    pub fn with_base_url(client: reqwest::Client, base_url: impl Into<String>) -> Self {
        Self::with_endpoints(client, base_url, None)
    }
    fn with_endpoints(client: reqwest::Client, base_url: impl Into<String>, fallback_base_url: Option<&str>) -> Self {
        Self { client, base_url: base_url.into().trim_end_matches('/').to_string(), fallback_base_url: fallback_base_url.map(|url| url.trim_end_matches('/').to_string()) }
    }
    async fn fetch_fallback(&self, base_url: &str, req: &TranslateRequest) -> AppResult<TranslateOutput> {
        let builder =
            self.client.get(format!("{base_url}/translate_a/t")).query(&[("client", "dict-chrome-ex"), ("sl", google_code(&req.source)), ("tl", google_code(&req.target)), ("q", req.text.as_str())]);
        parse_fallback_response(&send_json(PROVIDER_NAME, builder).await?)
    }
}
fn miss(detail: &str) -> AppError {
    unexpected_response(PROVIDER_NAME, detail)
}
fn parse_single_response(value: &serde_json::Value) -> AppResult<TranslateOutput> {
    let segments = value.get(0).and_then(|s| s.as_array());
    let segments = segments.ok_or_else(|| miss("缺少翻译分段"))?;
    let mut text = String::new();
    for segment in segments {
        let piece = segment.get(0).and_then(|s| s.as_str());
        text.push_str(piece.ok_or_else(|| miss("分段缺少译文"))?);
    }
    let detected_source = value.get(2).and_then(|s| s.as_str()).map(str::to_string);
    Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
}
fn parse_fallback_response(value: &serde_json::Value) -> AppResult<TranslateOutput> {
    let top = value.get(1).and_then(|s| s.as_str());
    let items = value.as_array().filter(|items| !items.is_empty() && items.iter().all(|i| i.is_string()));
    let (text, detected_source) = if let Some(items) = items {
        let text = items.iter().filter_map(|i| i.as_str()).collect::<String>();
        let detected = top.map(str::to_string);
        (text, detected)
    } else if let Some(pair) = value.get(0).and_then(|first| first.as_array()) {
        let text = pair.first().and_then(|item| item.as_str());
        let text = text.ok_or_else(|| miss("分段缺少译文"))?;
        let detected = pair.get(1).and_then(|item| item.as_str()).map(str::to_string);
        (text.to_string(), detected.or_else(|| top.map(str::to_string)))
    } else {
        return Err(miss("无法解析译文"));
    };
    if text.is_empty() {
        return Err(miss("译文为空"));
    }
    Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
}
#[async_trait]
impl TranslateProvider for GoogleTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let builder = self.client.get(format!("{}/translate_a/single", self.base_url)).query(&[
            ("client", "gtx"),
            ("sl", google_code(&req.source)),
            ("tl", google_code(&req.target)),
            ("dt", "t"),
            ("q", req.text.as_str()),
        ]);
        let resp = send_request(PROVIDER_NAME, builder).await?;
        if matches!(resp.status(), reqwest::StatusCode::TOO_MANY_REQUESTS | reqwest::StatusCode::FORBIDDEN) {
            if let Some(fallback) = &self.fallback_base_url {
                return self.fetch_fallback(fallback, &req).await;
            }
        }
        parse_single_response(&read_json_response(PROVIDER_NAME, resp).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_single_endpoint_segments_and_detected_language() {
        let value = json!([[["你好", "hello", null, null, 10], ["世界", " world", null, null, 10]], null, "en"]);
        let out = parse_single_response(&value).unwrap();
        assert_eq!(out.text, "你好世界");
        assert_eq!(out.detected_source.as_deref(), Some("en"));
        let no_detected = parse_single_response(&json!([[["你好"]]])).unwrap();
        assert_eq!((no_detected.text.as_str(), no_detected.detected_source), ("你好", None));
    }

    #[test]
    fn rejects_malformed_single_responses() {
        assert!(parse_single_response(&json!({})).is_err());
        assert!(parse_single_response(&json!([null])).is_err());
        assert!(parse_single_response(&json!([[["ok"]], null, "en", [["x"], [1]]])).is_ok());
        assert!(parse_single_response(&json!([[[]], null, "en"])).is_err());
        assert!(parse_single_response(&json!([[["ok"], [123]]])).is_err());
    }

    #[test]
    fn parses_both_fallback_endpoint_shapes() {
        let flat = parse_fallback_response(&json!([["你好世界", "en"]])).unwrap();
        assert_eq!(flat.text, "你好世界");
        assert_eq!(flat.detected_source.as_deref(), Some("en"));
        let list = parse_fallback_response(&json!(["你好", "世界"])).unwrap();
        assert_eq!(list.text, "你好世界");
        assert_eq!(list.detected_source.as_deref(), Some("世界"));
        let pair = parse_fallback_response(&json!([["你好", "en"], ["detected"]])).unwrap();
        assert_eq!(pair.text, "你好");
        assert_eq!(pair.detected_source.as_deref(), Some("en"));
        assert!(parse_fallback_response(&json!([[""]])).is_err());
        assert!(parse_fallback_response(&json!({"unexpected": true})).is_err());
    }
}

#[cfg(test)]
mod wiremock_tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::domain::settings::ProxySettings;
    use crate::providers::{http_client, TranslateRequest};
    use serde_json::json;
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client() -> reqwest::Client {
        http_client(&ProxySettings::default()).unwrap()
    }

    fn req() -> TranslateRequest {
        TranslateRequest { text: "hello world".into(), source: "auto".into(), target: "zh-CN".into(), context: Vec::new() }
    }

    #[tokio::test]
    async fn google_parses_segments_and_detected_language() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/translate_a/single"))
            .and(query_param("client", "gtx"))
            .and(query_param("sl", "auto"))
            .and(query_param("tl", "zh-CN"))
            .and(query_param("q", "hello world"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([[["你好", "hello", null, null, 10], ["世界", " world", null, null, 10]], null, "en"])))
            .mount(&server)
            .await;
        let p = GoogleTranslator::with_base_url(client(), server.uri());
        let out = p.translate(req()).await.unwrap();
        assert_eq!(out.text, "你好世界");
        assert_eq!(out.detected_source.as_deref(), Some("en"));
    }

    #[tokio::test]
    async fn google_maps_http_error_to_provider_error() {
        let server = MockServer::start().await;
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(400).set_body_string("bad request")).mount(&server).await;
        let p = GoogleTranslator::with_base_url(client(), server.uri());
        let err = p.translate(req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, message, retryable } if provider == "google" && message.contains("400") && !retryable));
    }

    #[tokio::test]
    async fn google_falls_back_to_clients5_when_primary_rate_limited() {
        let primary = MockServer::start().await;
        let fallback = MockServer::start().await;
        Mock::given(method("GET")).and(path("/translate_a/single")).respond_with(ResponseTemplate::new(429).set_body_string("<html>Sorry...</html>")).mount(&primary).await;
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
        let p = GoogleTranslator::with_endpoints(client(), primary.uri(), Some(&fallback_uri));
        let out = p.translate(req()).await.unwrap();
        assert_eq!(out.text, "你好世界");
        assert_eq!(out.detected_source.as_deref(), Some("en"));
    }
}
