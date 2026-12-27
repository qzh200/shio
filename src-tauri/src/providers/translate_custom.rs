//! 自定义 HTTP 翻译服务协议：JSON 请求体含 `text/source/target/context/glossary`，响应取 `text`、`translation` 或 `translated`。
use crate::domain::error::AppResult;
use crate::domain::settings::CustomHeader;
use crate::providers::{provider_error, send_json, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde_json::json;
const PROVIDER_NAME: &str = "custom";
const RESPONSE_TEXT_KEYS: [&str; 3] = ["text", "translation", "translated"];
#[derive(Clone)]
pub struct CustomTranslator { client: reqwest::Client, url: String, api_key: String, headers: Vec<CustomHeader>, glossary: String }
impl CustomTranslator {
    pub fn new(client: reqwest::Client, url: impl Into<String>, api_key: impl Into<String>, headers: Vec<CustomHeader>, glossary: impl Into<String>) -> Self {
        Self { client, url: url.into().trim().to_string(), api_key: api_key.into(), headers, glossary: glossary.into() }
    }
    fn build_headers(&self) -> AppResult<HeaderMap> {
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        for header in &self.headers {
            let name = header.name.trim();
            if name.is_empty() { continue; }
            let header_name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| provider_error(PROVIDER_NAME, format!("自定义请求头名称无效：{name}")))?;
            let header_value = HeaderValue::from_str(&header.value).map_err(|_| provider_error(PROVIDER_NAME, format!("自定义请求头 {name} 的值无效")))?;
            headers.insert(header_name, header_value);
        }
        if !self.api_key.trim().is_empty() {
            let value = HeaderValue::from_str(&format!("Bearer {}", self.api_key.trim())).map_err(|_| provider_error(PROVIDER_NAME, "自定义翻译 API Key 含有无效字符"))?;
            headers.insert(AUTHORIZATION, value);
        }
        Ok(headers)
    }
}
#[async_trait]
impl TranslateProvider for CustomTranslator {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        if self.url.is_empty() { return Err(provider_error(PROVIDER_NAME, "自定义翻译服务地址为空，请在设置中填写")); }
        let headers = self.build_headers()?;
        let body = json!({ "text": req.text, "source": req.source, "target": req.target, "context": req.context, "glossary": self.glossary });
        let value = send_json(PROVIDER_NAME, self.client.post(&self.url).headers(headers).json(&body)).await?;
        let text = RESPONSE_TEXT_KEYS.iter().find_map(|key| value.get(*key).and_then(|v| v.as_str())).ok_or_else(|| unexpected_response(PROVIDER_NAME, "响应需包含 text、translation 或 translated 字段"))?;
        let detected_source = value.get("detectedSource").and_then(|v| v.as_str()).map(str::to_string);
        Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::providers::test_support::*;
    fn context_req() -> TranslateRequest { TranslateRequest { text: "hello world".into(), source: "auto".into(), target: "zh-CN".into(), context: vec!["previous line".into()] } }
    fn headers() -> Vec<CustomHeader> { vec![CustomHeader { name: "X-Api-Token".into(), value: "token-1".into() }, CustomHeader { name: "  ".into(), value: "ignored".into() }] }
    #[tokio::test]
    async fn custom_posts_payload_and_maps_response_and_status_errors() {
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/translate")).and(header("Authorization", "Bearer custom-key")).and(header("X-Api-Token", "token-1")).and(body_json(json!({"text": "hello world", "source": "auto", "target": "zh-CN", "context": ["previous line"], "glossary": "Shio = 汐"}))).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "text": "你好世界", "detectedSource": "en" }))).mount(&server).await;
        let out = CustomTranslator::new(client(), format!("{}/translate", server.uri()), "custom-key", headers(), "Shio = 汐").translate(context_req()).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref(), out.provider.as_deref()), ("你好世界", Some("en"), Some("custom")));
        for key in ["translation", "translated"] {
            let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ key: "你好" }))).mount(&server).await;
            let out = CustomTranslator::new(client(), server.uri(), "", Vec::new(), "").translate(context_req()).await.unwrap();
            assert_eq!(out.text, "你好"); assert!(!server.received_requests().await.unwrap()[0].headers.contains_key("authorization"));
        }
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "result": "你好" }))).mount(&server).await;
        let err = CustomTranslator::new(client(), server.uri(), "", Vec::new(), "").translate(context_req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "custom" && !retryable));
        let err = CustomTranslator::new(client(), server.uri(), "", vec![CustomHeader { name: "bad header".into(), value: "x".into() }], "").translate(context_req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, message, .. } if provider == "custom" && message.contains("自定义请求头")));
        assert!(CustomTranslator::new(client(), "  ", "", Vec::new(), "").translate(context_req()).await.is_err());
        for (status, expected) in [(401, "provider.auth"), (403, "provider.auth"), (429, "provider.rate_limited"), (408, "provider.timeout"), (500, "provider")] {
            let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(status).set_body_string("failed")).mount(&server).await;
            let err = CustomTranslator::new(client(), server.uri(), "", Vec::new(), "").translate(context_req()).await.unwrap_err();
            assert_eq!(err.code(), expected, "status={status}");
        }
    }
}
