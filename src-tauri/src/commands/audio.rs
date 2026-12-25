//! 音频设备命令。

use crate::audio::{self, AudioDeviceInfo};
use crate::domain::error::AppResult;
use crate::domain::settings::AudioSourceKind;

#[tauri::command]
pub fn list_audio_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    audio::list_devices(kind)
}
