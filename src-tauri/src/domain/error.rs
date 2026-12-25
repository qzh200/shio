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
    Provider { provider: String, message: String },
    #[error("IO 错误：{0}")]
    Io(String),
    #[error("未找到：{0}")]
    NotFound(String),
}

impl AppError {
    fn kind(&self) -> &'static str {
        match self {
            AppError::Validation(_) => "validation",
            AppError::Config(_) => "config",
            AppError::Storage(_) => "storage",
            AppError::Audio(_) => "audio",
            AppError::Provider { .. } => "provider",
            AppError::Io(_) => "io",
            AppError::NotFound(_) => "not_found",
        }
    }

    fn message(&self) -> String {
        match self {
            AppError::Validation(m)
            | AppError::Config(m)
            | AppError::Storage(m)
            | AppError::Audio(m)
            | AppError::Io(m)
            | AppError::NotFound(m) => m.clone(),
            AppError::Provider { provider, message } => format!("{provider}: {message}"),
        }
    }
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut state = serializer.serialize_struct("AppError", 2)?;
        state.serialize_field("kind", self.kind())?;
        state.serialize_field("message", &self.message())?;
        state.end()
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        AppError::Io(err.to_string())
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        AppError::Storage(err.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        AppError::Config(err.to_string())
    }
}

impl From<reqwest::Error> for AppError {
    fn from(err: reqwest::Error) -> Self {
        AppError::Io(format!("网络请求失败：{err}"))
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
        assert_eq!(value["message"], "语言无效");

        let err = AppError::Provider {
            provider: "google".into(),
            message: "HTTP 500".into(),
        };
        let value = serde_json::to_value(&err).unwrap();
        assert_eq!(value["kind"], "provider");
        assert_eq!(value["message"], "google: HTTP 500");

        for (err, kind) in [
            (AppError::Config("x".into()), "config"),
            (AppError::Storage("x".into()), "storage"),
            (AppError::Audio("x".into()), "audio"),
            (AppError::Io("x".into()), "io"),
            (AppError::NotFound("x".into()), "not_found"),
        ] {
            assert_eq!(serde_json::to_value(&err).unwrap()["kind"], kind);
        }
    }
}
