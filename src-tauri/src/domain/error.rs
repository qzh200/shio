//! 统一错误类型：所有层返回 `AppError`，前端收到 `{ kind, message }`。
use serde::ser::{Serialize, SerializeStruct, Serializer};
pub type AppResult<T> = Result<T, AppError>;
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("参数校验失败：{0}")] Validation(String),
    #[error("配置错误：{0}")] Config(String),
    #[error("存储错误：{0}")] Storage(String),
    #[error("音频错误：{0}")] Audio(String),
    #[error("服务商 {provider} 错误：{message}")] Provider { provider: String, message: String, retryable: bool },
    #[error("IO 错误：{0}")] Io(String),
    #[error("未找到：{0}")] NotFound(String),
    #[error("{message}")] Coded { code: String, message: String },
}
impl AppError {
    pub fn coded(code: impl Into<String>, message: impl Into<String>) -> Self { Self::Coded { code: code.into(), message: message.into() } }
    fn kind(&self) -> &'static str {
        match self {
            Self::Validation(_) => "validation", Self::Config(_) => "config", Self::Storage(_) => "storage", Self::Audio(_) => "audio",
            Self::Provider { .. } => "provider", Self::Io(_) => "io", Self::NotFound(_) => "not_found", Self::Coded { .. } => "error",
        }
    }
    pub fn code(&self) -> String {
        match self { Self::Coded { code, .. } => code.clone(), other => other.kind().to_string() }
    }
    pub fn is_retryable(&self) -> bool { matches!(self, Self::Provider { retryable: true, .. }) }
    fn message(&self) -> String {
        match self {
            Self::Provider { message, .. } | Self::Coded { message, .. } => message.clone(),
            Self::Validation(m) | Self::Config(m) | Self::Storage(m) | Self::Audio(m) | Self::Io(m) | Self::NotFound(m) => m.clone(),
        }
    }
}
impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut state = serializer.serialize_struct("AppError", 3)?;
        state.serialize_field("kind", self.kind())?;
        state.serialize_field("code", &self.code())?;
        state.serialize_field("message", &self.message())?;
        state.end()
    }
}
impl From<std::io::Error> for AppError { fn from(err: std::io::Error) -> Self { Self::Io(err.to_string()) } }
impl From<rusqlite::Error> for AppError { fn from(err: rusqlite::Error) -> Self { Self::Storage(err.to_string()) } }
impl From<serde_json::Error> for AppError { fn from(err: serde_json::Error) -> Self { Self::Config(err.to_string()) } }
impl From<reqwest::Error> for AppError { fn from(err: reqwest::Error) -> Self { Self::Io(format!("网络请求失败：{err}")) } }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn serializes_kind_code_message_and_retryable_rules() { let value = serde_json::to_value(AppError::Validation("语言无效".into())).unwrap(); assert_eq!((value["kind"].as_str(), value["code"].as_str(), value["message"].as_str()), (Some("validation"), Some("validation"), Some("语言无效")));
        let coded = serde_json::to_value(AppError::coded("provider.rate_limited", "请求过于频繁")).unwrap(); assert_eq!((coded["kind"].as_str(), coded["code"].as_str(), coded["message"].as_str()), (Some("error"), Some("provider.rate_limited"), Some("请求过于频繁")));
        let provider = AppError::Provider { provider: "google".into(), message: "HTTP 500".into(), retryable: true }; let pv = serde_json::to_value(&provider).unwrap(); assert_eq!((pv["kind"].as_str(), pv["message"].as_str()), (Some("provider"), Some("HTTP 500"))); assert!(provider.is_retryable() && provider.to_string() == "服务商 google 错误：HTTP 500" && !AppError::Provider { provider: "google".into(), message: "HTTP 400".into(), retryable: false }.is_retryable());
        for (err, kind) in [(AppError::Config("x".into()), "config"), (AppError::Storage("x".into()), "storage"), (AppError::Audio("x".into()), "audio"), (AppError::Io("x".into()), "io"), (AppError::NotFound("x".into()), "not_found")] { assert!(serde_json::to_value(&err).unwrap()["kind"] == kind && !err.is_retryable()); }
        assert_eq!(AppError::NotFound("会话不存在：1".into()).to_string(), "未找到：会话不存在：1");
    }
}
