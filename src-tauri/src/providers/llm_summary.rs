//! 会话摘要：调用 OpenAI 兼容 chat/completions，要求严格 JSON `{summary, actionItems, keywords}`，非 JSON 时回退为纯文本摘要。
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{LlmConfig, LlmDomainPreset, Settings};
use crate::domain::stats::SummaryResult;
use crate::providers::http_client;
use serde_json::json;

const SUMMARY_SYSTEM_PROMPT: &str = "你是会议记录助手。请阅读用户提供的字幕记录，输出严格 JSON 对象，不要输出 Markdown 代码块或额外说明。JSON 格式：{\"summary\": \"简洁的中文摘要\", \"actionItems\": [\"待办事项\"], \"keywords\": [\"关键词\"]}。";

fn domain_hint(preset: LlmDomainPreset) -> Option<&'static str> {
    match preset {
        LlmDomainPreset::General => None,
        LlmDomainPreset::Game => Some("游戏"),
        LlmDomainPreset::Anime => Some("动漫"),
        LlmDomainPreset::Tech => Some("技术"),
        LlmDomainPreset::Meeting => Some("会议"),
    }
}

fn build_system_prompt(llm: &LlmConfig) -> String {
    let mut prompt = String::from(SUMMARY_SYSTEM_PROMPT);
    if let Some(hint) = domain_hint(llm.domain_preset) {
        prompt.push_str(&format!("\n领域提示：{hint}。"));
    }
    let template = llm.prompt_template.trim();
    if !template.is_empty() {
        prompt.push_str("\n\n补充要求：\n");
        prompt.push_str(template);
    }
    prompt
}

fn strip_code_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let rest = rest.trim_start_matches(|ch: char| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_');
        let rest = rest.trim_start_matches('\n');
        if let Some(end) = rest.rfind("```") {
            return rest[..end].trim();
        }
        return rest.trim();
    }
    trimmed
}

fn string_list(value: Option<&serde_json::Value>) -> Vec<String> {
    value
        .and_then(|item| item.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str())
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn parse_summary_object(text: &str) -> Option<SummaryResult> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let object = value.as_object()?;
    let summary = object.get("summary").and_then(|item| item.as_str()).map(str::trim).filter(|item| !item.is_empty())?;
    Some(SummaryResult {
        summary: summary.to_string(),
        action_items: string_list(object.get("actionItems").or_else(|| object.get("action_items"))),
        keywords: string_list(object.get("keywords")),
    })
}

fn parse_summary_content(content: &str) -> SummaryResult {
    let raw = content.trim();
    let cleaned = strip_code_fence(raw);
    if let Some(parsed) = parse_summary_object(cleaned) {
        return parsed;
    }
    if let (Some(start), Some(end)) = (cleaned.find('{'), cleaned.rfind('}')) {
        if start < end {
            if let Some(parsed) = parse_summary_object(&cleaned[start..=end]) {
                return parsed;
            }
        }
    }
    SummaryResult { summary: raw.to_string(), action_items: Vec::new(), keywords: Vec::new() }
}

fn map_request_error(err: &reqwest::Error) -> AppError {
    if err.is_timeout() {
        AppError::coded("provider.timeout", "LLM 总结请求超时")
    } else if err.is_connect() {
        AppError::coded("provider.connect", "无法连接到 LLM 服务，请检查服务地址与网络")
    } else {
        AppError::coded("provider.network", "LLM 总结请求失败，请检查网络或代理设置")
    }
}

