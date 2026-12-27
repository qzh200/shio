//! 端到端加密同步包与加密备份的公共密码学：Argon2id 派生密钥 + AES-256-GCM；按 sync_id 合并去重。
use crate::domain::error::{AppError, AppResult};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::Argon2;
use chrono::{Local, SecondsFormat};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const SYNC_BUNDLE_VERSION: u32 = 1;
/// 加密备份文件魔数：`SHIOENC1` + 16 字节盐 + 12 字节 nonce + AES-256-GCM 密文。
pub const BACKUP_MAGIC: [u8; 8] = *b"SHIOENC1";
/// 加密同步文件魔数：`SHIOSYNC1` + 16 字节盐 + 12 字节 nonce + AES-256-GCM 密文。
pub const SYNC_MAGIC: [u8; 9] = *b"SHIOSYNC1";
pub const SYNC_FILE_NAME: &str = "shio-sync.enc";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBundle {
    pub version: u32,
    #[serde(default)]
    pub exported_at: String,
    #[serde(default)]
    pub sessions: Vec<SyncSession>,
    #[serde(default)]
    pub voiceprints: Vec<SyncVoiceprint>,
}

impl Default for SyncBundle {
    fn default() -> Self {
        Self { version: SYNC_BUNDLE_VERSION, exported_at: String::new(), sessions: Vec::new(), voiceprints: Vec::new() }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncSession {
    pub sync_id: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub source_lang: String,
    pub target_lang: String,
    pub title: Option<String>,
    pub favorite: bool,
    pub tags: Vec<String>,
    pub segments: Vec<SyncSegment>,
    pub bookmarks: Vec<SyncBookmark>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncSegment {
    pub ts_ms: i64,
    pub original: String,
    pub translated: Option<String>,
    pub translated_secondary: Option<String>,
    pub detected_lang: Option<String>,
    pub target_lang: Option<String>,
    pub speaker: Option<String>,
    pub duration_ms: u32,
    pub latency_ms: u32,
    pub translated_extra: Vec<String>,
    pub edited: bool,
    pub translation_skipped: bool,
    pub asr_ms: u32,
    pub translate_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncBookmark {
    pub ts_ms: i64,
    pub label: String,
    pub created_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncVoiceprint {
    pub name: String,
    /// f32 小端字节的十六进制编码。
    pub embedding: String,
    pub created_at: String,
}

fn derive_key(passphrase: &str, salt: &[u8]) -> AppResult<[u8; 32]> {
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|err| AppError::coded("crypto.kdf_failed", format!("口令密钥派生失败：{err}")))?;
    Ok(key)
}

/// 以 `magic || salt || nonce || ciphertext` 格式加密任意字节。
pub fn encrypt_with_passphrase(magic: &[u8], passphrase: &str, plaintext: &[u8]) -> AppResult<Vec<u8>> {
    let mut salt = [0u8; SALT_LEN];
    let mut nonce = [0u8; NONCE_LEN];
    let mut rng = rand::thread_rng();
    rng.fill_bytes(&mut salt);
    rng.fill_bytes(&mut nonce);
    let key = derive_key(passphrase, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|err| AppError::coded("crypto.encrypt_failed", format!("初始化加密器失败：{err}")))?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext)
        .map_err(|_| AppError::coded("crypto.encrypt_failed", "加密失败".to_string()))?;
    let mut out = Vec::with_capacity(magic.len() + SALT_LEN + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(magic);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

pub fn has_magic(data: &[u8], magic: &[u8]) -> bool {
    data.len() >= magic.len() && &data[..magic.len()] == magic
}
/// 解密；魔数不符、口令错误或密文损坏统一返回 `bad_code` 编码错误。
pub fn decrypt_with_passphrase(magic: &[u8], passphrase: &str, data: &[u8], bad_code: &str, bad_message: &str) -> AppResult<Vec<u8>> {
    let magic_len = magic.len();
    if data.len() < magic_len + SALT_LEN + NONCE_LEN || &data[..magic_len] != magic {
        return Err(AppError::coded(bad_code, bad_message));
    }
    let salt = &data[magic_len..magic_len + SALT_LEN];
    let nonce = &data[magic_len + SALT_LEN..magic_len + SALT_LEN + NONCE_LEN];
    let ciphertext = &data[magic_len + SALT_LEN + NONCE_LEN..];
    let key = derive_key(passphrase, salt).map_err(|_| AppError::coded(bad_code, bad_message))?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| AppError::coded(bad_code, bad_message))?;
    cipher.decrypt(Nonce::from_slice(nonce), ciphertext).map_err(|_| AppError::coded(bad_code, bad_message))
}

pub fn encode_sync_bundle(bundle: &SyncBundle, passphrase: &str) -> AppResult<Vec<u8>> {
    let json = serde_json::to_vec_pretty(bundle)?;
    encrypt_with_passphrase(&SYNC_MAGIC, passphrase, &json)
}

pub fn decode_sync_bundle(passphrase: &str, data: &[u8]) -> AppResult<SyncBundle> {
    if !has_magic(data, &SYNC_MAGIC) {
        return Err(AppError::Validation("同步文件格式无效".into()));
    }
    let plain = decrypt_with_passphrase(&SYNC_MAGIC, passphrase, data, "sync.bad_passphrase", "同步口令错误或文件已损坏")?;
    let bundle: SyncBundle = serde_json::from_slice(&plain).map_err(|err| AppError::Validation(format!("同步文件内容无效：{err}")))?;
    if bundle.version != SYNC_BUNDLE_VERSION {
        return Err(AppError::Validation(format!("不支持的同步版本：{}", bundle.version)));
    }
    Ok(bundle)
}

/// 合并本地与远端同步包：按 `sync_id` 去重（本地优先），声纹按 `name + embedding` 去重，输出顺序确定。
pub fn merge_bundles(local: &SyncBundle, remote: &SyncBundle) -> SyncBundle {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut sessions: Vec<SyncSession> = Vec::new();
    for session in local.sessions.iter().chain(remote.sessions.iter()) {
        let sync_id = session.sync_id.trim();
        if sync_id.is_empty() || !seen.insert(sync_id.to_string()) {
            continue;
        }
        let mut merged = session.clone();
        merged.sync_id = sync_id.to_string();
        sessions.push(merged);
    }
    sessions.sort_by(|a, b| a.started_at.cmp(&b.started_at).then_with(|| a.sync_id.cmp(&b.sync_id)));

    let mut seen_voiceprints: BTreeSet<(String, String)> = BTreeSet::new();
    let mut voiceprints = Vec::new();
    for voiceprint in local.voiceprints.iter().chain(remote.voiceprints.iter()) {
        let name = voiceprint.name.trim().to_string();
        let embedding = voiceprint.embedding.trim().to_ascii_lowercase();
        if name.is_empty() || embedding.is_empty() || !seen_voiceprints.insert((name.clone(), embedding.clone())) {
            continue;
        }
        voiceprints.push(SyncVoiceprint { name, embedding, created_at: voiceprint.created_at.clone() });
    }
    SyncBundle {
        version: SYNC_BUNDLE_VERSION,
        exported_at: Local::now().to_rfc3339_opts(SecondsFormat::Secs, false),
        sessions,
        voiceprints,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_session(sync_id: &str, started_at: &str, original: &str) -> SyncSession {
        SyncSession {
            sync_id: sync_id.into(),
            started_at: started_at.into(),
            source_lang: "en".into(),
            target_lang: "zh-CN".into(),
            title: Some(original.into()),
            tags: vec!["会议".into()],
            segments: vec![SyncSegment { ts_ms: 1_000, original: original.into(), translated: Some("译文".into()), duration_ms: 500, ..Default::default() }],
            ..Default::default()
        }
    }

    #[test]
    fn crypto_roundtrip_and_wrong_passphrase_errors() {
        let plaintext = b"secret payload \x00\x01\xff";
        let encrypted = encrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", plaintext).unwrap();
        assert!(has_magic(&encrypted, &BACKUP_MAGIC));
        assert!(!has_magic(&encrypted, &SYNC_MAGIC));
        assert_ne!(&encrypted[24..], plaintext);
        let decrypted = decrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", &encrypted, "backup.bad_passphrase", "备份口令错误").unwrap();
        assert_eq!(decrypted, plaintext);

        // 两次加密使用随机盐与 nonce，密文不同
        let encrypted_again = encrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", plaintext).unwrap();
        assert_ne!(encrypted, encrypted_again);

        let wrong = decrypt_with_passphrase(&BACKUP_MAGIC, "wrong", &encrypted, "backup.bad_passphrase", "备份口令错误").unwrap_err();
        assert_eq!(wrong.code(), "backup.bad_passphrase");

        let mut tampered = encrypted.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xff;
        let tampered_err = decrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", &tampered, "backup.bad_passphrase", "备份口令错误").unwrap_err();
        assert_eq!(tampered_err.code(), "backup.bad_passphrase");

        let truncated = decrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", b"SHIO", "backup.bad_passphrase", "备份口令错误").unwrap_err();
        assert_eq!(truncated.code(), "backup.bad_passphrase");
    }

    #[test]
    fn sync_bundle_encode_decode_roundtrip_and_wrong_passphrase() {
        let bundle = SyncBundle {
            version: SYNC_BUNDLE_VERSION,
            exported_at: "2026-12-26T10:00:00+08:00".into(),
            sessions: vec![sample_session("sync-a", "2026-12-26T09:00:00+08:00", "hello")],
            voiceprints: vec![SyncVoiceprint { name: "Alice".into(), embedding: "00ff".into(), created_at: "2026-12-26T09:00:00+08:00".into() }],
        };
        let encoded = encode_sync_bundle(&bundle, "pass-123").unwrap();
        assert!(has_magic(&encoded, &SYNC_MAGIC));
        let decoded = decode_sync_bundle("pass-123", &encoded).unwrap();
        assert_eq!(decoded, bundle);

        let err = decode_sync_bundle("wrong", &encoded).unwrap_err();
        assert_eq!(err.code(), "sync.bad_passphrase");
        let err = decode_sync_bundle("pass-123", b"SHIOENC1-not-sync").unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn merge_bundles_dedupes_by_sync_id_prefers_local_and_sorts() {
        let mut local_session = sample_session("sync-b", "2026-12-26T10:00:00+08:00", "local-b");
        local_session.title = Some("本地标题".into());
        let local = SyncBundle {
            sessions: vec![local_session.clone(), sample_session("sync-a", "2026-12-26T09:00:00+08:00", "local-a")],
            voiceprints: vec![SyncVoiceprint { name: "Alice".into(), embedding: "AA".into(), created_at: String::new() }],
            ..Default::default()
        };
        let remote = SyncBundle {
            sessions: vec![
                sample_session("sync-b", "2026-12-26T10:00:00+08:00", "remote-b"),
                sample_session("sync-c", "2026-12-26T11:00:00+08:00", "remote-c"),
                sample_session("", "2026-12-26T12:00:00+08:00", "empty-id"),
            ],
            voiceprints: vec![
                SyncVoiceprint { name: "Alice".into(), embedding: "aa".into(), created_at: String::new() },
                SyncVoiceprint { name: "Bob".into(), embedding: "BB".into(), created_at: String::new() },
            ],
            ..Default::default()
        };
        let merged = merge_bundles(&local, &remote);
        assert_eq!(merged.sessions.iter().map(|s| s.sync_id.as_str()).collect::<Vec<_>>(), vec!["sync-a", "sync-b", "sync-c"]);
        let b = merged.sessions.iter().find(|s| s.sync_id == "sync-b").unwrap();
        assert_eq!(b.title.as_deref(), Some("本地标题"), "重复 sync_id 保留本地版本");
        assert_eq!(merged.sessions.iter().find(|s| s.sync_id == "sync-a").unwrap().title.as_deref(), Some("local-a"));
        assert_eq!(merged.voiceprints.len(), 2);
        assert_eq!(merged.voiceprints[0].name, "Alice");
        assert_eq!(merged.voiceprints[0].embedding, "aa");
        assert_eq!(merged.voiceprints[1].name, "Bob");

        // 合并结果与顺序无关（重复合并幂等）
        let again = merge_bundles(&merged, &remote);
        assert_eq!(again.sessions.iter().map(|s| s.sync_id.as_str()).collect::<Vec<_>>(), vec!["sync-a", "sync-b", "sync-c"]);
        assert_eq!(again.voiceprints.len(), 2);
    }
}
