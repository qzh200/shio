//! 百度翻译通用文本翻译 API（`https://fanyi-api.baidu.com/api/trans/vip/translate`）。
use crate::domain::error::{AppError, AppResult};
use crate::providers::{
    coded_error, form_encode, provider_error, retryable_provider_error, send_json, unexpected_response, TranslateOutput, TranslateProvider,
    TranslateRequest,
};
use async_trait::async_trait;

const PROVIDER_NAME: &str = "baidu";
const DEFAULT_ENDPOINT: &str = "https://fanyi-api.baidu.com/api/trans/vip/translate";

/// 应用规范语言代码 → 百度翻译语言代码。
pub fn baidu_code(code: &str) -> &str {
    match code {
        "zh-CN" => "zh",
        "zh-TW" => "cht",
        "en" => "en",
        "ja" => "jp",
        "ko" => "kor",
        "fr" => "fra",
        "de" => "de",
        "es" => "spa",
        "ru" => "ru",
        "pt" => "pt",
        "it" => "it",
        "ar" => "ara",
        "th" => "th",
        "vi" => "vie",
        "id" => "id",
        "hi" => "hi",
        "tr" => "tr",
        "nl" => "nl",
        "pl" => "pl",
        "uk" => "uk",
        other => other,
    }
}

fn map_baidu_error(code: &str, msg: &str) -> AppError {
    let detail = if msg.trim().is_empty() {
        format!("百度翻译错误码 {code}")
    } else {
        format!("百度翻译错误码 {code}：{msg}")
    };
    match code {
        "52001" => coded_error("provider.timeout", detail),
        "52002" => retryable_provider_error(PROVIDER_NAME, detail),
        "52003" | "54001" | "58000" => coded_error("provider.auth", detail),
        "54003" | "54005" => coded_error("provider.rate_limited", detail),
        "54004" => coded_error("provider.quota", detail),
        _ => provider_error(PROVIDER_NAME, detail),
    }
}

#[derive(Clone)]
pub struct BaiduTranslator {
    client: reqwest::Client,
    endpoint: String,
    app_id: String,
    secret_key: String,
}

impl BaiduTranslator {
    pub fn new(client: reqwest::Client, app_id: impl Into<String>, secret_key: impl Into<String>) -> Self {
        Self::with_endpoint(client, DEFAULT_ENDPOINT, app_id, secret_key)
    }

    pub fn with_endpoint(
        client: reqwest::Client,
        endpoint: impl Into<String>,
        app_id: impl Into<String>,
        secret_key: impl Into<String>,
    ) -> Self {
        Self { client, endpoint: endpoint.into(), app_id: app_id.into(), secret_key: secret_key.into() }
    }
}

