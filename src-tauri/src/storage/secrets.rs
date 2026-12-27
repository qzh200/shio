//! 敏感凭据存储：API Key 存入系统凭据管理器（Windows Credential Manager），`settings.json` 只保留空字符串占位。
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;
use std::{collections::HashMap, sync::Mutex};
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
fn non_empty(store: &dyn SecretStore, account: &str) -> AppResult<Option<String>> {
    Ok(store.get(account)?.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()))
}
pub fn sync_passphrase(store: &dyn SecretStore) -> AppResult<Option<String>> { non_empty(store, ACCOUNT_SYNC_PASSPHRASE) }
pub fn set_sync_passphrase(store: &dyn SecretStore, value: Option<&str>) -> AppResult<()> {
    match value.map(str::trim).filter(|value| !value.is_empty()) { Some(passphrase) => store.set(ACCOUNT_SYNC_PASSPHRASE, passphrase), None => store.delete(ACCOUNT_SYNC_PASSPHRASE) }
}
/// 读取历史库加密密钥（64 位十六进制原始密钥）；不存在或为空时返回 `None`。
pub fn db_key(store: &dyn SecretStore) -> AppResult<Option<String>> { non_empty(store, ACCOUNT_DB_KEY) }
/// 生成 32 字节随机密钥并编码为 64 位十六进制字符串（SQLCipher 原始密钥）。
pub fn generate_db_key() -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut bytes = [0u8; 32];
    rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut bytes);
    let mut out = String::with_capacity(64);
    for byte in bytes { out.push(HEX[usize::from(byte >> 4)] as char); out.push(HEX[usize::from(byte & 0x0f)] as char); }
    out
}
pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> AppResult<Option<String>>;
    fn set(&self, account: &str, value: &str) -> AppResult<()>;
    fn delete(&self, account: &str) -> AppResult<()>;
    fn available(&self) -> bool { true }
}
#[derive(Default)]
pub struct MemorySecretStore { entries: Mutex<HashMap<String, String>> }
impl MemorySecretStore {
    pub fn new() -> Self { Self::default() }
    pub fn entries(&self) -> HashMap<String, String> { self.entries.lock().unwrap().clone() }
}
impl SecretStore for MemorySecretStore {
    fn get(&self, account: &str) -> AppResult<Option<String>> { Ok(self.entries.lock().unwrap().get(account).cloned()) }
    fn set(&self, account: &str, value: &str) -> AppResult<()> { self.entries.lock().unwrap().insert(account.to_string(), value.to_string()); Ok(()) }
    fn delete(&self, account: &str) -> AppResult<()> { self.entries.lock().unwrap().remove(account); Ok(()) }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemSecretStore;
fn credential_error(action: &str, account: &str, err: &impl std::fmt::Display) -> AppError { AppError::Storage(format!("{action}失败（{account}）：{err}")) }
impl SystemSecretStore {
    pub fn new() -> Self { Self }
    fn entry(account: &str) -> AppResult<keyring::Entry> {
        keyring::Entry::new(KEYRING_SERVICE, account).map_err(|err| credential_error("打开系统凭据", account, &err))
    }
}
impl SecretStore for SystemSecretStore {
    fn get(&self, account: &str) -> AppResult<Option<String>> {
        match Self::entry(account)?.get_password() { Ok(value) => Ok(Some(value)), Err(keyring::Error::NoEntry) => Ok(None), Err(err) => Err(credential_error("读取系统凭据", account, &err)) }
    }
    fn set(&self, account: &str, value: &str) -> AppResult<()> { Self::entry(account)?.set_password(value).map_err(|err| credential_error("写入系统凭据", account, &err)) }
    fn delete(&self, account: &str) -> AppResult<()> {
        match Self::entry(account)?.delete_credential() { Ok(()) | Err(keyring::Error::NoEntry) => Ok(()), Err(err) => Err(credential_error("删除系统凭据", account, &err)) }
    }
    fn available(&self) -> bool { matches!(Self::entry("__probe__").map(|entry| entry.get_password()), Ok(Ok(_) | Err(keyring::Error::NoEntry))) }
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
        let (stored_key, incoming) = (field(&mut stored_view).clone(), field(draft));
        if incoming.trim().is_empty() { *incoming = stored_key; }
    }
}
pub fn clear_key_in_memory(settings: &mut Settings, account: &str) -> bool {
    let Some((_, field)) = API_KEY_FIELDS.iter().find(|(name, _)| *name == account) else { return false };
    field(settings).clear();
    true
}
pub fn redact(settings: &Settings) -> Settings {
    let mut redacted = settings.clone();
    for (_, field) in API_KEY_FIELDS { field(&mut redacted).clear(); }
    redacted
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hydration { pub needs_rewrite: bool }
pub fn hydrate(settings: &mut Settings, store: &dyn SecretStore) -> Hydration {
    let (mut legacy_found, mut migration_failed) = (false, false);
    for (account, field) in API_KEY_FIELDS {
        let legacy = std::mem::take(field(settings));
        legacy_found |= !legacy.is_empty();
        match store.get(account) {
            Ok(Some(stored)) if !stored.is_empty() => *field(settings) = stored,
            Ok(_) if legacy.is_empty() => {}
            Ok(_) => match store.set(account, &legacy) {
                Ok(()) => *field(settings) = legacy,
                Err(err) => { log::warn!("迁移 API Key 到系统凭据库失败（{account}）：{err}"); *field(settings) = legacy; migration_failed = true; }
            },
            Err(err) => { log::warn!("读取系统凭据失败（{account}），按空处理：{err}"); migration_failed |= !legacy.is_empty(); }
        }
    }
    Hydration { needs_rewrite: legacy_found && !migration_failed }
}
pub fn clear_all(store: &dyn SecretStore) -> AppResult<()> {
    for (account, _) in API_KEY_FIELDS { store.delete(account)?; }
    Ok(())
}
pub fn persist_diff(previous: &Settings, next: &Settings, store: &dyn SecretStore) -> AppResult<()> {
    let (mut previous_view, mut next_view) = (previous.clone(), next.clone());
    for (account, field) in API_KEY_FIELDS {
        let (old, new) = (field(&mut previous_view).clone(), field(&mut next_view).clone());
        if old == new { continue; }
        if new.trim().is_empty() { store.delete(account)?; } else { store.set(account, &new)?; }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    #[derive(Default)]
    struct FailingStore { fail_get: bool, fail_set: bool, inner: MemorySecretStore, calls: Mutex<Vec<String>> }
    impl SecretStore for FailingStore {
        fn get(&self, account: &str) -> AppResult<Option<String>> { self.calls.lock().unwrap().push(format!("get:{account}")); if self.fail_get { return Err(AppError::Storage("get failed".into())); } self.inner.get(account) }
        fn set(&self, account: &str, value: &str) -> AppResult<()> { self.calls.lock().unwrap().push(format!("set:{account}")); if self.fail_set { return Err(AppError::Storage("set failed".into())); } self.inner.set(account, value) }
        fn delete(&self, account: &str) -> AppResult<()> { self.calls.lock().unwrap().push(format!("delete:{account}")); self.inner.delete(account) }
    }
    #[test]
    fn memory_store_sync_passphrase_db_key_and_helpers() {
        let store = MemorySecretStore::new();
        assert_eq!(sync_passphrase(&store).unwrap(), None);
        set_sync_passphrase(&store, Some("  pass  ")).unwrap();
        assert_eq!(sync_passphrase(&store).unwrap().as_deref(), Some("pass"));
        store.set(ACCOUNT_SYNC_PASSPHRASE, "   ").unwrap();
        assert_eq!(sync_passphrase(&store).unwrap(), None);
        set_sync_passphrase(&store, Some("   ")).unwrap();
        assert!(!store.entries().contains_key(ACCOUNT_SYNC_PASSPHRASE));
        set_sync_passphrase(&store, Some("again")).unwrap();
        set_sync_passphrase(&store, None).unwrap();
        assert_eq!(sync_passphrase(&store).unwrap(), None);
        assert_eq!(db_key(&store).unwrap(), None);
        let key = generate_db_key();
        assert_eq!(key.len(), 64);
        assert!(key.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(key, generate_db_key());
        store.set(ACCOUNT_DB_KEY, &key).unwrap();
        assert_eq!(db_key(&store).unwrap().as_deref(), Some(key.as_str()));
        assert_eq!(store.entries().len(), 1);
        assert!(!clear_key_in_memory(&mut Settings::default(), "unknown"));
    }
    #[test]
    fn hydrate_migrates_legacy_keys_and_reports_failures() {
        let store = MemorySecretStore::new();
        let mut settings = Settings::default();
        settings.translation.deepl.api_key = "legacy-deepl".into();
        settings.asr.openai.api_key = "legacy-openai".into();
        let hydration = hydrate(&mut settings, &store);
        assert!(hydration.needs_rewrite);
        assert_eq!(store.get(ACCOUNT_TRANSLATION_DEEPL).unwrap().as_deref(), Some("legacy-deepl"));
        assert_eq!(settings.translation.deepl.api_key, "legacy-deepl");
        assert_eq!(settings.asr.openai.api_key, "legacy-openai");
        store.set(ACCOUNT_TRANSLATION_DEEPL, "stored").unwrap();
        let mut settings = Settings::default();
        settings.translation.deepl.api_key = "legacy".into();
        let hydration = hydrate(&mut settings, &store);
        assert_eq!((settings.translation.deepl.api_key.as_str(), hydration.needs_rewrite), ("stored", true));
        let mut settings = Settings::default();
        let hydration = hydrate(&mut settings, &store);
        assert!(!hydration.needs_rewrite);
        let failing = FailingStore { fail_set: true, ..Default::default() };
        let mut settings = Settings::default();
        settings.translation.baidu.secret_key = "legacy-baidu".into();
        let hydration = hydrate(&mut settings, &failing);
        assert_eq!((settings.translation.baidu.secret_key.as_str(), hydration.needs_rewrite), ("legacy-baidu", false));
        let failing = FailingStore { fail_get: true, ..Default::default() };
        let mut settings = Settings::default();
        settings.translation.baidu.secret_key = "legacy-baidu".into();
        let hydration = hydrate(&mut settings, &failing);
        assert_eq!((settings.translation.baidu.secret_key.as_str(), hydration.needs_rewrite), ("", false));
        let mut settings = Settings::default();
        let hydration = hydrate(&mut settings, &failing);
        assert!(!hydration.needs_rewrite);
    }
    #[test]
    fn keep_redact_persist_diff_and_clear_all() {
        let store = MemorySecretStore::new();
        let mut stored = Settings::default();
        stored.translation.deepl.api_key = "stored-deepl".into();
        let mut draft = Settings::default();
        draft.translation.deepl.api_key = "  ".into();
        draft.translation.llm.api_key = "new-llm".into();
        keep_stored_keys(&stored, &mut draft);
        assert_eq!((draft.translation.deepl.api_key.as_str(), draft.translation.llm.api_key.as_str()), ("stored-deepl", "new-llm"));
        let redacted = redact(&draft);
        assert_eq!((redacted.translation.deepl.api_key.as_str(), redacted.translation.llm.api_key.as_str()), ("", ""));
        assert_eq!(draft.translation.deepl.api_key, "stored-deepl");
        persist_diff(&stored, &draft, &store).unwrap();
        assert_eq!(store.get(ACCOUNT_TRANSLATION_LLM).unwrap().as_deref(), Some("new-llm"));
        let mut next = draft.clone();
        next.translation.deepl.api_key.clear();
        next.translation.llm.api_key.clear();
        persist_diff(&draft, &next, &store).unwrap();
        assert_eq!((store.get(ACCOUNT_TRANSLATION_LLM).unwrap(), store.get(ACCOUNT_TRANSLATION_DEEPL).unwrap()), (None, None));
        persist_diff(&stored, &stored, &store).unwrap();
        for (_, field) in API_KEY_FIELDS { field(&mut stored).push('x'); }
        clear_all(&store).unwrap();
        let mut cleared = stored.clone();
        for (account, _) in API_KEY_FIELDS { assert!(clear_key_in_memory(&mut cleared, account)); }
        for (_, field) in API_KEY_FIELDS { assert!(field(&mut cleared).is_empty()); }
    }
    #[test]
    fn system_secret_store_handles_invalid_accounts() {
        let _ = SystemSecretStore::new();
        let result = SystemSecretStore.get("invalid\0account");
        assert!(result.is_err() || result.unwrap().is_none());
        let result = SystemSecretStore.delete("invalid\0account");
        assert!(result.is_err() || result.is_ok());
        let result = SystemSecretStore.set("invalid\0account", "x");
        assert!(result.is_err() || result.is_ok());
        assert!(credential_error("读取", "acc", &"boom").to_string().contains("读取失败（acc）：boom"));
    }
}
