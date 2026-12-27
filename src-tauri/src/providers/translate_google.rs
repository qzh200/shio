//! Google 翻译（免费 `translate_a/single` 端点）。
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::google_code;
use crate::providers::{read_json_response, send_json, send_request, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
const PROVIDER_NAME: &str = "google";
const DEFAULT_BASE_URL: &str = "https://translate.googleapis.com";
const FALLBACK_BASE_URL: &str = "https://clients5.google.com";
#[derive(Clone)]
pub struct GoogleTranslator { client: reqwest::Client, base_url: String, fallback_base_url: Option<String> }
impl GoogleTranslator {
    pub fn new(client: reqwest::Client) -> Self { Self::with_endpoints(client, DEFAULT_BASE_URL, Some(FALLBACK_BASE_URL)) }
    #[cfg(test)]
    pub fn with_base_url(client: reqwest::Client, base_url: impl Into<String>) -> Self { Self::with_endpoints(client, base_url, None) }
    fn with_endpoints(client: reqwest::Client, base_url: impl Into<String>, fallback_base_url: Option<&str>) -> Self {
        Self { client, base_url: base_url.into().trim_end_matches('/').to_string(), fallback_base_url: fallback_base_url.map(|url| url.trim_end_matches('/').to_string()) }
    }
    async fn fetch_fallback(&self, base_url: &str, req: &TranslateRequest) -> AppResult<TranslateOutput> {
        let builder = self.client.get(format!("{base_url}/translate_a/t")).query(&[("client", "dict-chrome-ex"), ("sl", google_code(&req.source)), ("tl", google_code(&req.target)), ("q", req.text.as_str())]);
        parse_fallback_response(&send_json(PROVIDER_NAME, builder).await?)
    }
}
fn miss(detail: &str) -> AppError { unexpected_response(PROVIDER_NAME, detail) }
fn parse_single_response(value: &serde_json::Value) -> AppResult<TranslateOutput> {
    let segments = value.get(0).and_then(|s| s.as_array()).ok_or_else(|| miss("缺少翻译分段"))?;
    let mut text = String::new();
    for segment in segments { text.push_str(segment.get(0).and_then(|s| s.as_str()).ok_or_else(|| miss("分段缺少译文"))?); }
    Ok(TranslateOutput::new(text, value.get(2).and_then(|s| s.as_str()).map(str::to_string), PROVIDER_NAME))
}
fn parse_fallback_response(value: &serde_json::Value) -> AppResult<TranslateOutput> {
    let top = value.get(1).and_then(|s| s.as_str());
    let items = value.as_array().filter(|items| !items.is_empty() && items.iter().all(|i| i.is_string()));
    let (text, detected_source) = if let Some(items) = items {
        (items.iter().filter_map(|i| i.as_str()).collect::<String>(), top.map(str::to_string))
    } else if let Some(pair) = value.get(0).and_then(|first| first.as_array()) {
        let text = pair.first().and_then(|item| item.as_str()).ok_or_else(|| miss("分段缺少译文"))?;
        (text.to_string(), pair.get(1).and_then(|item| item.as_str()).map(str::to_string).or_else(|| top.map(str::to_string)))
    } else { return Err(miss("无法解析译文")); };
    if text.is_empty() { return Err(miss("译文为空")); }
    Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
}
#[async_trait]
impl TranslateProvider for GoogleTranslator {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let builder = self.client.get(format!("{}/translate_a/single", self.base_url)).query(&[
            ("client", "gtx"), ("sl", google_code(&req.source)), ("tl", google_code(&req.target)), ("dt", "t"), ("q", req.text.as_str()),
        ]);
        let resp = send_request(PROVIDER_NAME, builder).await?;
        if matches!(resp.status(), reqwest::StatusCode::TOO_MANY_REQUESTS | reqwest::StatusCode::FORBIDDEN) {
            if let Some(fallback) = &self.fallback_base_url { return self.fetch_fallback(fallback, &req).await; }
        }
        parse_single_response(&read_json_response(PROVIDER_NAME, resp).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::test_support::*;
    #[tokio::test]
    async fn google_parses_translates_maps_errors_and_falls_back() {
        let out = parse_single_response(&json!([[["你好", "hello", null, null, 10], ["世界", " world", null, null, 10]], null, "en"])).unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref()), ("你好世界", Some("en")));
        let no_detected = parse_single_response(&json!([[["你好"]]])).unwrap(); assert_eq!((no_detected.text.as_str(), no_detected.detected_source), ("你好", None));
        assert!(parse_single_response(&json!({})).is_err()); assert!(parse_single_response(&json!([null])).is_err()); assert!(parse_single_response(&json!([[["ok"]], null, "en", [["x"], [1]]])).is_ok()); assert!(parse_single_response(&json!([[[]], null, "en"])).is_err()); assert!(parse_single_response(&json!([[["ok"], [123]]])).is_err());
        let flat = parse_fallback_response(&json!([["你好世界", "en"]])).unwrap(); assert_eq!((flat.text.as_str(), flat.detected_source.as_deref()), ("你好世界", Some("en")));
        let list = parse_fallback_response(&json!(["你好", "世界"])).unwrap(); assert_eq!((list.text.as_str(), list.detected_source.as_deref()), ("你好世界", Some("世界")));
        let pair = parse_fallback_response(&json!([["你好", "en"], ["detected"]])).unwrap(); assert_eq!((pair.text.as_str(), pair.detected_source.as_deref()), ("你好", Some("en")));
        assert!(parse_fallback_response(&json!([[""]])).is_err()); assert!(parse_fallback_response(&json!({"unexpected": true})).is_err());
        let server = MockServer::start().await;
        Mock::given(method("GET")).and(path("/translate_a/single")).and(query_param("client", "gtx")).and(query_param("sl", "auto")).and(query_param("tl", "zh-CN")).and(query_param("q", "hello world")).respond_with(ResponseTemplate::new(200).set_body_json(json!([[["你好", "hello", null, null, 10], ["世界", " world", null, null, 10]], null, "en"]))).mount(&server).await;
        let out = GoogleTranslator::with_base_url(client(), server.uri()).translate(hello_req()).await.unwrap(); assert_eq!((out.text.as_str(), out.detected_source.as_deref()), ("你好世界", Some("en")));
        let server = MockServer::start().await; Mock::given(method("GET")).respond_with(ResponseTemplate::new(400).set_body_string("bad request")).mount(&server).await;
        let err = GoogleTranslator::with_base_url(client(), server.uri()).translate(hello_req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, message, retryable } if provider == "google" && message.contains("400") && !retryable));
        let (primary, fallback) = (MockServer::start().await, MockServer::start().await);
        Mock::given(method("GET")).and(path("/translate_a/single")).respond_with(ResponseTemplate::new(429).set_body_string("<html>Sorry...</html>")).mount(&primary).await;
        Mock::given(method("GET")).and(path("/translate_a/t")).and(query_param("client", "dict-chrome-ex")).and(query_param("sl", "auto")).and(query_param("tl", "zh-CN")).and(query_param("q", "hello world")).respond_with(ResponseTemplate::new(200).set_body_json(json!([["你好世界", "en"]]))).mount(&fallback).await;
        let fallback_uri = fallback.uri(); let out = GoogleTranslator::with_endpoints(client(), primary.uri(), Some(&fallback_uri)).translate(hello_req()).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref()), ("你好世界", Some("en")));
    }
}
