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
            Self::Validation(_) => "validation",
            Self::Config(_) => "config",
            Self::Storage(_) => "storage",
            Self::Audio(_) => "audio",
            Self::Provider { .. } => "provider",
            Self::Io(_) => "io",
            Self::NotFound(_) => "not_found",
        }
    }
    fn message(&self) -> String {
        match self {
            Self::Provider { provider, message } => format!("{provider}: {message}"),
            Self::Validation(m) | Self::Config(m) | Self::Storage(m) | Self::Audio(m) | Self::Io(m) | Self::NotFound(m) => m.clone(),
        }
    }
}
impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut state = serializer.serialize_struct("AppError", 2)?;
        state.serialize_field("kind", self.kind())?;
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
