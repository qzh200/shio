//! 数据目录解析：`SHIO_DATA_DIR` 环境变量优先，否则 `~/.shio/`。

use std::path::PathBuf;

/// 数据根目录。
pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("SHIO_DATA_DIR") {
        if !dir.is_empty() {
            return PathBuf::from(dir);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".shio")
}

/// 设置文件路径。
pub fn settings_path() -> PathBuf {
    data_dir().join("settings.json")
}

/// SQLite 历史数据库路径。
pub fn db_path() -> PathBuf {
    data_dir().join("shio.db")
}

/// 本地 Whisper 模型目录。
pub fn models_dir() -> PathBuf {
    data_dir().join("models")
}

/// 应用日志目录。
pub fn log_dir() -> PathBuf {
    data_dir().join("logs")
}

/// 应用日志文件路径（`data_dir/logs/shio.log`）。
pub fn log_path() -> PathBuf {
    log_dir().join("shio.log")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_dir_respects_env_override() {
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("SHIO_DATA_DIR", dir.path());
        assert_eq!(data_dir(), dir.path());
        assert_eq!(settings_path(), dir.path().join("settings.json"));
        assert_eq!(db_path(), dir.path().join("shio.db"));
        assert_eq!(models_dir(), dir.path().join("models"));
        assert_eq!(log_dir(), dir.path().join("logs"));
        assert_eq!(log_path(), dir.path().join("logs").join("shio.log"));
        std::env::remove_var("SHIO_DATA_DIR");
    }
}
