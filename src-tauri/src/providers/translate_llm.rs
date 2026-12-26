//! OpenAI 兼容的 LLM 翻译（chat/completions）。
use crate::domain::error::AppResult;
use crate::domain::language::llm_language_name;
use crate::providers::{glossary_lines, send_json, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
use serde_json::json;
const PROVIDER_NAME: &str = "llm";
#[derive(Clone)]
pub struct LlmTranslator {
    client: reqwest::Client,
    base_url: String,
    api_key: String,
    model: String,
    glossary: String,
}
impl LlmTranslator {
    pub fn new(client: reqwest::Client, base_url: impl Into<String>, api_key: impl Into<String>, model: impl Into<String>, glossary: impl Into<String>) -> Self {
        Self { client, base_url: base_url.into().trim_end_matches('/').to_string(), api_key: api_key.into(), model: model.into(), glossary: glossary.into() }
    }
}
fn build_system_prompt(target: &str, glossary: &str, context: &[String]) -> String {
    let mut prompt = format!("你是翻译引擎。把用户输入翻译为{}。只输出译文，不要解释、不要引号。", llm_language_name(target));
    let terms = glossary_lines(glossary);
    if !terms.is_empty() {
        prompt.push_str("\n\n术语表（原文 = 译文，翻译时必须遵守）：\n");
        prompt.push_str(&terms.join("\n"));
    }
    let recent: Vec<&str> = context.iter().map(String::as_str).map(str::trim).filter(|l| !l.is_empty()).collect();
    if !recent.is_empty() {
        prompt.push_str("\n\n最近上下文（仅用于保持术语与语气一致，不要翻译这些内容）：\n");
        prompt.push_str(&recent.join("\n"));
    }
    prompt
}
#[async_trait]
impl TranslateProvider for LlmTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let system = build_system_prompt(&req.target, &self.glossary, &req.context);
        let body = json!({
            "model": self.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": req.text}
            ]
        });
        let mut builder = self.client.post(format!("{}/chat/completions", self.base_url)).json(&body);
        if !self.api_key.is_empty() {
            builder = builder.header(reqwest::header::AUTHORIZATION, format!("Bearer {}", self.api_key));
        }
        let value = send_json(PROVIDER_NAME, builder).await?;
        let content = value.pointer("/choices/0/message/content").and_then(|c| c.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 choices[0].message.content"))?;
        Ok(TranslateOutput { text: content.trim().to_string(), detected_source: None })
    }
}
