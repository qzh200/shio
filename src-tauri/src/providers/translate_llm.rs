//! OpenAI 兼容的 LLM 翻译（chat/completions）。
use crate::domain::error::AppResult;
use crate::domain::language::llm_language_name;
use crate::domain::settings::{LlmConfig, LlmDomainPreset};
use crate::providers::{glossary_lines, send_json, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
use serde_json::{json, Value};

const PROVIDER_NAME: &str = "llm";

/// LLM 翻译选项：与 `TranslationSettings.llm` 的用户可调项对应。
#[derive(Clone, Debug, PartialEq)]
pub struct LlmOptions {
    pub temperature: f32,
    pub max_tokens: u32,
    pub context_size: u32,
    pub prompt_template: String,
    pub domain_preset: LlmDomainPreset,
}

impl Default for LlmOptions {
    fn default() -> Self {
        Self { temperature: 0.2, max_tokens: 0, context_size: 4, prompt_template: String::new(), domain_preset: LlmDomainPreset::General }
    }
}

impl From<&LlmConfig> for LlmOptions {
    fn from(config: &LlmConfig) -> Self {
        Self {
            temperature: config.temperature,
            max_tokens: config.max_tokens,
            context_size: config.context_size,
            prompt_template: config.prompt_template.clone(),
            domain_preset: config.domain_preset,
        }
    }
}

#[derive(Clone)]
pub struct LlmTranslator {
    client: reqwest::Client,
    base_url: String,
    api_key: String,
    model: String,
    glossary: String,
    options: LlmOptions,
}

impl LlmTranslator {
    pub fn new(
        client: reqwest::Client,
        base_url: impl Into<String>,
        api_key: impl Into<String>,
        model: impl Into<String>,
        glossary: impl Into<String>,
        options: LlmOptions,
    ) -> Self {
        Self {
            client,
            base_url: base_url.into().trim_end_matches('/').to_string(),
            api_key: api_key.into(),
            model: model.into(),
            glossary: glossary.into(),
            options,
        }
    }
}

fn domain_instruction(preset: LlmDomainPreset) -> &'static str {
    match preset {
        LlmDomainPreset::General => "",
        LlmDomainPreset::Game => "这是游戏文本翻译：保留角色名、技能名与界面术语，语气自然，符合游戏本地化习惯。",
        LlmDomainPreset::Anime => "这是动漫字幕翻译：译文口语化、简洁，保留角色语气与称呼，贴合字幕节奏。",
        LlmDomainPreset::Tech => "这是技术内容翻译：术语准确、表达严谨，专有名词与代码标识符保持原文。",
        LlmDomainPreset::Meeting => "这是会议内容翻译：表达清晰、忠实原意，保留人名、公司名与数字，不擅自省略。",
    }
}

/// 取上下文最近 `context_size` 条非空行；`context_size == 0` 时不带上下文。
fn limited_context(context: &[String], context_size: u32) -> Vec<&str> {
    let limit = context_size as usize;
    if limit == 0 {
        return Vec::new();
    }
    let mut lines: Vec<&str> = context.iter().map(String::as_str).map(str::trim).filter(|line| !line.is_empty()).collect();
    if lines.len() > limit {
        lines = lines.split_off(lines.len() - limit);
    }
    lines
}

fn build_system_prompt(target: &str, glossary: &str, context: &[String], context_size: u32, domain: LlmDomainPreset) -> String {
    let mut prompt = format!("你是翻译引擎。把用户输入翻译为{}。只输出译文，不要解释、不要引号。", llm_language_name(target));
    let instruction = domain_instruction(domain);
    if !instruction.is_empty() {
        prompt.push('\n');
        prompt.push_str(instruction);
    }
    let terms = glossary_lines(glossary);
    if !terms.is_empty() {
        prompt.push_str("\n\n术语表（原文 = 译文，翻译时必须遵守）：\n");
        prompt.push_str(&terms.join("\n"));
    }
    let recent = limited_context(context, context_size);
    if !recent.is_empty() {
        prompt.push_str("\n\n最近上下文（仅用于保持术语与语气一致，不要翻译这些内容）：\n");
        prompt.push_str(&recent.join("\n"));
    }
    prompt
}

