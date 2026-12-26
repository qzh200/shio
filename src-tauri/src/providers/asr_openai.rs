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
