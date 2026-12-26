//! LibreTranslate 翻译。
use crate::domain::error::AppResult;
use crate::domain::language::libretranslate_code;
use crate::providers::{send_json, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
use serde_json::json;
const PROVIDER_NAME: &str = "libretranslate";
#[derive(Clone)]
pub struct LibreTranslateTranslator {
    client: reqwest::Client,
    base_url: String,
    api_key: String,
}
impl LibreTranslateTranslator {
    pub fn new(client: reqwest::Client, base_url: impl Into<String>, api_key: impl Into<String>) -> Self {
        Self { client, base_url: base_url.into().trim_end_matches('/').to_string(), api_key: api_key.into() }
    }
}
#[async_trait]
impl TranslateProvider for LibreTranslateTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let mut body = json!({
            "q": req.text,
            "source": libretranslate_code(&req.source),
            "target": libretranslate_code(&req.target),
            "format": "text",
        });
        if !self.api_key.is_empty() {
            body["api_key"] = json!(self.api_key);
        }
        let builder = self.client.post(format!("{}/translate", self.base_url)).json(&body);
        let value = send_json(PROVIDER_NAME, builder).await?;
        let text = value.get("translatedText").and_then(|t| t.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 translatedText"))?;
        let detected_source = value.pointer("/detectedLanguage/language").and_then(|l| l.as_str()).map(str::to_string);
        Ok(TranslateOutput { text: text.to_string(), detected_source })
    }
}
