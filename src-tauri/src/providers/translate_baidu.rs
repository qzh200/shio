//! 百度翻译通用文本翻译 API（`https://fanyi-api.baidu.com/api/trans/vip/translate`）。
use crate::domain::error::{AppError, AppResult};
use crate::providers::{coded_error, form_body, provider_error, retryable_provider_error, send_json, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest};
use async_trait::async_trait;
const PROVIDER_NAME: &str = "baidu";
const DEFAULT_ENDPOINT: &str = "https://fanyi-api.baidu.com/api/trans/vip/translate";
/// 应用规范语言代码 → 百度翻译语言代码。
pub fn baidu_code(code: &str) -> &str {
    match code {
        "zh-CN" => "zh", "zh-TW" => "cht", "en" => "en", "ja" => "jp", "ko" => "kor", "fr" => "fra", "de" => "de", "es" => "spa",
        "ru" => "ru", "pt" => "pt", "it" => "it", "ar" => "ara", "th" => "th", "vi" => "vie", "id" => "id", "hi" => "hi",
        "tr" => "tr", "nl" => "nl", "pl" => "pl", "uk" => "uk", other => other,
    }
}
fn map_baidu_error(code: &str, msg: &str) -> AppError {
    let detail = if msg.trim().is_empty() { format!("百度翻译错误码 {code}") } else { format!("百度翻译错误码 {code}：{msg}") };
    match code {
        "52001" => coded_error("provider.timeout", detail), "52002" => retryable_provider_error(PROVIDER_NAME, detail),
        "52003" | "54001" | "58000" => coded_error("provider.auth", detail), "54003" | "54005" => coded_error("provider.rate_limited", detail),
        "54004" => coded_error("provider.quota", detail), _ => provider_error(PROVIDER_NAME, detail),
    }
}
#[derive(Clone)]
pub struct BaiduTranslator { client: reqwest::Client, endpoint: String, app_id: String, secret_key: String }
impl BaiduTranslator {
    pub fn new(client: reqwest::Client, app_id: impl Into<String>, secret_key: impl Into<String>) -> Self { Self::with_endpoint(client, DEFAULT_ENDPOINT, app_id, secret_key) }
    pub fn with_endpoint(client: reqwest::Client, endpoint: impl Into<String>, app_id: impl Into<String>, secret_key: impl Into<String>) -> Self {
        Self { client, endpoint: endpoint.into(), app_id: app_id.into(), secret_key: secret_key.into() }
    }
}
#[async_trait]
impl TranslateProvider for BaiduTranslator {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let salt = format!("{:016x}", rand::random::<u64>());
        let sign = format!("{:x}", md5::compute(format!("{}{}{}{}", self.app_id, req.text, salt, self.secret_key)));
        let fields = [("appid", self.app_id.as_str()), ("q", req.text.as_str()), ("from", baidu_code(&req.source)), ("to", baidu_code(&req.target)), ("salt", salt.as_str()), ("sign", sign.as_str())];
        let builder = self.client.post(&self.endpoint).header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded").body(form_body(&fields));
        let value = send_json(PROVIDER_NAME, builder).await?;
        if let Some(code) = value.get("error_code").and_then(|v| v.as_str()) {
            return Err(map_baidu_error(code, value.get("error_msg").and_then(|v| v.as_str()).unwrap_or("")));
        }
        let text = value.pointer("/trans_result/0/dst").and_then(|v| v.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 trans_result[0].dst"))?;
        let detected_source = value.get("from").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()).map(str::to_string);
        Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::test_support::*;
    #[tokio::test]
    async fn baidu_language_mapping_errors_and_signed_form() {
        assert_eq!((baidu_code("zh-CN"), baidu_code("zh-TW"), baidu_code("ja"), baidu_code("ko"), baidu_code("fr")), ("zh", "cht", "jp", "kor", "fra"));
        assert_eq!((baidu_code("es"), baidu_code("vi"), baidu_code("ar"), baidu_code("en"), baidu_code("auto")), ("spa", "vie", "ara", "en", "auto"));
        for (code, expected) in [("54003", "provider.rate_limited"), ("54005", "provider.rate_limited"), ("52003", "provider.auth"), ("54001", "provider.auth"), ("54004", "provider.quota"), ("52001", "provider.timeout"), ("99999", "provider")] { assert_eq!(map_baidu_error(code, "denied").code(), expected, "error_code={code}"); }
        let retryable = map_baidu_error("52002", ""); assert_eq!(retryable.code(), "provider"); assert!(retryable.is_retryable()); assert!(retryable.to_string().contains("百度翻译错误码 52002"));
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/api/trans/vip/translate")).and(header("content-type", "application/x-www-form-urlencoded")).respond_with(ResponseTemplate::new(200).set_body_json(json!({"from": "en", "to": "zh", "trans_result": [{ "src": "hello world", "dst": "你好世界" }]}))).mount(&server).await;
        let p = BaiduTranslator::with_endpoint(client(), format!("{}/api/trans/vip/translate", server.uri()), "app-1", "secret-1");
        let out = p.translate(req("hello world", "en", "zh-CN")).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref(), out.provider.as_deref(), p.name()), ("你好世界", Some("en"), Some("baidu"), "baidu"));
        let fields = form_fields(&server.received_requests().await.unwrap()[0].body);
        assert_eq!((fields.get("appid").map(String::as_str), fields.get("q").map(String::as_str), fields.get("from").map(String::as_str), fields.get("to").map(String::as_str)), (Some("app-1"), Some("hello%20world"), Some("en"), Some("zh")));
        let salt = fields.get("salt").unwrap(); let expected = format!("{:x}", md5::compute(format!("app-1hello world{salt}secret-1"))); assert_eq!(fields.get("sign"), Some(&expected));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "trans_result": [] }))).mount(&server).await;
        let err = BaiduTranslator::with_endpoint(client(), server.uri(), "app", "secret").translate(hello_req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "baidu" && !retryable));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "error_code": "54003", "error_msg": "denied" }))).mount(&server).await;
        let err = BaiduTranslator::with_endpoint(client(), server.uri(), "app", "secret").translate(hello_req()).await.unwrap_err();
        assert_eq!(err.code(), "provider.rate_limited"); assert!(err.to_string().contains("denied"));
    }
}
