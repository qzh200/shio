//! 火山引擎机器翻译 `TranslateText`（`2020-06-01`，AWS SigV4 风格 HMAC-SHA256 签名）。
use crate::domain::error::{AppError, AppResult};
use crate::providers::{
    coded_error, hmac_sha256, provider_error, retryable_provider_error, send_json, sha256_hex, split_endpoint, unexpected_response,
    TranslateOutput, TranslateProvider, TranslateRequest,
};
use async_trait::async_trait;
use serde_json::json;
const PROVIDER_NAME: &str = "volcengine";
const DEFAULT_ENDPOINT: &str = "https://open.volcengineapi.com";
const SERVICE: &str = "translate";
const REGION: &str = "cn-north-1";
const ACTION: &str = "TranslateText";
const VERSION: &str = "2020-06-01";
const CONTENT_TYPE: &str = "application/json; charset=utf-8";
fn query_string() -> String { format!("Action={ACTION}&Version={VERSION}") }
/// 应用规范语言代码 → 火山翻译语言代码。
pub fn volcengine_code(code: &str) -> &str { match code { "zh-CN" => "zh", "zh-TW" => "zh-Hant", other => other } }
fn sigv4_authorization(access_key: &str, secret_key: &str, host: &str, path: &str, payload_hash: &str, x_date: &str, date: &str) -> String {
    let canonical_headers = format!("content-type:{CONTENT_TYPE}\nhost:{host}\nx-content-sha256:{payload_hash}\nx-date:{x_date}\n");
    let signed_headers = "content-type;host;x-content-sha256;x-date";
    let canonical_request = format!("POST\n{path}\n{}\n{canonical_headers}\n{signed_headers}\n{payload_hash}", query_string());
    let credential_scope = format!("{date}/{REGION}/{SERVICE}/request");
    let string_to_sign = format!("HMAC-SHA256\n{x_date}\n{credential_scope}\n{}", sha256_hex(canonical_request.as_bytes()));
    let k_date = hmac_sha256(secret_key.as_bytes(), date.as_bytes());
    let k_region = hmac_sha256(&k_date, REGION.as_bytes());
    let k_service = hmac_sha256(&k_region, SERVICE.as_bytes());
    let k_signing = hmac_sha256(&k_service, b"request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));
    format!("HMAC-SHA256 Credential={access_key}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}")
}
fn map_volcengine_error(code: &str, msg: &str) -> AppError {
    let detail = format!("火山翻译错误 {code}：{msg}");
    let lower = code.to_ascii_lowercase();
    if lower.contains("unauthorized") || lower.contains("accessdenied") || lower.contains("invalidaccesskey") || lower.contains("signature") || lower.contains("credential") { coded_error("provider.auth", detail) }
    else if lower.contains("ratelimit") || lower.contains("requestlimit") || lower.contains("throttl") { coded_error("provider.rate_limited", detail) }
    else if lower.contains("quota") || lower.contains("overdue") || lower.contains("balance") { coded_error("provider.quota", detail) }
    else if lower.contains("internalerror") || lower.contains("serviceunavailable") || lower.contains("systemerror") { retryable_provider_error(PROVIDER_NAME, detail) }
    else { provider_error(PROVIDER_NAME, detail) }
}
#[derive(Clone)]
pub struct VolcengineTranslator { client: reqwest::Client, endpoint: String, access_key: String, secret_key: String }
impl VolcengineTranslator {
    pub fn new(client: reqwest::Client, access_key: impl Into<String>, secret_key: impl Into<String>) -> Self { Self::with_endpoint(client, DEFAULT_ENDPOINT, access_key, secret_key) }
    pub fn with_endpoint(client: reqwest::Client, endpoint: impl Into<String>, access_key: impl Into<String>, secret_key: impl Into<String>) -> Self {
        Self { client, endpoint: endpoint.into().trim_end_matches('/').to_string(), access_key: access_key.into(), secret_key: secret_key.into() }
    }
}
#[async_trait]
impl TranslateProvider for VolcengineTranslator {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let (host, path) = split_endpoint(&self.endpoint);
        let now = chrono::Utc::now();
        let (x_date, date) = (now.format("%Y%m%dT%H%M%SZ").to_string(), now.format("%Y%m%d").to_string());
        let payload = json!({ "SourceLanguage": volcengine_code(&req.source), "TargetLanguage": volcengine_code(&req.target), "Text": req.text }).to_string();
        let payload_hash = sha256_hex(payload.as_bytes());
        let authorization = sigv4_authorization(&self.access_key, &self.secret_key, &host, &path, &payload_hash, &x_date, &date);
        let builder = self.client.post(format!("{}/?{}", self.endpoint, query_string())).header(reqwest::header::HOST, &host)
            .header(reqwest::header::CONTENT_TYPE, CONTENT_TYPE).header("X-Date", &x_date).header("X-Content-Sha256", &payload_hash)
            .header(reqwest::header::AUTHORIZATION, authorization).body(payload);
        let value = send_json(PROVIDER_NAME, builder).await?;
        if let Some(error) = value.pointer("/ResponseMetadata/Error") {
            let code = error.get("Code").and_then(|v| v.as_str()).unwrap_or("");
            let msg = error.get("Message").and_then(|v| v.as_str()).unwrap_or("");
            return Err(map_volcengine_error(code, msg));
        }
        let list = value.get("TranslationList").or_else(|| value.pointer("/Result/TranslationList"));
        let first = list.and_then(|items| items.get(0)).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 TranslationList"))?;
        let text = first.get("Translation").and_then(|v| v.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 TranslationList[0].Translation"))?;
        let detected_source = first.get("DetectedSourceLanguage").and_then(|v| v.as_str()).map(str::to_string);
        Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::test_support::*;
    #[tokio::test]
    async fn volcengine_mapping_errors_and_signed_request() {
        assert_eq!((volcengine_code("zh-CN"), volcengine_code("zh-TW"), volcengine_code("en"), volcengine_code("ja"), volcengine_code("auto")), ("zh", "zh-Hant", "en", "ja", "auto"));
        for (code, expected) in [("UnauthorizedOperation", "provider.auth"), ("SignatureDoesNotMatch", "provider.auth"), ("RateLimitExceeded", "provider.rate_limited"), ("QuotaExceeded", "provider.quota"), ("InvalidParameter", "provider")] { assert_eq!(map_volcengine_error(code, "bad").code(), expected, "code={code}"); }
        let retryable = map_volcengine_error("InternalError", "oops"); assert_eq!(retryable.code(), "provider"); assert!(retryable.is_retryable());
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/")).and(query_param("Action", "TranslateText")).and(query_param("Version", "2020-06-01")).and(body_json(json!({ "SourceLanguage": "en", "TargetLanguage": "zh", "Text": "hello world" }))).respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "ResponseMetadata": { "RequestId": "req-1", "Action": ACTION, "Version": VERSION },
            "TranslationList": [{ "Translation": "你好世界", "DetectedSourceLanguage": "en", "SourceLanguage": "en", "TargetLanguage": "zh" }]
        }))).mount(&server).await;
        let p = VolcengineTranslator::with_endpoint(client(), server.uri(), "AKtest", "secret-key");
        let out = p.translate(req("hello world", "en", "zh-CN")).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref(), out.provider.as_deref(), p.name()), ("你好世界", Some("en"), Some("volcengine"), "volcengine"));
        let request = &server.received_requests().await.unwrap()[0];
        let x_date = request.headers.get("x-date").unwrap().to_str().unwrap(); let host = server.uri().trim_start_matches("http://").to_string();
        assert_eq!(request.headers.get("authorization").unwrap().to_str().unwrap(), sigv4_authorization("AKtest", "secret-key", &host, "/", &sha256_hex(&request.body), x_date, &x_date[..8]));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "Result": { "TranslationList": [{ "Translation": "你好" }] } }))).mount(&server).await;
        let out = VolcengineTranslator::with_endpoint(client(), server.uri(), "AK", "SK").translate(hello_req()).await.unwrap(); assert_eq!((out.text.as_str(), out.detected_source), ("你好", None));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "TranslationList": [] }))).mount(&server).await;
        let err = VolcengineTranslator::with_endpoint(client(), server.uri(), "AK", "SK").translate(hello_req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "volcengine" && !retryable));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({"ResponseMetadata": { "Error": { "Code": "QuotaExceeded", "Message": "bad" } }}))).mount(&server).await;
        let err = VolcengineTranslator::with_endpoint(client(), server.uri(), "AK", "SK").translate(hello_req()).await.unwrap_err(); assert_eq!(err.code(), "provider.quota");
    }
}
