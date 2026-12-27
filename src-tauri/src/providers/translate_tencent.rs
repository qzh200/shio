//! 腾讯云机器翻译 TMT `TextTranslate`（TC3-HMAC-SHA256 签名）。
use crate::domain::error::{AppError, AppResult};
use crate::providers::{
    coded_error, provider_error, retryable_provider_error, send_json, sha256_hex, unexpected_response, TranslateOutput, TranslateProvider, TranslateRequest,
};
use async_trait::async_trait;
use hmac::{Hmac, Mac};
use serde_json::json;
use sha2::Sha256;

const PROVIDER_NAME: &str = "tencent";
const DEFAULT_ENDPOINT: &str = "https://tmt.tencentcloudapi.com";
const SERVICE: &str = "tmt";
const ACTION: &str = "TextTranslate";
const VERSION: &str = "2018-03-21";
const CONTENT_TYPE: &str = "application/json; charset=utf-8";

/// 应用规范语言代码 → 腾讯云 TMT 语言代码。
pub fn tencent_code(code: &str) -> &str {
    match code {
        "zh-CN" => "zh",
        "ja" => "jp",
        "ko" => "kr",
        other => other,
    }
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC 接受任意长度密钥");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn split_endpoint(endpoint: &str) -> (String, String) {
    let without_scheme = endpoint.split_once("://").map(|(_, rest)| rest).unwrap_or(endpoint);
    match without_scheme.split_once('/') {
        Some((host, path)) => (host.to_string(), format!("/{}", path.trim_end_matches('/'))),
        None => (without_scheme.to_string(), "/".to_string()),
    }
}

fn tc3_authorization(
    secret_id: &str,
    secret_key: &str,
    host: &str,
    path: &str,
    payload_hash: &str,
    timestamp: i64,
    date: &str,
) -> String {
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
    if lower.starts_with("authfailure") || lower.starts_with("unauthorizedoperation") || lower.contains("usernotregistered") {
        coded_error("provider.auth", detail)
    } else if lower.contains("requestlimit") || lower.contains("limitexceeded") || lower.contains("throttl") {
        coded_error("provider.rate_limited", detail)
    } else if lower.contains("serviceisolate") || lower.contains("nofreeamount") {
        coded_error("provider.quota", detail)
    } else if lower.starts_with("internalerror") {
        retryable_provider_error(PROVIDER_NAME, detail)
    } else {
        provider_error(PROVIDER_NAME, detail)
    }
}

#[derive(Clone)]
pub struct TencentTranslator {
    client: reqwest::Client,
    endpoint: String,
    secret_id: String,
    secret_key: String,
    region: String,
    project_id: String,
}

impl TencentTranslator {
    pub fn new(
        client: reqwest::Client,
        secret_id: impl Into<String>,
        secret_key: impl Into<String>,
        region: impl Into<String>,
        project_id: impl Into<String>,
    ) -> Self {
        Self::with_endpoint(client, DEFAULT_ENDPOINT, secret_id, secret_key, region, project_id)
    }

    pub fn with_endpoint(
        client: reqwest::Client,
        endpoint: impl Into<String>,
        secret_id: impl Into<String>,
        secret_key: impl Into<String>,
        region: impl Into<String>,
        project_id: impl Into<String>,
    ) -> Self {
        Self {
            client,
            endpoint: endpoint.into().trim_end_matches('/').to_string(),
            secret_id: secret_id.into(),
            secret_key: secret_key.into(),
            region: region.into(),
            project_id: project_id.into(),
        }
    }
}

