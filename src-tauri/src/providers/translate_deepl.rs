//! DeepL 翻译。
use crate::domain::error::AppResult;
use crate::domain::language::deepl_code;
use crate::providers::{provider_error, send_json, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
use serde_json::json;
const PROVIDER_NAME: &str = "deepl";
const DEFAULT_FREE_ENDPOINT: &str = "https://api-free.deepl.com";
const DEFAULT_PRO_ENDPOINT: &str = "https://api.deepl.com";
#[derive(Clone)]
pub struct DeepLTranslator {
    client: reqwest::Client,
    endpoint: String,
    api_key: String,
}
impl DeepLTranslator {
    pub fn new(client: reqwest::Client, api_key: impl Into<String>, pro: bool) -> Self {
        let endpoint = if pro { DEFAULT_PRO_ENDPOINT } else { DEFAULT_FREE_ENDPOINT };
        Self::with_endpoint(client, endpoint, api_key)
    }
    pub fn with_endpoint(client: reqwest::Client, endpoint: impl Into<String>, api_key: impl Into<String>) -> Self {
        Self { client, endpoint: endpoint.into().trim_end_matches('/').to_string(), api_key: api_key.into() }
    }
}
#[async_trait]
impl TranslateProvider for DeepLTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let target_lang = deepl_code(&req.target).ok_or_else(|| provider_error(PROVIDER_NAME, format!("DeepL 不支持目标语言：{}", req.target)))?;
        let mut body = json!({ "text": [req.text], "target_lang": target_lang });
        if req.source != "auto" {
            if let Some(source_lang) = deepl_code(&req.source) {
                body["source_lang"] = json!(source_lang);
            }
        }
        let builder = self.client.post(format!("{}/v2/translate", self.endpoint)).header(reqwest::header::AUTHORIZATION, format!("DeepL-Auth-Key {}", self.api_key)).json(&body);
        let value = send_json(PROVIDER_NAME, builder).await?;
        let first = value.pointer("/translations/0").ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 translations"))?;
        let text = first.get("text").and_then(|t| t.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少译文 text"))?;
        let detected_source = first.get("detected_source_language").and_then(|s| s.as_str()).map(str::to_string);
        Ok(TranslateOutput { text: text.to_string(), detected_source })
    }
}
