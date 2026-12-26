//! 敏感凭据存储：API Key 存入系统凭据管理器（Windows Credential Manager），
//! `settings.json` 只保留空字符串占位。

use std::collections::HashMap;
use std::sync::Mutex;

use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::Settings;

/// 系统凭据服务名（与 `tauri.conf.json` 的 identifier 一致）。
pub const KEYRING_SERVICE: &str = "com.shio.translator";

pub const ACCOUNT_ASR_OPENAI: &str = "asr.openai.apiKey";
pub const ACCOUNT_TRANSLATION_DEEPL: &str = "translation.deepl.apiKey";
pub const ACCOUNT_TRANSLATION_MICROSOFT: &str = "translation.microsoft.apiKey";
pub const ACCOUNT_TRANSLATION_LLM: &str = "translation.llm.apiKey";
pub const ACCOUNT_TRANSLATION_LIBRETRANSLATE: &str = "translation.libretranslate.apiKey";

/// 凭据读写抽象：生产环境用系统凭据库，测试用内存实现。
pub trait SecretStore: Send + Sync {
    /// 读取凭据；不存在返回 `Ok(None)`。
    fn get(&self, account: &str) -> AppResult<Option<String>>;
    /// 写入或覆盖凭据。
    fn set(&self, account: &str, value: &str) -> AppResult<()>;
    /// 删除凭据；不存在视为成功。
    fn delete(&self, account: &str) -> AppResult<()>;
}

/// 进程内内存凭据库，仅用于测试与无钥匙串环境。
#[derive(Default)]
pub struct MemorySecretStore {
    entries: Mutex<HashMap<String, String>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// 当前条目快照（按账号名排序前返回），便于测试校验。
    pub fn entries(&self) -> HashMap<String, String> {
        self.entries.lock().unwrap().clone()
    }
}

impl SecretStore for MemorySecretStore {
    fn get(&self, account: &str) -> AppResult<Option<String>> {
        Ok(self.entries.lock().unwrap().get(account).cloned())
    }

    fn set(&self, account: &str, value: &str) -> AppResult<()> {
        self.entries
            .lock()
            .unwrap()
            .insert(account.to_string(), value.to_string());
        Ok(())
    }

    fn delete(&self, account: &str) -> AppResult<()> {
        self.entries.lock().unwrap().remove(account);
        Ok(())
    }
}

/// 系统凭据库实现（Windows Credential Manager / macOS Keychain / Linux Secret Service）。
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemSecretStore;

impl SystemSecretStore {
    pub fn new() -> Self {
        Self
    }

    fn entry(account: &str) -> AppResult<keyring::Entry> {
        keyring::Entry::new(KEYRING_SERVICE, account)
            .map_err(|err| credential_error("打开系统凭据", account, &err))
    }
}

fn credential_error(action: &str, account: &str, err: &impl std::fmt::Display) -> AppError {
    AppError::Storage(format!("{action}失败（{account}）：{err}"))
}

impl SecretStore for SystemSecretStore {
    fn get(&self, account: &str) -> AppResult<Option<String>> {
        let entry = Self::entry(account)?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(credential_error("读取系统凭据", account, &err)),
        }
    }

    fn set(&self, account: &str, value: &str) -> AppResult<()> {
        let entry = Self::entry(account)?;
        entry
            .set_password(value)
            .map_err(|err| credential_error("写入系统凭据", account, &err))
    }

    fn delete(&self, account: &str) -> AppResult<()> {
        let entry = Self::entry(account)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(credential_error("删除系统凭据", account, &err)),
        }
    }
}

type ApiKeyAccessor = fn(&mut Settings) -> &mut String;

fn asr_openai_api_key(settings: &mut Settings) -> &mut String {
    &mut settings.asr.openai.api_key
}

fn deepl_api_key(settings: &mut Settings) -> &mut String {
    &mut settings.translation.deepl.api_key
}

fn microsoft_api_key(settings: &mut Settings) -> &mut String {
    &mut settings.translation.microsoft.api_key
}

fn llm_api_key(settings: &mut Settings) -> &mut String {
    &mut settings.translation.llm.api_key
}

fn libretranslate_api_key(settings: &mut Settings) -> &mut String {
    &mut settings.translation.libretranslate.api_key
}

/// 所有需要进入系统凭据库的 API Key 字段：`(账号名, 字段访问器)`。
pub const API_KEY_FIELDS: [(&str, ApiKeyAccessor); 5] = [
    (ACCOUNT_ASR_OPENAI, asr_openai_api_key),
    (ACCOUNT_TRANSLATION_DEEPL, deepl_api_key),
    (ACCOUNT_TRANSLATION_MICROSOFT, microsoft_api_key),
    (ACCOUNT_TRANSLATION_LLM, llm_api_key),
    (ACCOUNT_TRANSLATION_LIBRETRANSLATE, libretranslate_api_key),
];

