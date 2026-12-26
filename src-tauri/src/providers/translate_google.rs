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
    Ok(TranslateOutput { text, detected_source })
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
    Ok(TranslateOutput { text, detected_source })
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
