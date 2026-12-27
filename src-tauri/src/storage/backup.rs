//! 加密备份的公共密码学：Argon2id 派生密钥 + AES-256-GCM。
use crate::domain::error::{AppError, AppResult};
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::Argon2;
use rand::RngCore;
/// 加密备份文件魔数：`SHIOENC1` + 16 字节盐 + 12 字节 nonce + AES-256-GCM 密文。
pub const BACKUP_MAGIC: [u8; 8] = *b"SHIOENC1";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 12;
fn derive_key(passphrase: &str, salt: &[u8]) -> AppResult<[u8; 32]> {
    let mut key = [0u8; 32];
    Argon2::default().hash_password_into(passphrase.as_bytes(), salt, &mut key).map_err(|err| AppError::coded("crypto.kdf_failed", format!("口令密钥派生失败：{err}")))?;
    Ok(key)
}
/// 以 `magic || salt || nonce || ciphertext` 格式加密任意字节。
pub fn encrypt_with_passphrase(magic: &[u8], passphrase: &str, plaintext: &[u8]) -> AppResult<Vec<u8>> {
    let (mut salt, mut nonce, mut rng) = ([0u8; SALT_LEN], [0u8; NONCE_LEN], rand::thread_rng());
    rng.fill_bytes(&mut salt); rng.fill_bytes(&mut nonce);
    let key = derive_key(passphrase, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|err| AppError::coded("crypto.encrypt_failed", format!("初始化加密器失败：{err}")))?;
    let ciphertext = cipher.encrypt(Nonce::from_slice(&nonce), plaintext).map_err(|_| AppError::coded("crypto.encrypt_failed", "加密失败".to_string()))?;
    let mut out = Vec::with_capacity(magic.len() + SALT_LEN + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(magic); out.extend_from_slice(&salt); out.extend_from_slice(&nonce); out.extend_from_slice(&ciphertext);
    Ok(out)
}
pub fn has_magic(data: &[u8], magic: &[u8]) -> bool { data.len() >= magic.len() && &data[..magic.len()] == magic }
/// 解密；魔数不符、口令错误或密文损坏统一返回 `bad_code` 编码错误。
pub fn decrypt_with_passphrase(magic: &[u8], passphrase: &str, data: &[u8], bad_code: &str, bad_message: &str) -> AppResult<Vec<u8>> {
    let magic_len = magic.len();
    if data.len() < magic_len + SALT_LEN + NONCE_LEN || &data[..magic_len] != magic { return Err(AppError::coded(bad_code, bad_message)); }
    let salt = &data[magic_len..magic_len + SALT_LEN];
    let nonce = &data[magic_len + SALT_LEN..magic_len + SALT_LEN + NONCE_LEN];
    let ciphertext = &data[magic_len + SALT_LEN + NONCE_LEN..];
    let key = derive_key(passphrase, salt).map_err(|_| AppError::coded(bad_code, bad_message))?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| AppError::coded(bad_code, bad_message))?;
    cipher.decrypt(Nonce::from_slice(nonce), ciphertext).map_err(|_| AppError::coded(bad_code, bad_message))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn crypto_roundtrip_and_tamper_errors() {
        let plaintext = b"secret payload \x00\x01\xff"; let encrypted = encrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", plaintext).unwrap(); assert!(has_magic(&encrypted, &BACKUP_MAGIC) && !has_magic(&encrypted, b"SHIOENC0") && &encrypted[24..] != plaintext);
        assert!(decrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", &encrypted, "backup.bad_passphrase", "备份口令错误").unwrap() == plaintext); assert_ne!(encrypted, encrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", plaintext).unwrap());
        assert_eq!(decrypt_with_passphrase(&BACKUP_MAGIC, "wrong", &encrypted, "backup.bad_passphrase", "备份口令错误").unwrap_err().code(), "backup.bad_passphrase");
        let mut tampered = encrypted.clone(); let last = tampered.len() - 1; tampered[last] ^= 0xff; assert!(decrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", &tampered, "backup.bad_passphrase", "备份口令错误").is_err() && decrypt_with_passphrase(&BACKUP_MAGIC, "correct horse", b"SHIO", "backup.bad_passphrase", "备份口令错误").is_err());
    }
}