/// 草稿/补丁语义：传入的 API Key 为空或纯空白时保留已保存的密钥。
pub fn keep_stored_keys(stored: &Settings, draft: &mut Settings) {
    let mut stored_view = stored.clone();
    for (_, field) in API_KEY_FIELDS {
        let stored_key = field(&mut stored_view);
        let incoming = field(draft);
        if incoming.trim().is_empty() {
            *incoming = stored_key.clone();
        }
    }
}

/// 清除内存设置中指定账号的 API Key 字段（不影响凭据库）。
pub fn clear_key_in_memory(settings: &mut Settings, account: &str) -> bool {
    for (name, field) in API_KEY_FIELDS {
        if name == account {
            field(settings).clear();
            return true;
        }
    }
    false
}

/// 返回脱敏副本：所有 API Key 置空，其余字段保持不变。
pub fn redact(settings: &Settings) -> Settings {
    let mut redacted = settings.clone();
    for (_, field) in API_KEY_FIELDS {
        field(&mut redacted).clear();
    }
    redacted
}

/// 从系统凭据库水合 API Key；旧版 `settings.json` 中的明文 Key 会迁移进凭据库。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hydration {
    /// 是否需要用脱敏内容重写 `settings.json`。
    pub needs_rewrite: bool,
}

/// 读取凭据并填入设置；凭据库读取失败只记录日志并按空处理，不阻塞启动。
///
/// 旧文件中存在明文 Key 时：若凭据库尚无条目则写入凭据库；若凭据库已有条目则以凭据库为准。
/// 任意一个旧明文 Key 迁移失败时保留内存明文且不要求重写文件，避免数据丢失。
pub fn hydrate(settings: &mut Settings, store: &dyn SecretStore) -> Hydration {
    let mut legacy_found = false;
    let mut migration_failed = false;
    for (account, field) in API_KEY_FIELDS {
        let legacy = std::mem::take(field(settings));
        let has_legacy = !legacy.is_empty();
        if has_legacy {
            legacy_found = true;
        }
        match store.get(account) {
            Ok(Some(stored)) if !stored.is_empty() => {
                *field(settings) = stored;
            }
            Ok(_) => {
                if !has_legacy {
                    continue;
                }
                match store.set(account, &legacy) {
                    Ok(()) => *field(settings) = legacy,
                    Err(err) => {
                        log::warn!("迁移 API Key 到系统凭据库失败（{account}）：{err}");
                        *field(settings) = legacy;
                        migration_failed = true;
                    }
                }
            }
            Err(err) => {
                log::warn!("读取系统凭据失败（{account}），按空处理：{err}");
                *field(settings) = String::new();
                if has_legacy {
                    migration_failed = true;
                }
            }
        }
    }
    Hydration {
        needs_rewrite: legacy_found && !migration_failed,
    }
}

/// 删除所有受管 API Key 凭据（恢复默认时使用）。
pub fn clear_all(store: &dyn SecretStore) -> AppResult<()> {
    for (account, _) in API_KEY_FIELDS {
        store.delete(account)?;
    }
    Ok(())
}