#[async_trait]
impl TranslateProvider for BaiduTranslator {
    fn name(&self) -> &'static str {
        PROVIDER_NAME
    }

    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let salt = format!("{:016x}", rand::random::<u64>());
        let sign = format!("{:x}", md5::compute(format!("{}{}{}{}", self.app_id, req.text, salt, self.secret_key)));
        let fields = [
            ("appid", self.app_id.as_str()),
            ("q", req.text.as_str()),
            ("from", baidu_code(&req.source)),
            ("to", baidu_code(&req.target)),
            ("salt", salt.as_str()),
            ("sign", sign.as_str()),
        ];
        let body = fields.iter().map(|(key, value)| format!("{key}={}", form_encode(value))).collect::<Vec<_>>().join("&");
        let builder = self
            .client
            .post(&self.endpoint)
            .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(body);
        let value = send_json(PROVIDER_NAME, builder).await?;
        if let Some(code) = value.get("error_code").and_then(|v| v.as_str()) {
            let msg = value.get("error_msg").and_then(|v| v.as_str()).unwrap_or("");
            return Err(map_baidu_error(code, msg));
        }
        let text = value
            .pointer("/trans_result/0/dst")
            .and_then(|v| v.as_str())
            .ok_or_else(|| unexpected_response(PROVIDER_NAME, "缺少 trans_result[0].dst"))?;
        let detected_source = value.get("from").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()).map(str::to_string);
        Ok(TranslateOutput::new(text, detected_source, PROVIDER_NAME))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::ProxySettings;
    use crate::providers::{http_client, TranslateRequest};
    use serde_json::json;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client() -> reqwest::Client {
        http_client(&ProxySettings::default()).unwrap()
    }

    fn req(source: &str, target: &str) -> TranslateRequest {
        TranslateRequest { text: "hello world".into(), source: source.into(), target: target.into(), context: Vec::new() }
    }

    #[test]
    fn baidu_language_mapping() {
        assert_eq!(baidu_code("zh-CN"), "zh");
        assert_eq!(baidu_code("zh-TW"), "cht");
        assert_eq!(baidu_code("ja"), "jp");
        assert_eq!(baidu_code("ko"), "kor");
        assert_eq!(baidu_code("fr"), "fra");
        assert_eq!(baidu_code("es"), "spa");
        assert_eq!(baidu_code("vi"), "vie");
        assert_eq!(baidu_code("ar"), "ara");
        assert_eq!(baidu_code("en"), "en");
        assert_eq!(baidu_code("auto"), "auto");
    }

    #[tokio::test]
    async fn baidu_signs_form_and_parses_translation() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/trans/vip/translate"))
            .and(header("content-type", "application/x-www-form-urlencoded"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "from": "en",
                "to": "zh",
                "trans_result": [{ "src": "hello world", "dst": "你好世界" }]
            })))
            .mount(&server)
            .await;
        let p = BaiduTranslator::with_endpoint(client(), format!("{}/api/trans/vip/translate", server.uri()), "app-1", "secret-1");
        let out = p.translate(req("en", "zh-CN")).await.unwrap();
        assert_eq!(out.text, "你好世界");
        assert_eq!(out.detected_source.as_deref(), Some("en"));
        assert_eq!(out.provider.as_deref(), Some("baidu"));
        assert_eq!(p.name(), "baidu");

        let requests = server.received_requests().await.unwrap();
        let body = String::from_utf8(requests[0].body.clone()).unwrap();
        let fields: std::collections::HashMap<&str, &str> = body.split('&').filter_map(|pair| pair.split_once('=')).collect();
        assert_eq!(fields.get("appid"), Some(&"app-1"));
        assert_eq!(fields.get("q"), Some(&"hello%20world"));
        assert_eq!(fields.get("from"), Some(&"en"));
        assert_eq!(fields.get("to"), Some(&"zh"));
        let salt = fields.get("salt").copied().unwrap();
        let expected = format!("{:x}", md5::compute(format!("app-1hello world{salt}secret-1")));
        assert_eq!(fields.get("sign"), Some(&expected.as_str()));
    }

    #[tokio::test]
    async fn baidu_rejects_malformed_response() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "trans_result": [] })))
            .mount(&server)
            .await;
        let p = BaiduTranslator::with_endpoint(client(), server.uri(), "app", "secret");
        let err = p.translate(req("auto", "zh-CN")).await.unwrap_err();
        assert!(matches!(&err, AppError::Provider { provider, retryable, .. } if provider == "baidu" && !retryable));
    }

    #[tokio::test]
    async fn baidu_classifies_error_codes() {
        for (code, expected) in [
            ("54003", "provider.rate_limited"),
            ("54005", "provider.rate_limited"),
            ("52003", "provider.auth"),
            ("54001", "provider.auth"),
            ("54004", "provider.quota"),
            ("52001", "provider.timeout"),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "error_code": code, "error_msg": "denied" })))
                .mount(&server)
                .await;
            let p = BaiduTranslator::with_endpoint(client(), server.uri(), "app", "secret");
            let err = p.translate(req("auto", "zh-CN")).await.unwrap_err();
            assert_eq!(err.code(), expected, "error_code={code}");
        }
    }
}
