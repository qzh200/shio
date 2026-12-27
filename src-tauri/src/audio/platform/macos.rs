//! macOS 音频采集骨架（未在 macOS 上编译/验证）：在 CoreAudio / ScreenCaptureKit 接入完成前，所有入口返回 `audio.platform_unsupported`。
use crate::domain::error::AppError;
pub(crate) fn unsupported_error(feature: &str) -> AppError {
    AppError::coded("audio.platform_unsupported", format!("macOS 暂不支持{feature}（已预留 CoreAudio / ScreenCaptureKit 接入点）"))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn macos_reports_coded_unsupported_error() { let err = unsupported_error("音频采集"); assert!(err.code() == "audio.platform_unsupported" && err.to_string().contains("macOS")); }
}
