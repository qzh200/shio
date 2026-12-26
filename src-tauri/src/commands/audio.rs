//! 音频设备与进程命令。
use crate::audio::{self, AudioDeviceInfo, AudioProcessInfo};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;
#[tauri::command]
pub async fn list_audio_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    tauri::async_runtime::spawn_blocking(move || audio::list_devices(kind))
        .await
        .map_err(|err| AppError::Io(format!("音频设备枚举任务异常终止：{err}")))?
}
#[tauri::command]
pub async fn list_audio_processes() -> AppResult<Vec<AudioProcessInfo>> {
    tauri::async_runtime::spawn_blocking(audio::list_processes)
        .await
        .map_err(|err| AppError::Io(format!("音频进程枚举任务异常终止：{err}")))?
}
