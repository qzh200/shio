//! 音频采集抽象：平台无关接口、设备/进程枚举与采集源打开。
pub mod enhance; pub mod mix; pub mod pcm; pub mod platform; pub mod segmenter;
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::{AudioSettings, AudioSourceKind};
use crate::runtime_stats::RuntimeStats;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use ts_rs::TS;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")] pub struct AudioDeviceInfo { pub id: String, pub name: String, pub is_default: bool }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase")] pub struct AudioProcessInfo { pub pid: u32, pub name: String, pub active: bool }

/// 原始采样录音接收端：采集端在重采样到 16k 之前把原始单声道采样交给它（原始质量录音用）。
pub trait RawAudioSink: Send + Sync { fn write_native(&self, samples: &[f32]); }
pub trait AudioSource: Send {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>>;
    fn stop(&mut self);
    /// 采集端原始采样率；`next_chunk` 输出已重采样到 16k，该值仅用于原始质量录音。
    fn native_sample_rate(&self) -> u32 { pcm::TARGET_SAMPLE_RATE }
    /// 是否支持在重采样前把原始采样写入 `RawAudioSink`；不支持的采集源走 16k 回退路径。
    fn supports_raw_recording(&self) -> bool { false }
    /// 附加原始采样录音器；默认忽略。
    fn set_raw_recorder(&mut self, _recorder: Arc<dyn RawAudioSink>) {}
}
/// 按完整音频设置打开采集源（含混音 / 指定应用 / 麦克风静音），供管线与重连使用；音频增强由管线直接使用 `AudioEnhancer`。
pub fn open_source_for(settings: &AudioSettings, runtime: &Arc<RuntimeStats>) -> AppResult<Box<dyn AudioSource + Send>> {
    match settings.source {
        AudioSourceKind::Loopback | AudioSourceKind::Microphone => open_single_source(settings.source, settings.device_id.as_deref()),
        AudioSourceKind::Mix => Ok(Box::new(mix::MixedSource::open(settings.device_id.as_deref(), settings.mic_device_id.as_deref(), settings.mic_gain, settings.echo_cancel, runtime.clone())?)),
        AudioSourceKind::Process => platform::open_process_sources(&settings.process_names, &settings.exclude_processes),
    }
}
pub fn list_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> { platform::list_devices(kind) }
pub fn list_processes() -> AppResult<Vec<AudioProcessInfo>> { platform::list_processes() }
pub fn open_source(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> {
    match kind {
        AudioSourceKind::Mix | AudioSourceKind::Process => Err(AppError::Validation("混音与指定应用采集需要通过完整音频设置打开".into())),
        _ => open_single_source(kind, device_id),
    }
}
fn open_single_source(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> { platform::open_single_source(kind, device_id) }

#[cfg(test)]
mod tests {
    use super::*;
    struct Dummy;
    impl AudioSource for Dummy { fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> { Ok(None) } fn stop(&mut self) {} }
    struct Sink;
    impl RawAudioSink for Sink { fn write_native(&self, _samples: &[f32]) {} }
    #[test]
    fn source_trait_defaults_and_validation() {
        let mut dummy = Dummy;
        assert_eq!(dummy.native_sample_rate(), pcm::TARGET_SAMPLE_RATE);
        assert!(!dummy.supports_raw_recording());
        dummy.set_raw_recorder(Arc::new(Sink));
        assert!(dummy.next_chunk().unwrap().is_none());
        dummy.stop();
        assert!(matches!(open_source(AudioSourceKind::Mix, None), Err(AppError::Validation(_))));
        assert!(matches!(open_source(AudioSourceKind::Process, None), Err(AppError::Validation(_))));
    }
}
