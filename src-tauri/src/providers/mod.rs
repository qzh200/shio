//! 翻译与语音识别服务商抽象与工厂。

pub mod asr_openai;
pub mod asr_whisper;
pub mod translate_deepl;
pub mod translate_google;
pub mod translate_libretranslate;
pub mod translate_llm;
pub mod translate_microsoft;
pub mod whisper_models;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;

use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{
    AsrProviderKind, AsrSettings, TranslationProviderKind, TranslationSettings,
};

use self::asr_openai::OpenAiAsr;
use self::asr_whisper::WhisperLocalAsr;
use self::translate_deepl::DeepLTranslator;
use self::translate_google::GoogleTranslator;
use self::translate_libretranslate::LibreTranslateTranslator;
use self::translate_llm::LlmTranslator;
use self::translate_microsoft::MicrosoftTranslator;

#[derive(Clone, Debug, Default)]
pub struct TranslateRequest {
    pub text: String,
    pub source: String,
    pub target: String,
    /// 最近上下文行（`原文 => 译文`），仅供 LLM 保持术语与语气一致，不翻译。
    pub context: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TranslateOutput {
    pub text: String,
    pub detected_source: Option<String>,
}

#[async_trait]
pub trait TranslateProvider: Send + Sync {
    fn name(&self) -> &'static str;
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput>;
}

#[derive(Clone, Debug)]
pub struct AsrInput {
    pub wav: Vec<u8>,
    pub language: Option<String>,
    /// 识别提示词（术语表），可空。
    pub prompt: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AsrOutput {
    pub text: String,
    pub detected_language: Option<String>,
}

#[async_trait]
pub trait AsrProvider: Send + Sync {
    fn name(&self) -> &'static str;
    async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput>;
}

/// 测试用内置英文语音样本（16kHz 单声道 WAV）。
pub const TEST_SPEECH_WAV: &[u8] = include_bytes!("../../assets/test_speech.wav");

/// 术语表的非空行（去除首尾空白）。
pub fn glossary_lines(glossary: &str) -> Vec<&str> {
    glossary
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect()
}

/// 语音识别提示词：术语表非空行拼接，限制在 800 字符内，避免 Whisper 初始提示过长。
pub fn asr_glossary_prompt(glossary: &str) -> Option<String> {
    let lines = glossary_lines(glossary);
    if lines.is_empty() {
        return None;
    }
    let joined = lines.join("\n");
    let prompt: String = joined.chars().take(800).collect();
    Some(prompt)
}

/// 把以 `~` 开头的路径展开为当前用户主目录。
pub fn expand_tilde(path: &str) -> PathBuf {
    if path == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(path)
}

pub fn build_asr_provider(cfg: &AsrSettings, client: reqwest::Client) -> Arc<dyn AsrProvider> {
    match cfg.provider {
        AsrProviderKind::WhisperLocal => {
            Arc::new(WhisperLocalAsr::new(expand_tilde(&cfg.local.model_path)))
        }
        AsrProviderKind::OpenAi => Arc::new(OpenAiAsr::new(
            client,
            cfg.openai.base_url.clone(),
            cfg.openai.api_key.clone(),
            cfg.openai.model.clone(),
        )),
    }
}

pub fn http_client() -> reqwest::Client {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::ACCEPT_LANGUAGE,
        reqwest::header::HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
    );
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .default_headers(headers)
        .build()
        .expect("http client")
}

pub fn build_translate_provider(
    cfg: &TranslationSettings,
    client: reqwest::Client,
) -> Arc<dyn TranslateProvider> {
    match cfg.provider {
        TranslationProviderKind::Google => Arc::new(GoogleTranslator::new(client)),
        TranslationProviderKind::DeepL => Arc::new(DeepLTranslator::new(
            client,
            cfg.deepl.api_key.clone(),
            cfg.deepl.pro,
        )),
        TranslationProviderKind::Microsoft => Arc::new(MicrosoftTranslator::new(
            client,
            cfg.microsoft.api_key.clone(),
            cfg.microsoft.region.clone(),
        )),
        TranslationProviderKind::Llm => Arc::new(LlmTranslator::new(
            client,
            cfg.llm.base_url.clone(),
            cfg.llm.api_key.clone(),
            cfg.llm.model.clone(),
            cfg.glossary.clone(),
        )),
        TranslationProviderKind::LibreTranslate => Arc::new(LibreTranslateTranslator::new(
            client,
            cfg.libretranslate.base_url.clone(),
            cfg.libretranslate.api_key.clone(),
        )),
    }
}

pub(crate) fn provider_error(provider: &str, status: reqwest::StatusCode, body: &str) -> AppError {
    let trimmed = body.trim();
    let detail = if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        "请求过于频繁（已触发服务商限流），请稍后重试或切换其他服务".to_string()
    } else if trimmed.is_empty() {
        "服务商未返回错误详情".to_string()
    } else if trimmed.starts_with('<') {
        // 限流/阻断页面通常是 HTML，避免把整段 HTML 直接抛给界面。
        "服务商返回了 HTML 错误页面".to_string()
    } else {
        trimmed.chars().take(200).collect()
    };
    AppError::Provider {
        provider: provider.into(),
        message: format!("HTTP {status}: {detail}"),
    }
}

