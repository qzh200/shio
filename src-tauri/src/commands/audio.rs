//! 音频设备命令。
use crate::audio::{self, AudioDeviceInfo};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;
#[tauri::command]
pub async fn list_audio_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    tauri::async_runtime::spawn_blocking(move || audio::list_devices(kind))
        .await
        .map_err(|err| AppError::Io(format!("音频设备枚举任务异常终止：{err}")))?
}
