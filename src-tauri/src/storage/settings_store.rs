//! 设置持久化：加载时容错回退默认并备份损坏文件，保存时校验 + 原子替换。

use std::ffi::OsString;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::domain::error::AppResult;
use crate::domain::settings::Settings;

pub struct SettingsStore {
    path: PathBuf,
}

impl SettingsStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// 读取设置；文件缺失返回默认，损坏或不可读时把原文件备份为 `.bak` 并返回默认。
    pub fn load(&self) -> Settings {
        match fs::read_to_string(&self.path) {
            Ok(content) => match serde_json::from_str::<Settings>(&content) {
                Ok(settings) => settings,
                Err(_) => {
                    self.backup_corrupt();
                    Settings::default()
                }
            },
            Err(err) if err.kind() == ErrorKind::NotFound => Settings::default(),
            Err(_) => {
                self.backup_corrupt();
                Settings::default()
            }
        }
    }

    /// 校验后写入临时文件并原子重命名到目标路径。
    pub fn save(&self, settings: &Settings) -> AppResult<()> {
        settings.validate()?;
        if let Some(parent) = self.path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_string_pretty(settings)?;
        let tmp = with_suffix(&self.path, ".tmp");
        fs::write(&tmp, json)?;
        if let Err(err) = fs::rename(&tmp, &self.path) {
            let _ = fs::remove_file(&tmp);
            return Err(err.into());
        }
        Ok(())
    }

    fn backup_corrupt(&self) {
        let backup = with_suffix(&self.path, ".bak");
        if let Err(err) = fs::rename(&self.path, &backup) {
            log::warn!(
                "备份损坏的设置文件失败（{} -> {}）：{err}",
                self.path.display(),
                backup.display()
            );
        }
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name: OsString = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::domain::settings::Settings;
    use std::fs;

    #[test]
    fn load_missing_returns_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));
        assert_eq!(store.load(), Settings::default());
    }

    #[test]
    fn save_then_load_roundtrips() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("nested").join("settings.json"));
        let mut settings = Settings::default();
        settings.overlay.opacity = 0.5;
        settings.translation.target_language = "en".into();
        store.save(&settings).unwrap();
        assert_eq!(store.load(), settings);
    }

    #[test]
    fn load_corrupt_backs_up_and_returns_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(&path, "not json").unwrap();
        let store = SettingsStore::new(path);
        assert_eq!(store.load(), Settings::default());
        let backup = dir.path().join("settings.json.bak");
        assert_eq!(fs::read_to_string(backup).unwrap(), "not json");
    }

    #[test]
    fn save_rejects_invalid_and_keeps_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));
        store.save(&Settings::default()).unwrap();
        let mut invalid = Settings::default();
        invalid.overlay.opacity = 0.1;
        let err = store.save(&invalid).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert_eq!(store.load(), Settings::default());
    }
}
