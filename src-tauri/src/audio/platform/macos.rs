//! macOS 音频采集骨架（未在 macOS 上编译/验证；仅保留接入点与统一错误码）。
//!
//! 计划中的原生 API 接入：
//! - 设备枚举：CoreAudio `AudioObjectGetPropertyData`（`kAudioHardwarePropertyDevices` /
//!   `kAudioDevicePropertyStreamConfiguration`）区分输入与输出设备，默认设备取
//!   `kAudioHardwarePropertyDefaultInputDevice` / `kAudioHardwarePropertyDefaultOutputDevice`。
//! - 麦克风采集：AudioUnit（`kAudioUnitSubType_HALOutput`）或 AudioQueue 输入回调，在回调线程内
//!   把 Float32 多声道混为单声道，再经 `audio::pcm::resample` 重采样到 16k。
//! - 系统声音回环：macOS 12 及以下只能依赖 BlackHole 等虚拟声卡；macOS 13+ 用 ScreenCaptureKit
//!   `SCStream` 的音频输出（`SCStreamConfiguration.capturesAudio`）；macOS 14.2+ 优先用 CoreAudio
//!   Process Tap（`AudioHardwareCreateProcessTap`）按 pid 精确捕获。
//! - 按应用采集：CoreAudio Process Tap 的 `CATapDescription` 可按 pid/进程对象过滤，多个 tap 在
//!   Aggregate Device 中混合，对应 `open_process_sources` 的多进程混合语义。
//! - 混音与回声消除沿用 `audio::mix`（平台无关，NLMS 参考回环信号）。
//!
//! 在接入完成前，所有入口返回错误码 `audio.platform_unsupported`。
use crate::domain::error::AppError;

pub(crate) fn unsupported_error(feature: &str) -> AppError {
    AppError::coded("audio.platform_unsupported", format!("macOS 暂不支持{feature}（已预留 CoreAudio / ScreenCaptureKit 接入点）"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_skeleton_reports_coded_unsupported_error() {
        let err = unsupported_error("音频采集");
        assert_eq!(err.code(), "audio.platform_unsupported");
        assert!(err.to_string().contains("macOS"));
    }
}
