//! 统一错误类型：所有层返回 `AppError`，前端收到 `{ kind, message }`。
use serde::ser::{Serialize, SerializeStruct, Serializer};
pub type AppResult<T> = Result<T, AppError>;
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("参数校验失败：{0}")]
    Validation(String),
    #[error("配置错误：{0}")]
    Config(String),
    #[error("存储错误：{0}")]
    Storage(String),
    #[error("音频错误：{0}")]
    Audio(String),
    #[error("服务商 {provider} 错误：{message}")]
    Provider { provider: String, message: String, retryable: bool },
    #[error("IO 错误：{0}")]
    Io(String),
    #[error("未找到：{0}")]
    NotFound(String),
    #[error("{message}")]
    Coded { code: String, message: String },
}
impl AppError {
    pub fn coded(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::Coded { code: code.into(), message: message.into() }
    }
    fn kind(&self) -> &'static str {
        match self {
            Self::Validation(_) => "validation",
            Self::Config(_) => "config",
            Self::Storage(_) => "storage",
            Self::Audio(_) => "audio",
            Self::Provider { .. } => "provider",
            Self::Io(_) => "io",
            Self::NotFound(_) => "not_found",
            Self::Coded { .. } => "error",
        }
    }
    pub fn code(&self) -> String {
        match self {
            Self::Coded { code, .. } => code.clone(),
            other => other.kind().to_string(),
        }
    }
    pub fn is_retryable(&self) -> bool {
        matches!(self, Self::Provider { retryable: true, .. })
    }
    fn message(&self) -> String {
        match self {
            Self::Provider { message, .. } => message.clone(),
            Self::Coded { message, .. } => message.clone(),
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
impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err.to_string())
    }
}
impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        Self::Storage(err.to_string())
    }
}
impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        Self::Config(err.to_string())
    }
}
impl From<reqwest::Error> for AppError {
    fn from(err: reqwest::Error) -> Self {
        Self::Io(format!("网络请求失败：{err}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_kind_and_message() {
        let err = AppError::Validation("语言无效".into());
        let value = serde_json::to_value(&err).unwrap();
        assert_eq!(value["kind"], "validation");
        assert_eq!(value["code"], "validation");
        assert_eq!(value["message"], "语言无效");
        let coded = serde_json::to_value(AppError::coded("provider.rate_limited", "请求过于频繁")).unwrap();
        assert_eq!(coded["kind"], "error");
        assert_eq!(coded["code"], "provider.rate_limited");
        assert_eq!(coded["message"], "请求过于频繁");

        let err = AppError::Provider { provider: "google".into(), message: "HTTP 500".into(), retryable: true };
        let value = serde_json::to_value(&err).unwrap();
        assert_eq!(value["kind"], "provider");
        assert_eq!(value["message"], "HTTP 500");

        for (err, kind) in [
            (AppError::Config("x".into()), "config"),
            (AppError::Storage("x".into()), "storage"),
            (AppError::Audio("x".into()), "audio"),
            (AppError::Io("x".into()), "io"),
            (AppError::NotFound("x".into()), "not_found"),
        ] {
            assert_eq!(serde_json::to_value(&err).unwrap()["kind"], kind);
            assert!(!err.is_retryable());
        }
    }

    #[test]
    fn only_provider_errors_marked_retryable_are_retryable() {
        let retryable = AppError::Provider { provider: "google".into(), message: "HTTP 429".into(), retryable: true };
        let fatal = AppError::Provider { provider: "google".into(), message: "HTTP 400".into(), retryable: false };
        assert!(retryable.is_retryable());
        assert!(!fatal.is_retryable());
        assert_eq!(retryable.to_string(), "服务商 google 错误：HTTP 429");
        assert_eq!(AppError::NotFound("会话不存在：1".into()).to_string(), "未找到：会话不存在：1");
    }
}