async fn request_summary(client: &reqwest::Client, llm: &LlmConfig, transcript: &str) -> AppResult<SummaryResult> {
    let base_url = llm.base_url.trim().trim_end_matches('/');
    if base_url.is_empty() {
        return Err(AppError::coded("provider.not_configured", "LLM 服务地址未配置，请先在翻译设置中配置 LLM"));
    }
    let model = llm.model.trim();
    if model.is_empty() {
        return Err(AppError::coded("provider.not_configured", "LLM 模型未配置，请先在翻译设置中配置 LLM"));
    }
    let messages = json!([
        {"role": "system", "content": build_system_prompt(llm)},
        {"role": "user", "content": transcript}
    ]);
    let temperature = ((llm.temperature as f64) * 100.0).round() / 100.0;
    let body = if llm.max_tokens > 0 {
        json!({ "model": model, "temperature": temperature, "max_tokens": llm.max_tokens, "messages": messages })
    } else {
        json!({ "model": model, "temperature": temperature, "messages": messages })
    };
    let mut builder = client.post(format!("{base_url}/chat/completions")).json(&body);
    let api_key = llm.api_key.trim();
    if !api_key.is_empty() {
        builder = builder.header(reqwest::header::AUTHORIZATION, format!("Bearer {api_key}"));
    }
    let response = builder.send().await.map_err(|err| map_request_error(&err))?;
    let status = response.status();
    let text = response.text().await.map_err(|_| AppError::coded("provider.network", "读取 LLM 总结响应失败"))?;
    if !status.is_success() {
        let snippet: String = text.trim().chars().take(200).collect();
        let code = match status.as_u16() {
            401 | 403 => "provider.auth",
            429 => "provider.rate_limited",
            408 | 504 => "provider.timeout",
            _ => "provider.http_error",
        };
        return Err(AppError::coded(code, format!("LLM 总结请求失败（HTTP {status}）：{snippet}")));
    }
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|err| AppError::coded("provider.unexpected_response", format!("LLM 总结响应解析失败：{err}")))?;
    let content = value
        .pointer("/choices/0/message/content")
        .and_then(|item| item.as_str())
        .ok_or_else(|| AppError::coded("provider.unexpected_response", "LLM 总结响应缺少 choices[0].message.content"))?;
    Ok(parse_summary_content(content))
}

/// 使用 `settings.translation.llm` 生成字幕摘要。
pub async fn summarize_transcript(settings: &Settings, transcript: &str) -> AppResult<SummaryResult> {
    if transcript.trim().is_empty() {
        return Err(AppError::Validation("没有可总结的字幕内容".into()));
    }
    let client = http_client(&settings.proxy)?;
    request_summary(&client, &settings.translation.llm, transcript).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_prompt_requests_strict_json_and_appends_template_and_domain() {
        let llm = LlmConfig::default();
        let prompt = build_system_prompt(&llm);
        assert!(prompt.contains("\"summary\""));
        assert!(prompt.contains("\"actionItems\""));
        assert!(prompt.contains("\"keywords\""));
        assert!(!prompt.contains("领域提示"));
        let custom = LlmConfig { domain_preset: LlmDomainPreset::Tech, prompt_template: "  关注技术决策  ".into(), ..Default::default() };
        let prompt = build_system_prompt(&custom);
        assert!(prompt.contains("领域提示：技术"));
        assert!(prompt.ends_with("补充要求：\n关注技术决策"));
    }

    #[test]
    fn parse_content_accepts_json_fences_prose_and_plain_text() {
        let parsed = parse_summary_content("{\"summary\":\" 讨论了发布计划 \",\"actionItems\":[\"写文档\",\" \"],\"keywords\":[\"发布\"]}");
        assert_eq!(parsed.summary, "讨论了发布计划");
        assert_eq!(parsed.action_items, vec!["写文档".to_string()]);
        assert_eq!(parsed.keywords, vec!["发布".to_string()]);

        let fenced = parse_summary_content("```json\n{\"summary\":\"围栏摘要\",\"action_items\":[\"待办\"],\"keywords\":[]}\n```");
        assert_eq!(fenced.summary, "围栏摘要");
        assert_eq!(fenced.action_items, vec!["待办".to_string()]);

        let prose = parse_summary_content("结果如下：{\"summary\":\"带前缀\",\"actionItems\":[],\"keywords\":[\"k\"]} 完毕");
        assert_eq!(prose.summary, "带前缀");
        assert_eq!(prose.keywords, vec!["k".to_string()]);

        let plain = parse_summary_content("  这是一段纯文本总结，没有 JSON。 ");
        assert_eq!(plain.summary, "这是一段纯文本总结，没有 JSON。");
        assert!(plain.action_items.is_empty());
        assert!(plain.keywords.is_empty());

        let missing = parse_summary_content("{\"actionItems\":[\"x\"]}");
        assert_eq!(missing.summary, "{\"actionItems\":[\"x\"]}", "缺少 summary 字段时回退为原文");
    }
}

