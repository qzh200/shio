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
