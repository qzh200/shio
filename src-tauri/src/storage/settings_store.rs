//! 设置持久化：加载时容错回退默认并备份损坏文件，保存时校验 + 原子替换。
use crate::domain::error::AppResult;
use crate::domain::settings::Settings;
use std::ffi::OsString;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
pub struct SettingsStore { path: PathBuf }
impl SettingsStore {
    pub fn new(path: PathBuf) -> Self { Self { path } }
    pub fn load(&self) -> Settings {
        match fs::read_to_string(&self.path) {
            Ok(content) => serde_json::from_str::<serde_json::Value>(&content).ok().and_then(|mut value| { migrate_legacy(&mut value); serde_json::from_value(value).ok() }).unwrap_or_else(|| self.corrupt_default()),
            Err(err) if err.kind() == ErrorKind::NotFound => Settings::default(),
            Err(_) => self.corrupt_default(),
        }
    }
    pub fn save(&self, settings: &Settings) -> AppResult<()> {
        settings.validate()?;
        if let Some(parent) = self.path.parent().filter(|p| !p.as_os_str().is_empty()) { fs::create_dir_all(parent)?; }
        let tmp = with_suffix(&self.path, ".tmp");
        fs::write(&tmp, serde_json::to_string_pretty(settings)?)?;
        fs::rename(&tmp, &self.path).map_err(|err| { let _ = fs::remove_file(&tmp); err.into() })
    }
    fn corrupt_default(&self) -> Settings {
        let backup = with_suffix(&self.path, ".bak");
        if let Err(err) = fs::rename(&self.path, &backup) { log::warn!("备份损坏的设置文件失败（{} -> {}）：{err}", self.path.display(), backup.display()); }
        Settings::default()
    }
}
/// 历史设置格式兼容：旧版 `audio.processName`（单值）迁移到 `audio.processNames`（数组）。
fn migrate_legacy(value: &mut serde_json::Value) {
    let Some(audio) = value.get_mut("audio").and_then(serde_json::Value::as_object_mut) else { return };
    let legacy = audio.remove("processName");
    if audio.contains_key("processNames") { return; }
    if let Some(serde_json::Value::String(name)) = legacy {
        let trimmed = name.trim();
        if !trimmed.is_empty() { audio.insert("processNames".into(), serde_json::Value::Array(vec![serde_json::Value::String(trimmed.to_string())])); }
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
    fn load_save_roundtrip_corrupt_backup_and_validation() { let dir = tempfile::tempdir().unwrap(); assert_eq!(SettingsStore::new(dir.path().join("missing.json")).load(), Settings::default()); let store = SettingsStore::new(dir.path().join("nested").join("settings.json"));
        let mut settings = Settings::default(); settings.audio.source = AudioSourceKind::Mix; settings.audio.queue_capacity = 16; settings.translation.target_language = "ja".into();
        store.save(&settings).unwrap(); assert!(store.load() == settings && !dir.path().join("nested").join("settings.json.tmp").exists());
        let mut invalid = Settings::default(); invalid.overlay.opacity = 0.1; assert!(matches!(SettingsStore::new(dir.path().join("invalid.json")).save(&invalid).unwrap_err(), AppError::Validation(_)) && !dir.path().join("invalid.json").exists()); let corrupt = dir.path().join("settings.json"); std::fs::write(&corrupt, "{ not json").unwrap(); assert_eq!(SettingsStore::new(corrupt.clone()).load(), Settings::default()); assert!(!corrupt.exists() && std::fs::read_to_string(dir.path().join("settings.json.bak")).unwrap() == "{ not json");
    }
    #[test]
    fn legacy_json_migrates_process_name_and_fills_defaults() { let dir = tempfile::tempdir().unwrap(); let path = dir.path().join("settings.json"); std::fs::write(&path, r#"{"audio":{"source":"process","processName":"chrome.exe"}}"#).unwrap();
        let loaded = SettingsStore::new(path.clone()).load(); assert_eq!(loaded.audio.process_names, vec!["chrome.exe".to_string()]); assert!(loaded.audio.exclude_processes.is_empty() && loaded.audio.noise_suppression && !loaded.audio.auto_start_on_voice && loaded.translation.enabled && !loaded.sync.enabled);
        assert_eq!((loaded.overlay.window_mode, loaded.overlay.web_overlay_port), (crate::domain::settings::OverlayWindowMode::Single, 17890)); std::fs::write(&path, r#"{"audio":{"source":"microphone"},"general":{"theme":"dark"}}"#).unwrap(); let loaded = SettingsStore::new(path).load();
        assert_eq!((loaded.audio.source, loaded.audio.queue_capacity, loaded.general.theme, loaded.general.shortcuts), (AudioSourceKind::Microphone, 8, crate::domain::settings::ThemeMode::Dark, Default::default()));
    }
}
