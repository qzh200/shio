pub mod pcm;
pub mod segmenter;

#[cfg(windows)]
mod wasapi_capture;

use serde::{Deserialize, Serialize};

#[cfg(not(windows))]
use crate::domain::error::AppError;
use crate::domain::error::AppResult;
use crate::domain::settings::AudioSourceKind;

/// 音频输入设备信息（回环对应渲染设备，麦克风对应采集设备）。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// 连续 PCM 音源：每次返回一块 16kHz 单声道 f32 采样。
pub trait AudioSource: Send {
    /// 返回下一块 16kHz 单声道 f32 采样；`None` 表示音源已停止或结束。
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>>;
    /// 请求停止采集。
    fn stop(&mut self);
}

/// 枚举当前可用的音频设备。
pub fn list_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    #[cfg(windows)]
    {
        wasapi_capture::list_wasapi_devices(kind)
    }
    #[cfg(not(windows))]
    {
        let _ = kind;
        Ok(Vec::new())
    }
}

/// 打开音频音源；`device_id` 为 `None` 时使用默认设备。
pub fn open_source(
    kind: AudioSourceKind,
    device_id: Option<&str>,
) -> AppResult<Box<dyn AudioSource + Send>> {
    #[cfg(windows)]
    {
        wasapi_capture::open_wasapi_source(kind, device_id)
    }
    #[cfg(not(windows))]
    {
        let _ = (kind, device_id);
        Err(AppError::Audio("当前平台不支持音频采集".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::domain::settings::AudioSourceKind;

    #[test]
    fn open_source_with_unknown_device_errors() {
        let err = open_source(AudioSourceKind::Loopback, Some("definitely-not-a-device"))
            .err()
            .expect("should fail");
        assert!(matches!(err, AppError::Audio(_)));
    }

    #[cfg(windows)]
    #[test]
    fn list_devices_returns_default_entries() {
        let loopback = list_devices(AudioSourceKind::Loopback).unwrap();
        let mic = list_devices(AudioSourceKind::Microphone).unwrap();
        // 至少包含默认设备（无声卡机器跳过）
        if !loopback.is_empty() {
            assert!(loopback.iter().any(|d| d.is_default));
            assert!(loopback
                .iter()
                .all(|d| !d.name.is_empty() && !d.id.is_empty()));
        }
        if !mic.is_empty() {
            assert!(mic.iter().any(|d| d.is_default));
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "需要真实声卡与正在播放的声音；手动烟测"]
    fn captures_loopback_chunks() {
        let mut src = open_source(AudioSourceKind::Loopback, None).unwrap();
        let mut got = 0usize;
        for _ in 0..5 {
            if let Some(chunk) = src.next_chunk().unwrap() {
                got += chunk.len();
            }
        }
        src.stop();
        assert!(got > 0);
    }
}
