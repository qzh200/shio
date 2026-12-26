//! 数据目录解析：`SHIO_DATA_DIR` 环境变量优先，否则 `~/.shio/`。
use std::path::PathBuf;
pub fn data_dir() -> PathBuf {
    match std::env::var_os("SHIO_DATA_DIR") {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        _ => dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".shio"),
    }
}
pub fn settings_path() -> PathBuf {
    data_dir().join("settings.json")
}
pub fn db_path() -> PathBuf {
    data_dir().join("shio.db")
}
pub fn models_dir() -> PathBuf {
    data_dir().join("models")
}
pub fn log_dir() -> PathBuf {
    data_dir().join("logs")
}
pub fn log_path() -> PathBuf {
    log_dir().join("shio.log")
}
pub fn audio_dir() -> PathBuf {
    data_dir().join("audio")
}