/// 将 `previous` 到 `next` 之间变化的 API Key 同步到凭据库：
/// 清空（或纯空白）→ 删除条目；非空 → 写入条目；未变化则跳过。
/// 写入/删除失败会向上返回错误，调用方据此中止保存。
pub fn persist_diff(
    previous: &Settings,
    next: &Settings,
    store: &dyn SecretStore,
) -> AppResult<()> {
    let mut previous_view = previous.clone();
    let mut next_view = next.clone();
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

#[cfg(test)]
mod tests {
    use super::*;

    struct FailingStore;

    impl SecretStore for FailingStore {
        fn get(&self, _account: &str) -> AppResult<Option<String>> {
            Err(AppError::Storage("凭据库不可用".into()))
        }
        fn set(&self, _account: &str, _value: &str) -> AppResult<()> {
            Err(AppError::Storage("凭据库不可用".into()))
        }
        fn delete(&self, _account: &str) -> AppResult<()> {
            Err(AppError::Storage("凭据库不可用".into()))
        }
    }

    fn with_keys() -> Settings {
        let mut settings = Settings::default();
        settings.asr.openai.api_key = "sk-asr".into();
        settings.translation.deepl.api_key = "deepl-key".into();
        settings.translation.microsoft.api_key = "ms-key".into();
        settings.translation.llm.api_key = "llm-key".into();
        settings.translation.libretranslate.api_key = "lt-key".into();
        settings
    }

    #[test]
    fn redact_clears_every_api_key_only() {
        let settings = with_keys();
        let redacted = redact(&settings);
        for (_, field) in API_KEY_FIELDS {
            let mut copy = redacted.clone();
            assert!(field(&mut copy).is_empty());
        }
        assert_eq!(
            redacted.translation.target_language,
            settings.translation.target_language
        );
        assert_eq!(redacted.general, settings.general);

        let json = serde_json::to_string(&redact(&settings)).unwrap();
        for secret in ["sk-asr", "deepl-key", "ms-key", "llm-key", "lt-key"] {
            assert!(
                !json.contains(&format!("\"{secret}\"")),
                "脱敏 JSON 不能包含密钥"
            );
        }
    }

    #[test]
    fn hydrate_reads_keys_from_store() {
        let store = MemorySecretStore::new();
        store.set(ACCOUNT_ASR_OPENAI, "stored-asr").unwrap();
        store.set(ACCOUNT_TRANSLATION_LLM, "stored-llm").unwrap();

        let mut settings = Settings::default();
        let outcome = hydrate(&mut settings, &store);
        assert!(!outcome.needs_rewrite);
        assert_eq!(settings.asr.openai.api_key, "stored-asr");
        assert_eq!(settings.translation.llm.api_key, "stored-llm");
        assert_eq!(settings.translation.deepl.api_key, "");
    }

    #[test]
    fn hydrate_migrates_legacy_plaintext_keys_into_store() {
        let store = MemorySecretStore::new();
        let mut settings = with_keys();

        let outcome = hydrate(&mut settings, &store);
        assert!(outcome.needs_rewrite);
        assert_eq!(
            store.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref(),
            Some("sk-asr")
        );
        assert_eq!(
            store.get(ACCOUNT_TRANSLATION_DEEPL).unwrap().as_deref(),
            Some("deepl-key")
        );
        assert_eq!(
            store.get(ACCOUNT_TRANSLATION_MICROSOFT).unwrap().as_deref(),
            Some("ms-key")
        );
        assert_eq!(
            store.get(ACCOUNT_TRANSLATION_LLM).unwrap().as_deref(),
            Some("llm-key")
        );
        assert_eq!(
            store
                .get(ACCOUNT_TRANSLATION_LIBRETRANSLATE)
                .unwrap()
                .as_deref(),
            Some("lt-key")
        );
        // 内存中保留水合后的密钥，脱敏落盘后文件不含明文。
        assert_eq!(settings.asr.openai.api_key, "sk-asr");
        let persisted = serde_json::to_string(&redact(&settings)).unwrap();
        assert!(!persisted.contains("sk-asr"));
        assert!(!persisted.contains("\"deepl-key\""));

        // 再次水合不再需要重写文件。
        let mut reloaded = Settings::default();
        let outcome = hydrate(&mut reloaded, &store);
        assert!(!outcome.needs_rewrite);
        assert_eq!(reloaded.asr.openai.api_key, "sk-asr");
    }

    #[test]
    fn persist_diff_sets_updates_and_deletes_cleared_keys() {
        let store = MemorySecretStore::new();
        let previous = Settings::default();
        let mut next = Settings::default();
        next.translation.deepl.api_key = "new-deepl".into();
        next.asr.openai.api_key = "new-asr".into();
        persist_diff(&previous, &next, &store).unwrap();
        assert_eq!(
            store.get(ACCOUNT_TRANSLATION_DEEPL).unwrap().as_deref(),
            Some("new-deepl")
        );
        assert_eq!(
            store.get(ACCOUNT_ASR_OPENAI).unwrap().as_deref(),
            Some("new-asr")
        );

        // 未变化时跳过写入（即使使用失败的凭据库也不报错）。
        persist_diff(&next, &next.clone(), &FailingStore).unwrap();

        // 清空 Key 会删除对应条目。
        let mut cleared = next.clone();
        cleared.translation.deepl.api_key = String::new();
        cleared.asr.openai.api_key = "   ".into();
        persist_diff(&next, &cleared, &store).unwrap();
        assert_eq!(store.get(ACCOUNT_TRANSLATION_DEEPL).unwrap(), None);
        assert_eq!(store.get(ACCOUNT_ASR_OPENAI).unwrap(), None);

        // 写入失败向上返回错误。
        let mut failed = cleared.clone();
        failed.translation.llm.api_key = "x".into();
        let err = persist_diff(&cleared, &failed, &FailingStore).unwrap_err();
        assert!(matches!(err, AppError::Storage(_)));
    }

    #[test]
    fn clear_all_deletes_every_managed_entry() {
        let store = with_keys();
        let memory = MemorySecretStore::new();
        persist_diff(&Settings::default(), &store, &memory).unwrap();
        assert_eq!(memory.entries().len(), 5);
        clear_all(&memory).unwrap();
        assert!(memory.entries().is_empty());
        // 幂等：再次清空仍成功。
        clear_all(&memory).unwrap();

        let err = clear_all(&FailingStore).unwrap_err();
        assert!(matches!(err, AppError::Storage(_)));
    }

    #[test]
    fn hydrate_continues_empty_when_store_read_fails() {
        let mut settings = with_keys();
        let outcome = hydrate(&mut settings, &FailingStore);
        assert!(!outcome.needs_rewrite);
        for (_, field) in API_KEY_FIELDS {
            assert!(field(&mut settings).is_empty());
        }
    }
}