#[async_trait]
impl TranslateProvider for TencentTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }

    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let (host, path) = split_endpoint(&self.endpoint);
        let now = chrono::Utc::now();
        let timestamp = now.timestamp();
        let date = now.format("%Y-%m-%d").to_string();
        let project_id = self.project_id.trim().parse::<i64>().unwrap_or(0);
        let payload = json!({
            "SourceText": req.text,
            "Source": tencent_code(&req.source),
            "Target": tencent_code(&req.target),
            "ProjectId": project_id,
        })
        .to_string();
        let payload_hash = sha256_hex(payload.as_bytes());
        let authorization = tc3_authorization(&self.secret_id, &self.secret_key, &host, &path, &payload_hash, timestamp, &date);
        let region = if self.region.trim().is_empty() { "ap-guangzhou" } else { self.region.trim() };
        let builder = self
            .client
            .post(&self.endpoint)
            .header(reqwest::header::HOST, &host)
            .header(reqwest::header::CONTENT_TYPE, CONTENT_TYPE)
            .header("X-TC-Action", ACTION)
            .header("X-TC-Version", VERSION)
            .header("X-TC-Region", region)
            .header("X-TC-Timestamp", timestamp.to_string())
            .header(reqwest::header::AUTHORIZATION, authorization)
            .body(payload);
        let value = send_json(PROVIDER_NAME, builder).await?;
        if let Some(error) = value.pointer("/Response/Error") {
            let code = error.get("Code").and_then(|v| v.as_str()).unwrap_or("");
            let msg = error.get("Message").and_then(|v| v.as_str()).unwrap_or("");
            return Err(map_tencent_error(code, msg));
        }
        let text = value
            .pointer("/Response/TargetText")
            .and_then(|v| v.as_str())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 Response.TargetText"))?;
        let detected_source = value.pointer("/Response/Source").and_then(|v| v.as_str()).map(str::to_string);
        Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::ProxySettings;
    use crate::providers::{http_client, TranslateRequest};
    use serde_json::json;
    use wiremock::matchers::{body_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client() -> reqwest::Client {
        http_client(&ProxySettings::default()).unwrap()
    }

    fn req(source: &str, target: &str) -> TranslateRequest {
        TranslateRequest { text: "hello world".into(), source: source.into(), target: target.into(), context: Vec::new() }
    }

    #[test]
    fn tencent_language_mapping() {
        assert_eq!(tencent_code("zh-CN"), "zh");
        assert_eq!(tencent_code("zh-TW"), "zh-TW");
        assert_eq!(tencent_code("ja"), "jp");
        assert_eq!(tencent_code("ko"), "kr");
        assert_eq!(tencent_code("en"), "en");
        assert_eq!(tencent_code("auto"), "auto");
    }

    #[test]
    fn split_endpoint_handles_default_and_local_urls() {
        assert_eq!(split_endpoint("https://tmt.tencentcloudapi.com"), ("tmt.tencentcloudapi.com".into(), "/".into()));
        assert_eq!(split_endpoint("http://127.0.0.1:8080"), ("127.0.0.1:8080".into(), "/".into()));
        assert_eq!(split_endpoint("https://example.com/api/v1"), ("example.com".into(), "/api/v1".into()));
    }

    #[tokio::test]
    async fn tencent_signs_tc3_request_and_parses_translation() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/"))
            .and(header("X-TC-Action", "TextTranslate"))
            .and(header("X-TC-Version", "2018-03-21"))
            .and(header("X-TC-Region", "ap-guangzhou"))
            .and(body_json(json!({ "SourceText": "hello world", "Source": "en", "Target": "zh", "ProjectId": 0 })))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "Response": { "TargetText": "你好世界", "Source": "en", "Target": "zh", "RequestId": "req-1" }
            })))
            .mount(&server)
            .await;
        let p = TencentTranslator::with_endpoint(client(), server.uri(), "AKIDtest", "secret-key", "ap-guangzhou", "0");
        let out = p.translate(req("en", "zh-CN")).await.unwrap();
        assert_eq!(out.text, "你好世界");
        assert_eq!(out.detected_source.as_deref(), Some("en"));
        assert_eq!(out.provider.as_deref(), Some("tencent"));
        assert_eq!(p.name(), "tencent");

        let requests = server.received_requests().await.unwrap();
        let request = &requests[0];
        let timestamp: i64 = request.headers.get("x-tc-timestamp").unwrap().to_str().unwrap().parse().unwrap();
        let date = chrono::DateTime::from_timestamp(timestamp, 0).unwrap().format("%Y-%m-%d").to_string();
        let host = server.uri().trim_start_matches("http://").to_string();
        let payload_hash = sha256_hex(&request.body);
        let expected = tc3_authorization("AKIDtest", "secret-key", &host, "/", &payload_hash, timestamp, &date);
        assert_eq!(request.headers.get("authorization").unwrap().to_str().unwrap(), expected);
    }

    #[tokio::test]
    async fn tencent_rejects_malformed_response() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "Response": { "RequestId": "r" } })))
            .mount(&server)
            .await;
        let p = TencentTranslator::with_endpoint(client(), server.uri(), "id", "key", "ap-guangzhou", "0");
        let err = p.translate(req("auto", "zh-CN")).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "tencent" && !retryable));
    }

    #[tokio::test]
    async fn tencent_classifies_api_errors() {
        for (code, expected) in [
            ("AuthFailure.SignatureFailure", "provider.auth"),
            ("UnauthorizedOperation", "provider.auth"),
            ("RequestLimitExceeded", "provider.rate_limited"),
            ("FailedOperation.ServiceIsolate", "provider.quota"),
            ("InvalidParameter", "provider"),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "Response": { "Error": { "Code": code, "Message": "bad" }, "RequestId": "r" }
                })))
                .mount(&server)
                .await;
            let p = TencentTranslator::with_endpoint(client(), server.uri(), "id", "key", "ap-guangzhou", "0");
            let err = p.translate(req("auto", "zh-CN")).await.unwrap_err();
            assert_eq!(err.code(), expected, "code={code}");
        }
    }
}