/// 单次扫描渲染自定义提示词模板；未知占位符保持原样，替换内容不会被再次解析。
fn render_template(template: &str, target: &str, glossary: &str, context: &[String], context_size: u32, text: &str) -> String {
    let glossary_text = glossary_lines(glossary).join("\n");
    let context_text = limited_context(context, context_size).join("\n");
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        let after = &rest[start..];
        let Some(end) = after.find('}') else {
            out.push_str(after);
            return out;
        };
        let name = &after[1..end];
        match name {
            "target" => out.push_str(llm_language_name(target)),
            "glossary" => out.push_str(&glossary_text),
            "context" => out.push_str(&context_text),
            "text" => out.push_str(text),
            _ => {
                out.push('{');
                out.push_str(name);
                out.push('}');
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

fn build_messages(req: &TranslateRequest, glossary: &str, options: &LlmOptions) -> Vec<Value> {
    if !options.prompt_template.trim().is_empty() {
        let rendered = render_template(&options.prompt_template, &req.target, glossary, &req.context, options.context_size, &req.text);
        return vec![json!({ "role": "user", "content": rendered })];
    }
    let system = build_system_prompt(&req.target, glossary, &req.context, options.context_size, options.domain_preset);
    vec![json!({ "role": "system", "content": system }), json!({ "role": "user", "content": req.text })]
}

fn build_body(model: &str, messages: Vec<Value>, options: &LlmOptions) -> Value {
    // 配置中的温度是 f32；四舍五入到两位小数再以 f64 序列化，避免 0.7 变成 0.699999988。
    let temperature = ((options.temperature as f64) * 100.0).round() / 100.0;
    let mut body = json!({
        "model": model,
        "messages": messages,
        "temperature": temperature,
    });
    if options.max_tokens > 0 {
        body["max_tokens"] = json!(options.max_tokens);
    }
    body
}

fn parse_usage(value: &Value, pointer: &str) -> Option<u32> {
    value.pointer(pointer).and_then(|v| v.as_u64()).and_then(|n| u32::try_from(n).ok())
}

#[async_trait]
impl TranslateProvider for LlmTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }

    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let body = build_body(&self.model, build_messages(&req, &self.glossary, &self.options), &self.options);
        let mut builder = self.client.post(format!("{}/chat/completions", self.base_url)).json(&body);
        if !self.api_key.is_empty() {
            builder = builder.header(reqwest::header::AUTHORIZATION, format!("Bearer {}", self.api_key));
        }
        let value = send_json(PROVIDER_NAME, builder).await?;
        let content = value
            .pointer("/choices/0/message/content")
            .and_then(|c| c.as_str())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 choices[0].message.content"))?;
        Ok(TranslateOutput {
            text: content.trim().to_string(),
            detected_source: None,
            provider: Some(PROVIDER_NAME.to_string()),
            tokens_in: parse_usage(&value, "/usage/prompt_tokens"),
            tokens_out: parse_usage(&value, "/usage/completion_tokens"),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_prompt_includes_language_glossary_and_context() {
        let prompt = build_system_prompt("zh-CN", "Shio = 汐\nLLM = 大语言模型", &["hello => 你好".into(), "  ".into()], 4, LlmDomainPreset::General);
        assert_eq!(
            prompt,
            "你是翻译引擎。把用户输入翻译为Simplified Chinese。只输出译文，不要解释、不要引号。\n\n\
术语表（原文 = 译文，翻译时必须遵守）：\nShio = 汐\nLLM = 大语言模型\n\n\
最近上下文（仅用于保持术语与语气一致，不要翻译这些内容）：\nhello => 你好"
        );
    }

    #[test]
    fn system_prompt_omits_empty_sections() {
        assert_eq!(
            build_system_prompt("ja", "  \n ", &[], 4, LlmDomainPreset::General),
            "你是翻译引擎。把用户输入翻译为Japanese。只输出译文，不要解释、不要引号。"
        );
        let with_context_only = build_system_prompt("en", "", &["a => b".into()], 4, LlmDomainPreset::General);
        assert!(!with_context_only.contains("术语表"));
        assert!(with_context_only.contains("最近上下文"));
    }

    #[test]
    fn system_prompt_applies_domain_instruction_and_context_limit() {
        let context = vec!["one".to_string(), "two".to_string(), "three".to_string()];
        let prompt = build_system_prompt("en", "", &context, 2, LlmDomainPreset::Game);
        assert!(prompt.contains("你是翻译引擎。把用户输入翻译为English。只输出译文，不要解释、不要引号。\n这是游戏文本翻译"));
        assert!(prompt.contains("最近上下文"));
        assert!(prompt.contains("two\nthree"));
        assert!(!prompt.contains("one"));
        let no_context = build_system_prompt("en", "", &context, 0, LlmDomainPreset::Tech);
        assert!(no_context.contains("技术内容翻译"));
        assert!(!no_context.contains("最近上下文"));
    }

    #[test]
    fn template_renders_known_placeholders_once_and_keeps_unknown() {
        let context = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        let rendered = render_template(
            "译成{target}；术语：{glossary}；上下文：{context}；原文：{text}；{unknown}",
            "zh-CN",
            "A = 甲\nB = 乙",
            &context,
            2,
            "hello {glossary}",
        );
        assert_eq!(rendered, "译成Simplified Chinese；术语：A = 甲\nB = 乙；上下文：b\nc；原文：hello {glossary}；{unknown}");
    }

    #[test]
    fn messages_use_template_as_single_user_prompt_when_configured() {
        let req = TranslateRequest { text: "hello".into(), source: "auto".into(), target: "ja".into(), context: vec!["prev".into()] };
        let options = LlmOptions { prompt_template: "把 {text} 翻译成 {target}".into(), ..LlmOptions::default() };
        let messages = build_messages(&req, "", &options);
        assert_eq!(messages, vec![json!({ "role": "user", "content": "把 hello 翻译成 Japanese" })]);

        let default_messages = build_messages(&req, "", &LlmOptions::default());
        assert_eq!(default_messages.len(), 2);
        assert_eq!(default_messages[0]["role"], "system");
        assert_eq!(default_messages[1]["content"], "hello");
    }

    #[test]
    fn body_includes_temperature_and_omits_zero_max_tokens() {
        let messages = vec![json!({ "role": "user", "content": "hi" })];
        let no_limit = build_body("m", messages.clone(), &LlmOptions { temperature: 0.7, max_tokens: 0, ..LlmOptions::default() });
        assert_eq!(no_limit["temperature"], json!(0.7));
        assert!(no_limit.get("max_tokens").is_none());
        let limited = build_body("m", messages, &LlmOptions { temperature: 0.1, max_tokens: 256, ..LlmOptions::default() });
        assert_eq!(limited["max_tokens"], json!(256));
    }
}

#[cfg(test)]
mod wiremock_tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::domain::settings::ProxySettings;
    use crate::providers::{http_client, TranslateRequest};
    use serde_json::json;
    use wiremock::matchers::{body_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client() -> reqwest::Client {
        http_client(&ProxySettings::default()).unwrap()
    }

    fn req() -> TranslateRequest {
        TranslateRequest { text: "hello world".into(), source: "auto".into(), target: "zh-CN".into(), context: Vec::new() }
    }

    #[tokio::test]
    async fn llm_posts_chat_completions_and_returns_trimmed_content() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .and(header("Authorization", "Bearer llm-key"))
            .and(body_json(json!({
                "model": "test-model",
                "temperature": 0.2,
                "messages": [
                    {"role": "system", "content": "你是翻译引擎。把用户输入翻译为Simplified Chinese。只输出译文，不要解释、不要引号。"},
                    {"role": "user", "content": "hello world"}
                ]
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"choices": [{"message": {"content": " 你好世界 "}}]})))
            .mount(&server)
            .await;
        let p = LlmTranslator::new(client(), format!("{}/v1", server.uri()), "llm-key", "test-model", "", LlmOptions::default());
        let out = p.translate(req()).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source), ("你好世界", None));
        assert_eq!(out.provider.as_deref(), Some("llm"));
        assert_eq!((out.tokens_in, out.tokens_out), (None, None));
        assert_eq!(p.name(), "llm");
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
            .and(body_json(json!({"model": "test-model", "temperature": 0.2, "messages": [{"role": "system", "content": expected_system}, {"role": "user", "content": "hello world"}]})))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"choices": [{"message": {"content": "你好世界"}}]})))
            .mount(&server)
            .await;
        let p = LlmTranslator::new(client(), format!("{}/v1", server.uri()), "llm-key", "test-model", glossary, LlmOptions::default());
        let mut request = req();
        request.context = context;
        let out = p.translate(request).await.unwrap();
        assert_eq!(out.text, "你好世界");
    }

    #[tokio::test]
    async fn llm_sends_options_and_parses_usage_tokens() {
        let server = MockServer::start().await;
        let expected_system = "你是翻译引擎。把用户输入翻译为Simplified Chinese。只输出译文，不要解释、不要引号。\n这是技术内容翻译：术语准确、表达严谨，专有名词与代码标识符保持原文。";
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .and(body_json(json!({
                "model": "test-model",
                "temperature": 0.5,
                "max_tokens": 512,
                "messages": [
                    {"role": "system", "content": expected_system},
                    {"role": "user", "content": "hello world"}
                ]
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "choices": [{"message": {"content": "你好世界"}}],
                "usage": {"prompt_tokens": 120, "completion_tokens": 34, "total_tokens": 154}
            })))
            .mount(&server)
            .await;
        let options = LlmOptions { temperature: 0.5, max_tokens: 512, context_size: 4, prompt_template: String::new(), domain_preset: LlmDomainPreset::Tech };
        let p = LlmTranslator::new(client(), format!("{}/v1", server.uri()), "", "test-model", "", options);
        let out = p.translate(req()).await.unwrap();
        assert_eq!(out.text, "你好世界");
        assert_eq!((out.tokens_in, out.tokens_out), (Some(120), Some(34)));
    }

    #[tokio::test]
    async fn llm_uses_custom_prompt_template() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/chat/completions"))
            .and(body_json(json!({
                "model": "test-model",
                "temperature": 0.2,
                "messages": [{"role": "user", "content": "Translate to Simplified Chinese: hello world"}]
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"choices": [{"message": {"content": "你好世界"}}]})))
            .mount(&server)
            .await;
        let options = LlmOptions { prompt_template: "Translate to {target}: {text}".into(), ..LlmOptions::default() };
        let p = LlmTranslator::new(client(), format!("{}/v1", server.uri()), "", "test-model", "", options);
        let out = p.translate(req()).await.unwrap();
        assert_eq!(out.text, "你好世界");
    }

    #[tokio::test]
    async fn llm_maps_http_and_format_errors() {
        let server = MockServer::start().await;
        Mock::given(method("POST")).respond_with(ResponseTemplate::new(500).set_body_string("boom")).mount(&server).await;
        let p = LlmTranslator::new(client(), server.uri(), "", "model", "", LlmOptions::default());
        let err = p.translate(req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "llm" && *retryable));

        let server = MockServer::start().await;
        Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({"choices": []}))).mount(&server).await;
        let p = LlmTranslator::new(client(), server.uri(), "", "model", "", LlmOptions::default());
        let err = p.translate(req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "llm" && !retryable));
    }
}
