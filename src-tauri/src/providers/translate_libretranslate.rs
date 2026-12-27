//! LibreTranslate 翻译。
use crate::domain::error::AppResult;
use crate::domain::language::libretranslate_code;
use crate::providers::{send_json, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
use serde_json::json;
const PROVIDER_NAME: &str = "libretranslate";
#[derive(Clone)]
pub struct LibreTranslateTranslator { client: reqwest::Client, base_url: String, api_key: String }
impl LibreTranslateTranslator {
    pub fn new(client: reqwest::Client, base_url: impl Into<String>, api_key: impl Into<String>) -> Self {
        Self { client, base_url: base_url.into().trim_end_matches('/').to_string(), api_key: api_key.into() }
    }
}
#[async_trait]
impl TranslateProvider for LibreTranslateTranslator {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let mut body = json!({ "q": req.text, "source": libretranslate_code(&req.source), "target": libretranslate_code(&req.target), "format": "text" });
        if !self.api_key.is_empty() { body["api_key"] = json!(self.api_key); }
        let value = send_json(PROVIDER_NAME, self.client.post(format!("{}/translate", self.base_url)).json(&body)).await?;
        let text = value.get("translatedText").and_then(|t| t.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 translatedText"))?;
        let detected_source = value.pointer("/detectedLanguage/language").and_then(|l| l.as_str()).map(str::to_string);
        Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::providers::test_support::*;
    #[tokio::test]
    async fn libretranslate_posts_json_maps_errors_and_parses() {
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/translate")).and(body_json(json!({"q": "hello world", "source": "auto", "target": "zh", "format": "text"}))).respond_with(ResponseTemplate::new(200).set_body_json(json!({"translatedText": "你好世界", "detectedLanguage": {"language": "en"}}))).mount(&server).await;
        let out = LibreTranslateTranslator::new(client(), server.uri(), "").translate(hello_req()).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref()), ("你好世界", Some("en")));
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/translate")).and(body_json(json!({"q": "hello", "source": "en", "target": "ja", "format": "text", "api_key": "lt-key"}))).respond_with(ResponseTemplate::new(200).set_body_json(json!({"translatedText": "こんにちは"}))).mount(&server).await;
        let out = LibreTranslateTranslator::new(client(), server.uri(), "lt-key").translate(req("hello", "en", "ja")).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source), ("こんにちは", None));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(503).set_body_string("unavailable")).mount(&server).await;
        let err = LibreTranslateTranslator::new(client(), server.uri(), "").translate(req("hi", "auto", "zh-CN")).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, message, retryable } if provider == "libretranslate" && message.contains("503") && *retryable));
    }
}
