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
        std::env::remove_var("SHIO_DATA_DIR");
    }
}
