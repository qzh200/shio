//! OpenAI 兼容的 LLM 翻译（chat/completions）。

use async_trait::async_trait;
use serde_json::json;

use crate::domain::error::AppResult;
use crate::domain::language::llm_language_name;
use crate::providers::{
    glossary_lines, network_error, read_json_response, unexpected_response, TranslateOutput,
    TranslateProvider, TranslateRequest,
};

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
    pub fn new(
        client: reqwest::Client,
        base_url: impl Into<String>,
        api_key: impl Into<String>,
        model: impl Into<String>,
        glossary: impl Into<String>,
    ) -> Self {
        Self {
            client,
            base_url: base_url.into().trim_end_matches('/').to_string(),
            api_key: api_key.into(),
            model: model.into(),
            glossary: glossary.into(),
        }
    }
}

/// 构建系统提示词：目标语言 + 可选术语表 + 最近上下文；始终要求只输出译文。
fn build_system_prompt(target: &str, glossary: &str, context: &[String]) -> String {
    let mut prompt = format!(
        "你是翻译引擎。把用户输入翻译为{}。只输出译文，不要解释、不要引号。",
        llm_language_name(target)
    );
    let terms = glossary_lines(glossary);
    if !terms.is_empty() {
        prompt.push_str("\n\n术语表（原文 = 译文，翻译时必须遵守）：\n");
        prompt.push_str(&terms.join("\n"));
    }
    let recent: Vec<&str> = context
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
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
        let url = format!("{}/chat/completions", self.base_url);
        let system = build_system_prompt(&req.target, &self.glossary, &req.context);
        let body = json!({
            "model": self.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": req.text}
            ]
        });

        let mut builder = self.client.post(&url).json(&body);
        if !self.api_key.is_empty() {
            builder = builder.header(
                reqwest::header::AUTHORIZATION,
                format!("Bearer {}", self.api_key),
            );
        }
        let resp = builder
            .send()
            .await
            .map_err(|e| network_error(PROVIDER_NAME, e))?;
        let value = read_json_response(PROVIDER_NAME, resp).await?;

        let content = value
            .get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_str())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 choices[0].message.content"))?;

        Ok(TranslateOutput {
            text: content.trim().to_string(),
            detected_source: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::providers::{http_client, TranslateRequest};
    use serde_json::json;
    use wiremock::matchers::{body_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn llm_posts_chat_completions_and_returns_content() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .and(header("Authorization", "Bearer llm-key"))
            .and(body_json(json!({
                "model": "test-model",
                "messages": [
                    {
                        "role": "system",
                        "content": "你是翻译引擎。把用户输入翻译为Simplified Chinese。只输出译文，不要解释、不要引号。"
                    },
                    {"role": "user", "content": "hello world"}
                ]
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "choices": [{"message": {"content": " 你好世界 "}}]
            })))
            .mount(&server)
            .await;
        let p = LlmTranslator::new(
            http_client(),
            format!("{}/v1", server.uri()),
            "llm-key",
            "test-model",
            "",
        );
        let out = p
            .translate(TranslateRequest {
                text: "hello world".into(),
                source: "auto".into(),
                target: "zh-CN".into(),
                context: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(out.text, "你好世界");
        assert_eq!(out.detected_source, None);
    }

    #[tokio::test]
    async fn llm_includes_glossary_and_context_in_system_prompt_only() {
        let server = MockServer::start().await;
        let glossary = "Shio = 汐\nLLM = 大语言模型";
        let context = vec!["hello => 你好".to_string(), "world => 世界".to_string()];
        let expected_system = "你是翻译引擎。把用户输入翻译为Simplified Chinese。只输出译文，不要解释、不要引号。\n\n\
术语表（原文 = 译文，翻译时必须遵守）：\nShio = 汐\nLLM = 大语言模型\n\n\
最近上下文（仅用于保持术语与语气一致，不要翻译这些内容）：\nhello => 你好\nworld => 世界";
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .and(body_json(json!({
                "model": "test-model",
                "messages": [
                    {"role": "system", "content": expected_system},
                    {"role": "user", "content": "hello world"}
                ]
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "choices": [{"message": {"content": "你好世界"}}]
            })))
            .mount(&server)
            .await;
        let p = LlmTranslator::new(
            http_client(),
            format!("{}/v1", server.uri()),
            "llm-key",
            "test-model",
            glossary,
        );
        let out = p
            .translate(TranslateRequest {
                text: "hello world".into(),
                source: "auto".into(),
                target: "zh-CN".into(),
                context,
            })
            .await
            .unwrap();
        assert_eq!(out.text, "你好世界");
    }

    #[tokio::test]
    async fn llm_handles_empty_api_key_without_auth_header() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "choices": [{"message": {"content": "你好"}}]
            })))
            .mount(&server)
            .await;
        let p = LlmTranslator::new(
            http_client(),
            format!("{}/v1", server.uri()),
            "",
            "test-model",
            "",
        );
        let out = p
            .translate(TranslateRequest {
                text: "hello".into(),
                source: "auto".into(),
                target: "zh-CN".into(),
                context: Vec::new(),
            })
            .await
            .unwrap();
        assert_eq!(out.text, "你好");
        let requests = server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 1);
        assert!(!requests[0].headers.contains_key("authorization"));
    }

    #[tokio::test]
    async fn llm_maps_http_error_to_provider_error() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(500).set_body_string("server error"))
            .mount(&server)
            .await;
        let p = LlmTranslator::new(
            http_client(),
            format!("{}/v1", server.uri()),
            "llm-key",
            "test-model",
            "",
        );
        let err = p
            .translate(TranslateRequest {
                text: "hi".into(),
                source: "auto".into(),
                target: "zh-CN".into(),
                context: Vec::new(),
            })
            .await
            .unwrap_err();
        assert!(
            matches!(&err, AppError::Provider { provider, message } if provider == "llm" && message.contains("500"))
        );
    }
}
