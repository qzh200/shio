pub mod mix;
pub mod pcm;
#[cfg(windows)]
pub mod process_loopback;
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
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioProcessInfo {
    pub pid: u32,
    pub name: String,
    pub active: bool,
}
/// 按完整音频设置打开采集源（含混音 / 指定应用 / 麦克风静音），供管线与重连使用。
pub fn open_source_for(
    settings: &crate::domain::settings::AudioSettings,
    runtime: &std::sync::Arc<crate::runtime_stats::RuntimeStats>,
) -> AppResult<Box<dyn AudioSource + Send>> {
    match settings.source {
        AudioSourceKind::Loopback | AudioSourceKind::Microphone => open_source(settings.source, settings.device_id.as_deref()),
        AudioSourceKind::Mix => {
            let source = mix::MixedSource::open(settings.device_id.as_deref(), settings.mic_device_id.as_deref(), settings.mic_gain, runtime.clone())?;
            Ok(Box::new(source))
        }
        AudioSourceKind::Process => open_process_source(settings.process_name.as_deref().unwrap_or("")),
    }
}
fn open_process_source(process_name: &str) -> AppResult<Box<dyn AudioSource + Send>> {
    #[cfg(windows)]
    {
        process_loopback::open_process_source(process_name)
    }
    #[cfg(not(windows))]
    {
        let _ = process_name;
        Err(AppError::Audio("当前平台不支持应用音频采集".into()))
    }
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
pub fn list_processes() -> AppResult<Vec<AudioProcessInfo>> {
    #[cfg(windows)]
    {
        std::thread::Builder::new()
            .name("shio-process-enum".into())
            .spawn(process_loopback::list_processes)
            .map_err(|err| AppError::Audio(format!("无法启动进程枚举线程：{err}")))?
            .join()
            .map_err(|_| AppError::Audio("进程枚举线程异常终止".into()))?
    }
    #[cfg(not(windows))]
    {
        Err(AppError::Audio("当前平台不支持应用音频采集".into()))
    }
}
pub fn open_source(
    kind: AudioSourceKind,
    device_id: Option<&str>,
) -> AppResult<Box<dyn AudioSource + Send>> {
    match kind {
        AudioSourceKind::Mix | AudioSourceKind::Process => Err(AppError::Validation("混音与指定应用采集需要通过完整音频设置打开".into())),
        _ => open_single_source(kind, device_id),
    }
}
fn open_single_source(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> {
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
