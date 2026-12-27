//! 腾讯云机器翻译 TMT `TextTranslate`（TC3-HMAC-SHA256 签名）。
use crate::domain::error::{AppError, AppResult};
use crate::providers::{
    coded_error, hmac_sha256, provider_error, retryable_provider_error, send_json, sha256_hex, split_endpoint, unexpected_response,
    TranslateOutput, TranslateProvider, TranslateRequest,
};
use async_trait::async_trait;
use serde_json::json;
const PROVIDER_NAME: &str = "tencent";
const DEFAULT_ENDPOINT: &str = "https://tmt.tencentcloudapi.com";
const SERVICE: &str = "tmt";
const ACTION: &str = "TextTranslate";
const VERSION: &str = "2018-03-21";
const CONTENT_TYPE: &str = "application/json; charset=utf-8";
/// 应用规范语言代码 → 腾讯云 TMT 语言代码。
pub fn tencent_code(code: &str) -> &str { match code { "zh-CN" => "zh", "ja" => "jp", "ko" => "kr", other => other } }
fn tc3_authorization(secret_id: &str, secret_key: &str, host: &str, path: &str, payload_hash: &str, timestamp: i64, date: &str) -> String {
    let canonical_headers = format!("content-type:{CONTENT_TYPE}\nhost:{host}\nx-tc-action:{}\n", ACTION.to_ascii_lowercase());
    let signed_headers = "content-type;host;x-tc-action";
    let canonical_request = format!("POST\n{path}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}");
    let credential_scope = format!("{date}/{SERVICE}/tc3_request");
    let string_to_sign = format!("TC3-HMAC-SHA256\n{timestamp}\n{credential_scope}\n{}", sha256_hex(canonical_request.as_bytes()));
    let secret_date = hmac_sha256(format!("TC3{secret_key}").as_bytes(), date.as_bytes());
    let secret_service = hmac_sha256(&secret_date, SERVICE.as_bytes());
    let secret_signing = hmac_sha256(&secret_service, b"tc3_request");
    let signature = hex::encode(hmac_sha256(&secret_signing, string_to_sign.as_bytes()));
    format!("TC3-HMAC-SHA256 Credential={secret_id}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}")
}
fn map_tencent_error(code: &str, msg: &str) -> AppError {
    let detail = format!("腾讯翻译错误 {code}：{msg}");
    let lower = code.to_ascii_lowercase();
    if lower.starts_with("authfailure") || lower.starts_with("unauthorizedoperation") || lower.contains("usernotregistered") { coded_error("provider.auth", detail) }
    else if lower.contains("requestlimit") || lower.contains("limitexceeded") || lower.contains("throttl") { coded_error("provider.rate_limited", detail) }
    else if lower.contains("serviceisolate") || lower.contains("nofreeamount") { coded_error("provider.quota", detail) }
    else if lower.starts_with("internalerror") { retryable_provider_error(PROVIDER_NAME, detail) }
    else { provider_error(PROVIDER_NAME, detail) }
}
#[derive(Clone)]
pub struct TencentTranslator { client: reqwest::Client, endpoint: String, secret_id: String, secret_key: String, region: String, project_id: String }
impl TencentTranslator {
    pub fn new(client: reqwest::Client, secret_id: impl Into<String>, secret_key: impl Into<String>, region: impl Into<String>, project_id: impl Into<String>) -> Self {
        Self::with_endpoint(client, DEFAULT_ENDPOINT, secret_id, secret_key, region, project_id)
    }
    pub fn with_endpoint(client: reqwest::Client, endpoint: impl Into<String>, secret_id: impl Into<String>, secret_key: impl Into<String>, region: impl Into<String>, project_id: impl Into<String>) -> Self {
        Self { client, endpoint: endpoint.into().trim_end_matches('/').to_string(), secret_id: secret_id.into(), secret_key: secret_key.into(), region: region.into(), project_id: project_id.into() }
    }
}
#[async_trait]
impl TranslateProvider for TencentTranslator {
    fn name(&self) -> &'static str { PROVIDER_NAME }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let (host, path) = split_endpoint(&self.endpoint);
        let now = chrono::Utc::now();
        let (timestamp, date) = (now.timestamp(), now.format("%Y-%m-%d").to_string());
        let project_id = self.project_id.trim().parse::<i64>().unwrap_or(0);
        let payload = json!({ "SourceText": req.text, "Source": tencent_code(&req.source), "Target": tencent_code(&req.target), "ProjectId": project_id }).to_string();
        let payload_hash = sha256_hex(payload.as_bytes());
        let authorization = tc3_authorization(&self.secret_id, &self.secret_key, &host, &path, &payload_hash, timestamp, &date);
        let region = if self.region.trim().is_empty() { "ap-guangzhou" } else { self.region.trim() };
        let builder = self.client.post(&self.endpoint).header(reqwest::header::HOST, &host).header(reqwest::header::CONTENT_TYPE, CONTENT_TYPE)
            .header("X-TC-Action", ACTION).header("X-TC-Version", VERSION).header("X-TC-Region", region)
            .header("X-TC-Timestamp", timestamp.to_string()).header(reqwest::header::AUTHORIZATION, authorization).body(payload);
        let value = send_json(PROVIDER_NAME, builder).await?;
        if let Some(error) = value.pointer("/Response/Error") {
            let code = error.get("Code").and_then(|v| v.as_str()).unwrap_or("");
            let msg = error.get("Message").and_then(|v| v.as_str()).unwrap_or("");
            return Err(map_tencent_error(code, msg));
        }
        let text = value.pointer("/Response/TargetText").and_then(|v| v.as_str()).ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 Response.TargetText"))?;
        let detected_source = value.pointer("/Response/Source").and_then(|v| v.as_str()).map(str::to_string);
        Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::test_support::*;
    #[tokio::test]
    async fn tencent_mapping_errors_and_signed_request() {
        assert_eq!((tencent_code("zh-CN"), tencent_code("zh-TW"), tencent_code("ja"), tencent_code("ko"), tencent_code("en"), tencent_code("auto")), ("zh", "zh-TW", "jp", "kr", "en", "auto"));
        for (code, expected) in [("AuthFailure.SignatureFailure", "provider.auth"), ("UnauthorizedOperation", "provider.auth"), ("RequestLimitExceeded", "provider.rate_limited"), ("FailedOperation.ServiceIsolate", "provider.quota"), ("InvalidParameter", "provider")] { assert_eq!(map_tencent_error(code, "bad").code(), expected, "code={code}"); }
        let retryable = map_tencent_error("InternalError", "oops"); assert_eq!(retryable.code(), "provider"); assert!(retryable.is_retryable());
        let server = MockServer::start().await;
        Mock::given(method("POST")).and(path("/")).and(header("X-TC-Action", "TextTranslate")).and(header("X-TC-Version", "2018-03-21")).and(header("X-TC-Region", "ap-guangzhou")).and(body_json(json!({ "SourceText": "hello world", "Source": "en", "Target": "zh", "ProjectId": 0 }))).respond_with(ResponseTemplate::new(200).set_body_json(json!({"Response": { "TargetText": "你好世界", "Source": "en", "Target": "zh", "RequestId": "req-1" }}))).mount(&server).await;
        let p = TencentTranslator::with_endpoint(client(), server.uri(), "AKIDtest", "secret-key", "ap-guangzhou", "0");
        let out = p.translate(req("hello world", "en", "zh-CN")).await.unwrap();
        assert_eq!((out.text.as_str(), out.detected_source.as_deref(), out.provider.as_deref(), p.name()), ("你好世界", Some("en"), Some("tencent"), "tencent"));
        let request = &server.received_requests().await.unwrap()[0];
        let timestamp: i64 = request.headers.get("x-tc-timestamp").unwrap().to_str().unwrap().parse().unwrap();
        let date = chrono::DateTime::from_timestamp(timestamp, 0).unwrap().format("%Y-%m-%d").to_string();
        let host = server.uri().trim_start_matches("http://").to_string();
        assert_eq!(request.headers.get("authorization").unwrap().to_str().unwrap(), tc3_authorization("AKIDtest", "secret-key", &host, "/", &sha256_hex(&request.body), timestamp, &date));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "Response": { "RequestId": "r" } }))).mount(&server).await;
        let err = TencentTranslator::with_endpoint(client(), server.uri(), "id", "key", "ap-guangzhou", "0").translate(hello_req()).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "tencent" && !retryable));
        let server = MockServer::start().await; Mock::given(method("POST")).respond_with(ResponseTemplate::new(200).set_body_json(json!({"Response": { "Error": { "Code": "RequestLimitExceeded", "Message": "bad" }, "RequestId": "r" }}))).mount(&server).await;
        let err = TencentTranslator::with_endpoint(client(), server.uri(), "id", "key", "ap-guangzhou", "0").translate(hello_req()).await.unwrap_err();
        assert_eq!(err.code(), "provider.rate_limited");
    }
}
