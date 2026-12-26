//! Microsoft Translator。
use crate::domain::error::AppResult;
use crate::domain::language::microsoft_code;
use crate::providers::{send_json, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
use serde_json::json;
const PROVIDER_NAME: &str = "microsoft";
const DEFAULT_ENDPOINT: &str = "https://api.cognitive.microsofttranslator.com";
#[derive(Clone)]
pub struct MicrosoftTranslator {
    client: reqwest::Client,
    endpoint: String,
    api_key: String,
    region: String,
}
impl MicrosoftTranslator {
    pub fn new(client: reqwest::Client, api_key: impl Into<String>, region: impl Into<String>) -> Self {
        Self::with_endpoint(client, DEFAULT_ENDPOINT, api_key, region)
    }
    pub fn with_endpoint(client: reqwest::Client, endpoint: impl Into<String>, api_key: impl Into<String>, region: impl Into<String>) -> Self {
        Self { client, endpoint: endpoint.into().trim_end_matches('/').to_string(), api_key: api_key.into(), region: region.into() }
    }
}
#[async_trait]
impl TranslateProvider for MicrosoftTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let mut query: Vec<(&str, &str)> = vec![("api-version", "3.0"), ("to", microsoft_code(&req.target))];
        if req.source != "auto" {
            query.push(("from", microsoft_code(&req.source)));
        }
        let mut builder = self.client.post(format!("{}/translate", self.endpoint)).query(&query).header("Ocp-Apim-Subscription-Key", &self.api_key);
        if !self.region.is_empty() {
            builder = builder.header("Ocp-Apim-Subscription-Region", &self.region);
        }
        let value = send_json(PROVIDER_NAME, builder.json(&json!([{ "Text": req.text }]))).await?;
        let first = value.pointer("/0").ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少翻译结果"))?;
        let text = first.pointer("/translations/0/text").and_then(|t| t.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少译文 text"))?;
        let detected_source = first.pointer("/detectedLanguage/language").and_then(|l| l.as_str()).map(str::to_string);
        Ok(TranslateOutput { text: text.to_string(), detected_source })
    }
}
