//! 敏感凭据存储：API Key 存入系统凭据管理器（Windows Credential Manager），
//! `settings.json` 只保留空字符串占位。
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use std::collections::HashMap;
use std::sync::Mutex;
pub const KEYRING_SERVICE: &str = "com.shio.translator";
pub const ACCOUNT_ASR_OPENAI: &str = "asr.openai.apiKey";
pub const ACCOUNT_TRANSLATION_DEEPL: &str = "translation.deepl.apiKey";
pub const ACCOUNT_TRANSLATION_MICROSOFT: &str = "translation.microsoft.apiKey";
pub const ACCOUNT_TRANSLATION_LLM: &str = "translation.llm.apiKey";
pub const ACCOUNT_TRANSLATION_LIBRETRANSLATE: &str = "translation.libretranslate.apiKey";
pub const ACCOUNT_TRANSLATION_BAIDU: &str = "translation.baidu.secretKey";
pub const ACCOUNT_TRANSLATION_YOUDAO: &str = "translation.youdao.appSecret";
pub const ACCOUNT_TRANSLATION_TENCENT: &str = "translation.tencent.secretKey";
pub const ACCOUNT_TRANSLATION_AZURE: &str = "translation.azure.apiKey";
pub const ACCOUNT_TRANSLATION_VOLCENGINE: &str = "translation.volcengine.secretKey";
pub const ACCOUNT_TRANSLATION_CUSTOM: &str = "translation.custom.apiKey";
pub const ACCOUNT_SYNC_PASSPHRASE: &str = "sync.passphrase";
pub const ACCOUNT_DB_KEY: &str = "db_key";
pub fn sync_passphrase(store: &dyn SecretStore) -> AppResult<Option<String>> {
    Ok(store.get(ACCOUNT_SYNC_PASSPHRASE)?.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()))
}
pub fn set_sync_passphrase(store: &dyn SecretStore, value: Option<&str>) -> AppResult<()> {
    match value.map(str::trim).filter(|value| !value.is_empty()) {
        Some(passphrase) => store.set(ACCOUNT_SYNC_PASSPHRASE, passphrase),
        None => store.delete(ACCOUNT_SYNC_PASSPHRASE),
    }
}
/// 读取历史库加密密钥（64 位十六进制原始密钥）；不存在或为空时返回 `None`。
pub fn db_key(store: &dyn SecretStore) -> AppResult<Option<String>> {
    Ok(store.get(ACCOUNT_DB_KEY)?.map(|key| key.trim().to_string()).filter(|key| !key.is_empty()))
}
/// 生成 32 字节随机密钥并编码为 64 位十六进制字符串（SQLCipher 原始密钥）。
pub fn generate_db_key() -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut bytes = [0u8; 32];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut bytes);
    let mut out = String::with_capacity(64);
    for byte in bytes {
        out.push(HEX[usize::from(byte >> 4)] as char);
        out.push(HEX[usize::from(byte & 0x0f)] as char);
    }
    out
}
pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> AppResult<Option<String>>;
    fn set(&self, account: &str, value: &str) -> AppResult<()>;
    fn delete(&self, account: &str) -> AppResult<()>;
    fn available(&self) -> bool {
        true
    }
}
#[derive(Default)]
pub struct MemorySecretStore {
    entries: Mutex<HashMap<String, String>>,
}
impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn entries(&self) -> HashMap<String, String> {
        self.entries.lock().unwrap().clone()
    }
}
impl SecretStore for MemorySecretStore {
    fn get(&self, account: &str) -> AppResult<Option<String>> {
        Ok(self.entries.lock().unwrap().get(account).cloned())
    }
    fn set(&self, account: &str, value: &str) -> AppResult<()> {
        self.entries.lock().unwrap().insert(account.to_string(), value.to_string());
        Ok(())
    }
    fn delete(&self, account: &str) -> AppResult<()> {
        self.entries.lock().unwrap().remove(account);
        Ok(())
    }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemSecretStore;
impl SystemSecretStore {
    pub fn new() -> Self {
        Self
    }
    fn entry(account: &str) -> AppResult<keyring::Entry> {
        keyring::Entry::new(KEYRING_SERVICE, account).map_err(|err| credential_error("打开系统凭据", account, &err))
    }
}
fn credential_error(action: &str, account: &str, err: &impl std::fmt::Display) -> AppError {
    AppError::Storage(format!("{action}失败（{account}）：{err}"))
}
impl SecretStore for SystemSecretStore {
    fn get(&self, account: &str) -> AppResult<Option<String>> {
        match Self::entry(account)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(credential_error("读取系统凭据", account, &err)),
        }
    }
    fn set(&self, account: &str, value: &str) -> AppResult<()> {
        Self::entry(account)?.set_password(value).map_err(|err| credential_error("写入系统凭据", account, &err))
    }
    fn delete(&self, account: &str) -> AppResult<()> {
        match Self::entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(credential_error("删除系统凭据", account, &err)),
        }
    }
    fn available(&self) -> bool {
        match Self::entry("__probe__") {
            Ok(entry) => matches!(entry.get_password(), Ok(_) | Err(keyring::Error::NoEntry)),
            Err(_) => false,
        }
    }
}
type ApiKeyAccessor = fn(&mut Settings) -> &mut String;
pub const API_KEY_FIELDS: [(&str, ApiKeyAccessor); 11] = [
    (ACCOUNT_ASR_OPENAI, |s| &mut s.asr.openai.api_key),
    (ACCOUNT_TRANSLATION_DEEPL, |s| &mut s.translation.deepl.api_key),
    (ACCOUNT_TRANSLATION_MICROSOFT, |s| &mut s.translation.microsoft.api_key),
    (ACCOUNT_TRANSLATION_LLM, |s| &mut s.translation.llm.api_key),
    (ACCOUNT_TRANSLATION_LIBRETRANSLATE, |s| &mut s.translation.libretranslate.api_key),
    (ACCOUNT_TRANSLATION_BAIDU, |s| &mut s.translation.baidu.secret_key),
    (ACCOUNT_TRANSLATION_YOUDAO, |s| &mut s.translation.youdao.app_secret),
    (ACCOUNT_TRANSLATION_TENCENT, |s| &mut s.translation.tencent.secret_key),
    (ACCOUNT_TRANSLATION_AZURE, |s| &mut s.translation.azure.api_key),
    (ACCOUNT_TRANSLATION_VOLCENGINE, |s| &mut s.translation.volcengine.secret_key),
    (ACCOUNT_TRANSLATION_CUSTOM, |s| &mut s.translation.custom.api_key),
];
pub fn keep_stored_keys(stored: &Settings, draft: &mut Settings) {
    let mut stored_view = stored.clone();
    for (_, field) in API_KEY_FIELDS {
        let stored_key = field(&mut stored_view).clone();
        let incoming = field(draft);
        if incoming.trim().is_empty() {
            *incoming = stored_key;
        }
    }
}
pub fn clear_key_in_memory(settings: &mut Settings, account: &str) -> bool {
    let Some((_, field)) = API_KEY_FIELDS.iter().find(|(name, _)| *name == account) else {
        return false;
    };
    field(settings).clear();
    true
}
pub fn redact(settings: &Settings) -> Settings {
    let mut redacted = settings.clone();
    for (_, field) in API_KEY_FIELDS {
        field(&mut redacted).clear();
    }
    redacted
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hydration {
    pub needs_rewrite: bool,
}
pub fn hydrate(settings: &mut Settings, store: &dyn SecretStore) -> Hydration {
    let mut legacy_found = false;
    let mut migration_failed = false;
    for (account, field) in API_KEY_FIELDS {
        let legacy = std::mem::take(field(settings));
        legacy_found |= !legacy.is_empty();
        match store.get(account) {
            Ok(Some(stored)) if !stored.is_empty() => *field(settings) = stored,
            Ok(_) if legacy.is_empty() => {}
            Ok(_) => match store.set(account, &legacy) {
                Ok(()) => *field(settings) = legacy,
                Err(err) => {
                    log::warn!("迁移 API Key 到系统凭据库失败（{account}）：{err}");
                    *field(settings) = legacy;
                    migration_failed = true;
                }
            },
            Err(err) => {
                log::warn!("读取系统凭据失败（{account}），按空处理：{err}");
                migration_failed |= !legacy.is_empty();
            }
        }
    }
    Hydration { needs_rewrite: legacy_found && !migration_failed }
}
pub fn clear_all(store: &dyn SecretStore) -> AppResult<()> {
    for (account, _) in API_KEY_FIELDS {
        store.delete(account)?;
    }
    Ok(())
}
pub fn persist_diff(previous: &Settings, next: &Settings, store: &dyn SecretStore) -> AppResult<()> {
    let (mut previous_view, mut next_view) = (previous.clone(), next.clone());
    for (account, field) in API_KEY_FIELDS {
        let old = field(&mut previous_view).clone();
        let new = field(&mut next_view).clone();
        if old == new {
            continue;
        }
        if new.trim().is_empty() {
            store.delete(account)?;
        } else {
            store.set(account, &new)?;
        }
    }
    Ok(())
}
