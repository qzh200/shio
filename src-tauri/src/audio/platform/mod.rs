//! 平台采集分发：Windows（WASAPI 回环/麦克风/按进程回环）、Linux（pactl/parecord 尽力而为）、macOS（骨架）。
//!
//! 所有平台实现共享 `audio` 模块的 `AudioSource` / `AudioDeviceInfo` / `AudioProcessInfo` 接口；
//! 不支持的平台或能力统一返回错误码 `audio.platform_unsupported`。
use crate::audio::{AudioDeviceInfo, AudioProcessInfo, AudioSource};
use crate::domain::error::AppResult;
use crate::domain::settings::AudioSourceKind;

#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "linux")]
mod linux;

#[cfg(target_os = "macos")]
mod macos;

#[allow(dead_code)]
fn unsupported(message: impl Into<String>) -> crate::domain::error::AppError {
    crate::domain::error::AppError::coded("audio.platform_unsupported", message)
}

/// 枚举指定类型的音频设备。
pub fn list_devices(kind: AudioSourceKind) -> AppResult<Vec<AudioDeviceInfo>> {
    #[cfg(target_os = "windows")]
    {
        // COM 必须在全新 MTA 线程初始化：绝不在 Tauri 同步命令线程直接调用 WASAPI。
        std::thread::Builder::new()
            .name("shio-audio-enum".into())
            .spawn(move || windows::list_wasapi_devices(kind))
            .map_err(|err| crate::domain::error::AppError::Audio(format!("无法启动音频设备枚举线程：{err}")))?
            .join()
            .map_err(|_| crate::domain::error::AppError::Audio("音频设备枚举线程异常终止".into()))?
    }
    #[cfg(target_os = "linux")]
    {
        linux::list_devices(kind)
    }
    #[cfg(target_os = "macos")]
    {
        let _ = kind;
        Err(macos::unsupported_error("枚举音频设备"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        let _ = kind;
        Err(unsupported("当前平台暂不支持音频设备枚举"))
    }
}

/// 枚举正在播放音频的进程（每个 pid 一条记录，正在发声优先）。
pub fn list_processes() -> AppResult<Vec<AudioProcessInfo>> {
    #[cfg(target_os = "windows")]
    {
        std::thread::Builder::new()
            .name("shio-process-enum".into())
            .spawn(windows::list_processes)
            .map_err(|err| crate::domain::error::AppError::Audio(format!("无法启动进程枚举线程：{err}")))?
            .join()
            .map_err(|_| crate::domain::error::AppError::Audio("进程枚举线程异常终止".into()))?
    }
    #[cfg(target_os = "linux")]
    {
        linux::list_processes()
    }
    #[cfg(target_os = "macos")]
    {
        Err(macos::unsupported_error("枚举音频进程"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        Err(unsupported("当前平台暂不支持应用音频进程枚举"))
    }
}

/// 打开系统回环或麦克风采集。
pub fn open_single_source(kind: AudioSourceKind, device_id: Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> {
    #[cfg(target_os = "windows")]
    {
        windows::open_wasapi_source(kind, device_id)
    }
    #[cfg(target_os = "linux")]
    {
        linux::open_single_source(kind, device_id)
    }
    #[cfg(target_os = "macos")]
    {
        let _ = (kind, device_id);
        Err(macos::unsupported_error("打开音频采集"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        let _ = (kind, device_id);
        Err(unsupported("当前平台暂不支持音频采集"))
    }
}

/// 打开指定应用采集：匹配 `names` 中所有正在运行的进程（同名多开时混合全部 pid），排除 `excludes`。
pub fn open_process_sources(names: &[String], excludes: &[String]) -> AppResult<Box<dyn AudioSource + Send>> {
    #[cfg(target_os = "windows")]
    {
        windows::open_process_sources(names, excludes)
    }
    #[cfg(target_os = "linux")]
    {
        linux::open_process_sources(names, excludes)
    }
    #[cfg(target_os = "macos")]
    {
        let _ = (names, excludes);
        Err(macos::unsupported_error("按应用采集"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        let _ = (names, excludes);
        Err(unsupported("当前平台暂不支持应用音频采集"))
    }
}
