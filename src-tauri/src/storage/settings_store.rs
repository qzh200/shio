//! 设置持久化：加载时容错回退默认并备份损坏文件，保存时校验 + 原子替换。
use crate::domain::error::AppResult;
use crate::domain::settings::Settings;
use std::ffi::OsString;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
pub struct SettingsStore {
    path: PathBuf,
}
impl SettingsStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
    pub fn load(&self) -> Settings {
        match fs::read_to_string(&self.path) {
            Ok(content) => serde_json::from_str(&content).unwrap_or_else(|_| self.corrupt_default()),
            Err(err) if err.kind() == ErrorKind::NotFound => Settings::default(),
            Err(_) => self.corrupt_default(),
        }
    }
    pub fn save(&self, settings: &Settings) -> AppResult<()> {
        settings.validate()?;
        if let Some(parent) = self.path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent)?;
        }
        let tmp = with_suffix(&self.path, ".tmp");
        fs::write(&tmp, serde_json::to_string_pretty(settings)?)?;
        fs::rename(&tmp, &self.path).map_err(|err| {
            let _ = fs::remove_file(&tmp);
            err.into()
        })
    }
    fn corrupt_default(&self) -> Settings {
        let backup = with_suffix(&self.path, ".bak");
        if let Err(err) = fs::rename(&self.path, &backup) {
            log::warn!("备份损坏的设置文件失败（{} -> {}）：{err}", self.path.display(), backup.display());
        }
        Settings::default()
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
    use crate::domain::settings::{AudioSourceKind, Settings};

    #[test]
    fn load_missing_returns_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));
        assert_eq!(store.load(), Settings::default());
    }

    #[test]
    fn save_then_load_roundtrips_and_creates_parent_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("nested").join("settings.json"));
        let mut settings = Settings::default();
        settings.audio.source = AudioSourceKind::Mix;
        settings.audio.queue_capacity = 16;
        settings.translation.target_language = "ja".into();
        store.save(&settings).unwrap();
        assert_eq!(store.load(), settings);
        assert!(!dir.path().join("nested").join("settings.json.tmp").exists());
    }

    #[test]
    fn save_rejects_invalid_settings_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));
        let mut settings = Settings::default();
        settings.overlay.opacity = 0.1;
        let err = store.save(&settings).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(!dir.path().join("settings.json").exists());
    }

    #[test]
    fn corrupt_file_is_backed_up_and_defaults_returned() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, "{ not json").unwrap();
        let store = SettingsStore::new(path.clone());
        assert_eq!(store.load(), Settings::default());
        assert!(!path.exists());
        assert_eq!(std::fs::read_to_string(dir.path().join("settings.json.bak")).unwrap(), "{ not json");
    }

    #[test]
    fn legacy_json_loads_with_defaults_for_new_fields() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"audio":{"source":"microphone"},"general":{"theme":"dark"}}"#).unwrap();
        let loaded = SettingsStore::new(path).load();
        assert_eq!(loaded.audio.source, AudioSourceKind::Microphone);
        assert_eq!(loaded.audio.queue_capacity, 8);
        assert_eq!(loaded.general.theme, crate::domain::settings::ThemeMode::Dark);
        assert_eq!(loaded.general.shortcuts, Default::default());
    }
}