pub(crate) fn network_error(provider: &str, err: reqwest::Error) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: err.to_string(),
    }
}

pub(crate) fn parse_error(provider: &str, err: serde_json::Error) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: format!("响应解析失败：{err}"),
    }
}

pub(crate) fn unexpected_response(provider: &str, detail: &str) -> AppError {
    AppError::Provider {
        provider: provider.into(),
        message: format!("响应格式不符合预期：{detail}"),
    }
}

/// 发送请求后校验状态码并解析 JSON 响应；非 2xx、网络错误、非法 JSON 均映射为 `AppError::Provider`。
pub(crate) async fn read_json_response(
    provider: &str,
    resp: reqwest::Response,
) -> AppResult<serde_json::Value> {
    let status = resp.status();
    let body = resp.text().await.map_err(|e| network_error(provider, e))?;
    if !status.is_success() {
        return Err(provider_error(provider, status, &body));
    }
    serde_json::from_str(&body).map_err(|e| parse_error(provider, e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::{
        AsrProviderKind, AsrSettings, TranslationProviderKind, TranslationSettings,
    };

    #[test]
    fn asr_factory_builds_by_kind() {
        let client = http_client();
        for (kind, expected) in [
            (AsrProviderKind::WhisperLocal, "whisper_local"),
            (AsrProviderKind::OpenAi, "openai"),
        ] {
            let s = AsrSettings {
                provider: kind,
                ..Default::default()
            };
            assert_eq!(build_asr_provider(&s, client.clone()).name(), expected);
        }
    }

    #[test]
    fn expand_tilde_resolves_home_directory() {
        let home = dirs::home_dir().unwrap();
        assert_eq!(
            expand_tilde("~/.shio/models/ggml-base.bin"),
            home.join(".shio/models/ggml-base.bin")
        );
        assert_eq!(
            expand_tilde("Z:/models/ggml-base.bin"),
            std::path::PathBuf::from("Z:/models/ggml-base.bin")
        );
    }

    #[test]
    fn glossary_prompt_keeps_non_empty_lines_and_caps_length() {
        assert_eq!(asr_glossary_prompt("  \n \n"), None);
        assert_eq!(
            asr_glossary_prompt("  Shio = 汐 \n\n OpenAI = OpenAI \n"),
            Some("Shio = 汐\nOpenAI = OpenAI".into())
        );
        assert_eq!(glossary_lines(" a = b \n\n c = d "), vec!["a = b", "c = d"]);

        let long = "术".repeat(1200);
        let prompt = asr_glossary_prompt(&long).unwrap();
        assert_eq!(prompt.chars().count(), 800);
    }

    #[test]
    fn factory_builds_provider_by_kind() {
        let client = http_client();
        for (kind, expected) in [
            (TranslationProviderKind::Google, "google"),
            (TranslationProviderKind::DeepL, "deepl"),
            (TranslationProviderKind::Microsoft, "microsoft"),
            (TranslationProviderKind::Llm, "llm"),
            (TranslationProviderKind::LibreTranslate, "libretranslate"),
        ] {
            let s = TranslationSettings {
                provider: kind,
                ..Default::default()
            };
            assert_eq!(
                build_translate_provider(&s, client.clone()).name(),
                expected
            );
        }
    }
}
