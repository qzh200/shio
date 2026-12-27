//! 有道智云文本翻译 API（`https://openapi.youdao.com/api`，v3 签名）。
use crate::domain::error::{AppError, AppResult};
use crate::providers::{coded_error, form_body, provider_error, send_json, sha256_hex, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
const PROVIDER_NAME: &str = "youdao";
const DEFAULT_ENDPOINT: &str = "https://openapi.youdao.com/api";
/// 应用规范语言代码 → 有道翻译语言代码。
pub fn youdao_code(code: &str) -> &str { match code { "zh-CN" => "zh-CHS", "zh-TW" => "zh-CHT", other => other } }
/// 有道 v3 签名输入：长度不超过 20 时用原文，否则取前 10 字符 + 长度 + 后 10 字符。
pub fn youdao_sign_input(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= 20 { return text.to_string(); }
    let (head, tail): (String, String) = (chars[..10].iter().collect(), chars[chars.len() - 10..].iter().collect());
    format!("{head}{}{tail}", chars.len())
}
fn map_youdao_error(code: &str, msg: &str) -> AppError {
    let detail = if msg.trim().is_empty() { format!("有道翻译错误码 {code}") } else { format!("有道翻译错误码 {code}：{msg}") };
    match code {
        "108" | "110" | "111" | "202" => coded_error("provider.auth", detail),
        "112" | "411" | "412" => coded_error("provider.rate_limited", detail),
        "401" => coded_error("provider.quota", detail),
        _ => provider_error(PROVIDER_NAME, detail),
    }
}
#[derive(Clone)]
pub struct YoudaoTranslator { client: reqwest::Client, endpoint: String, app_key: String, app_secret: String }
impl YoudaoTranslator {
    pub fn new(client: reqwest::Client, app_key: impl Into<String>, app_secret: impl Into<String>) -> Self { Self::with_endpoint(client, DEFAULT_ENDPOINT, app_key, app_secret) }
    pub fn with_endpoint(client: reqwest::Client, endpoint: impl Into<String>, app_key: impl Into<String>, app_secret: impl Into<String>) -> Self {
        Self { client, endpoint: endpoint.into(), app_key: app_key.into(), app_secret: app_secret.into() }
    }
}
#[async_trait]
impl TranslateProvider for YoudaoTranslator {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let salt = uuid::Uuid::new_v4().to_string();
        let curtime = chrono::Utc::now().timestamp().to_string();
        let sign = sha256_hex(format!("{}{}{}{}{}", self.app_key, youdao_sign_input(&req.text), salt, curtime, self.app_secret).as_bytes());
        let fields = [
            ("q", req.text.as_str()), ("from", youdao_code(&req.source)), ("to", youdao_code(&req.target)), ("appKey", self.app_key.as_str()),
            ("salt", salt.as_str()), ("signType", "v3"), ("curtime", curtime.as_str()), ("sign", sign.as_str()),
        ];
        let builder = self.client.post(&self.endpoint).header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded").body(form_body(&fields));
        let value = send_json(PROVIDER_NAME, builder).await?;
        let error_code = value.get("errorCode").map(|v| match v { serde_json::Value::String(s) => s.clone(), other => other.to_string() });
        if let Some(code) = error_code.filter(|code| code != "0") { return Err(map_youdao_error(&code, "")); }
        let text = value.pointer("/translation/0").and_then(|v| v.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 translation[0]"))?;
        let detected_source = value.get("from").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()).map(str::to_string);
        Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::test_support::*;
    #[tokio::test]
    async fn youdao_mapping_sign_input_errors_and_signed_form() {
        assert_eq!((youdao_code("zh-CN"), youdao_code("zh-TW"), youdao_code("en"), youdao_code("ja"), youdao_code("auto")), ("zh-CHS", "zh-CHT", "en", "ja", "auto"));
        assert_eq!(youdao_sign_input("short"), "short"); assert_eq!(youdao_sign_input("12345678901234567890"), "12345678901234567890");
        assert_eq!(youdao_sign_input("abcdefghijklmnopqrstu"), "abcdefghij21lmnopqrstu"); assert_eq!(youdao_sign_input("你好世界你好世界你好世界你好世界你好世界你好世界"), "你好世界你好世界你好24世界你好世界你好世界");
        for (code, expected) in [("108", "provider.auth"), ("202", "provider.auth"), ("112", "provider.rate_limited"), ("411", "provider.rate_limited"), ("401", "provider.quota"), ("103", "provider")] { assert_eq!(map_youdao_error(code, "").code(), expected, "errorCode={code}"); }
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/api")).and(header("content-type", "application/x-www-form-urlencoded")).respond_with(ResponseTemplate::new(200).set_body_json(json!({"errorCode": "0", "from": "en", "to": "zh-CHS", "translation": ["你好世界"]}))).mount(&server).await;
        let p = YoudaoTranslator::with_endpoint(client(), format!("{}/api", server.uri()), "app-key", "app-secret");
        let out = p.translate(req("hello world", "en", "zh-CN")).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref(), out.provider.as_deref(), p.name()), ("你好世界", Some("en"), Some("youdao"), "youdao"));
        let fields = form_fields(&server.received_requests().await.unwrap()[0].body);
        assert_eq!((fields.get("q").map(String::as_str), fields.get("from").map(String::as_str), fields.get("to").map(String::as_str), fields.get("appKey").map(String::as_str), fields.get("signType").map(String::as_str)), (Some("hello%20world"), Some("en"), Some("zh-CHS"), Some("app-key"), Some("v3")));
        let (salt, curtime) = (fields.get("salt").unwrap(), fields.get("curtime").unwrap()); let expected = sha256_hex(format!("app-keyhello world{salt}{curtime}app-secret").as_bytes()); assert_eq!(fields.get("sign"), Some(&expected));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "errorCode": "0", "translation": [] }))).mount(&server).await;
        let err = YoudaoTranslator::with_endpoint(client(), server.uri(), "key", "secret").translate(hello_req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "youdao" && !retryable));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "errorCode": "112", "translation": [] }))).mount(&server).await;
        let err = YoudaoTranslator::with_endpoint(client(), server.uri(), "key", "secret").translate(hello_req()).await.unwrap_err();
        assert_eq!(err.code(), "provider.rate_limited");
    }
}
