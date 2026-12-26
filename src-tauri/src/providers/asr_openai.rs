//! OpenAI 兼容云端语音识别（`/audio/transcriptions`）。
use crate::domain::error::AppResult;
use crate::providers::{network_error, send_json, unexpected_response, AsrInput, AsrOutput, AsrProvider};
use async_trait::async_trait;
use reqwest::multipart::{Form, Part};
const PROVIDER_NAME: &str = "openai";
#[derive(Clone)]
pub struct OpenAiAsr {
    client: reqwest::Client,
    base_url: String,
    api_key: String,
    model: String,
}
impl OpenAiAsr {
    pub fn new(client: reqwest::Client, base_url: impl Into<String>, api_key: String, model: String) -> Self {
        Self { client, base_url: base_url.into().trim_end_matches('/').to_string(), api_key, model }
    }
}
#[async_trait]
impl AsrProvider for OpenAiAsr {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
        let AsrInput { wav, language, prompt } = input;
        let file = Part::bytes(wav).file_name("audio.wav").mime_str("audio/wav").map_err(|e| network_error(PROVIDER_NAME, e))?;
        let mut form = Form::new().part("file", file).text("model", self.model.clone()).text("response_format", "json");
        if let Some(lang) = language.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
            form = form.text("language", lang.to_string());
        }
        if let Some(prompt) = prompt.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            form = form.text("prompt", prompt.to_string());
        }
        let mut req = self.client.post(format!("{}/audio/transcriptions", self.base_url)).multipart(form);
        let api_key = self.api_key.trim();
        if !api_key.is_empty() {
            req = req.bearer_auth(api_key);
        }
        let value = send_json(PROVIDER_NAME, req).await?;
        let text = value.get("text").and_then(|v| v.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 text 字段"))?.trim().to_string();
        Ok(AsrOutput { text, detected_language: language })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::domain::settings::ProxySettings;
    use crate::providers::http_client;
    use serde_json::json;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client() -> reqwest::Client {
        http_client(&ProxySettings::default()).unwrap()
    }

    #[tokio::test]
    async fn openai_asr_posts_multipart_and_returns_trimmed_text() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/audio/transcriptions"))
            .and(header("authorization", "Bearer sk-test"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"text": " hello world "})))
            .mount(&server)
            .await;
        let p = OpenAiAsr::new(client(), server.uri(), "sk-test".into(), "whisper-1".into());
        let out = p.transcribe(AsrInput { wav: b"RIFF....".to_vec(), language: Some("en".into()), prompt: None }).await.unwrap();
        assert_eq!(out.text, "hello world");
        assert_eq!(out.detected_language.as_deref(), Some("en"));
        let reqs = server.received_requests().await.unwrap();
        let body = String::from_utf8_lossy(&reqs[0].body);
        assert!(reqs[0].headers.get("content-type").unwrap().to_str().unwrap().starts_with("multipart/form-data"));
        assert!(body.contains("name=\"model\"") && body.contains("whisper-1"));
        assert!(body.contains("name=\"file\"") && body.contains("filename=\"audio.wav\""));
        assert!(body.contains("name=\"language\"") && body.contains("en"));
        assert!(!body.contains("name=\"prompt\""));
    }

    #[tokio::test]
    async fn openai_asr_sends_prompt_and_omits_language_for_auto() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/audio/transcriptions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"text": "hello"})))
            .mount(&server)
            .await;
        let p = OpenAiAsr::new(client(), server.uri(), "sk-test".into(), "whisper-1".into());
        let out = p
            .transcribe(AsrInput { wav: b"RIFF....".to_vec(), language: None, prompt: Some("Shio = 汐\nLLM = 大语言模型".into()) })
            .await
            .unwrap();
        assert_eq!(out.text, "hello");
        assert_eq!(out.detected_language, None);
        let reqs = server.received_requests().await.unwrap();
        let body = String::from_utf8_lossy(&reqs[0].body);
        assert!(body.contains("name=\"prompt\"") && body.contains("Shio = 汐"));
        assert!(!body.contains("name=\"language\""));
    }

    #[tokio::test]
    async fn openai_asr_maps_http_and_format_errors() {
        let server = MockServer::start().await;
        Mock::given(method("POST")).respond_with(ResponseTemplate::new(401).set_body_string("bad key")).mount(&server).await;
        let p = OpenAiAsr::new(client(), server.uri(), "bad".into(), "whisper-1".into());
        let err = p.transcribe(AsrInput { wav: b"RIFF....".to_vec(), language: None, prompt: None }).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, message, .. } if provider == "openai" && message.contains("401")));
        let missing = MockServer::start().await;
        Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({"nope": true}))).mount(&missing).await;
        let p = OpenAiAsr::new(client(), missing.uri(), String::new(), "whisper-1".into());
        let err = p.transcribe(AsrInput { wav: b"RIFF....".to_vec(), language: None, prompt: None }).await.unwrap_err();
        assert!(err.to_string().contains("缺少 text"));
    }
}