#[cfg(test)]
mod wiremock_tests {
    use super::*;
    use crate::domain::settings::ProxySettings;
    use serde_json::json;
    use std::time::Duration;
    use wiremock::matchers::{body_partial_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn llm_for(server: &MockServer) -> LlmConfig {
        LlmConfig { base_url: format!("{}/v1", server.uri()), api_key: "llm-key".into(), model: "summary-model".into(), temperature: 0.3, max_tokens: 512, ..Default::default() }
    }

    #[tokio::test]
    async fn posts_chat_completions_and_parses_json_content() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .and(header("Authorization", "Bearer llm-key"))
            .and(body_partial_json(json!({
                "model": "summary-model",
                "temperature": 0.3,
                "max_tokens": 512,
                "messages": [
                    {"role": "system", "content": build_system_prompt(&LlmConfig { api_key: "llm-key".into(), model: "summary-model".into(), temperature: 0.3, max_tokens: 512, ..Default::default() })},
                    {"role": "user", "content": "[说话人 1] hello\n你好"}
                ]
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "choices": [{"message": {"content": "{\"summary\":\"问候\",\"actionItems\":[\"回复\"],\"keywords\":[\"hello\"]}"}}]
            })))
            .mount(&server)
            .await;
        let client = http_client(&ProxySettings::default()).unwrap();
        let result = request_summary(&client, &llm_for(&server), "[说话人 1] hello\n你好").await.unwrap();
        assert_eq!(result.summary, "问候");
        assert_eq!(result.action_items, vec!["回复".to_string()]);
        assert_eq!(result.keywords, vec!["hello".to_string()]);
    }

    #[tokio::test]
    async fn plain_text_content_falls_back_to_summary_and_missing_key_is_omitted() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"choices": [{"message": {"content": "纯文本摘要"}}]})))
            .mount(&server)
            .await;
        let client = http_client(&ProxySettings::default()).unwrap();
        let mut llm = llm_for(&server);
        llm.api_key.clear();
        let result = request_summary(&client, &llm, "hello").await.unwrap();
        assert_eq!(result.summary, "纯文本摘要");
    }

    #[tokio::test]
    async fn maps_http_status_and_timeout_to_coded_errors() {
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/v1/chat/completions")).respond_with(ResponseTemplate::new(401).set_body_string("bad key")).mount(&server).await;
        let client = http_client(&ProxySettings::default()).unwrap();
        let err = request_summary(&client, &llm_for(&server), "hello").await.unwrap_err();
        assert_eq!(err.code(), "provider.auth");

        let slow_server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .respond_with(ResponseTemplate::new(200).set_delay(Duration::from_millis(600)).set_body_json(json!({"choices": [{"message": {"content": "late"}}]})))
            .mount(&slow_server)
            .await;
        let fast_client = reqwest::Client::builder().timeout(Duration::from_millis(120)).build().unwrap();
        let err = request_summary(&fast_client, &llm_for(&slow_server), "hello").await.unwrap_err();
        assert_eq!(err.code(), "provider.timeout");
    }

    #[tokio::test]
    async fn summarize_transcript_rejects_empty_input_and_missing_config() {
        let settings = Settings::default();
        let err = summarize_transcript(&settings, "   ").await.unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        let mut settings = Settings::default();
        settings.translation.llm.base_url.clear();
        let err = summarize_transcript(&settings, "hello").await.unwrap_err();
        assert_eq!(err.code(), "provider.not_configured");
    }
}
