pub mod pcm;
pub mod segmenter;
#[cfg(windows)]
mod wasapi_capture;
use serde::{Deserialize, Serialize};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}
pub trait AudioSource: Send {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>>;
    fn stop(&mut self);
}
pub fn list_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    #[cfg(windows)]
    {
        std::thread::Builder::new()
            .name("shio-audio-enum".into())
            .spawn(move || wasapi_capture::list_wasapi_devices(kind))
            .map_err(|err| AppError::Audio(format!("无法启动音频设备枚举线程：{err}")))?
            .join()
            .map_err(|_| AppError::Audio("音频设备枚举线程异常终止".into()))?
    }
    #[cfg(not(windows))]
    {
        let _ = kind;
        Ok(Vec::new())
    }
}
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
