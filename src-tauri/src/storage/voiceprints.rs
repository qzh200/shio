//! 声纹向量工具：f32 小端字节编解码与余弦相似度最佳匹配。

/// 将 f32 向量编码为小端字节（存入 `segments.speaker_embedding` / `voiceprints.embedding`）。
pub fn embedding_to_bytes(embedding: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(embedding.len() * 4);
    for value in embedding {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

/// 将小端字节解码为 f32 向量；尾部不足 4 字节的残余忽略。
pub fn embedding_from_bytes(bytes: &[u8]) -> Vec<f32> {
    bytes.chunks_exact(4).map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])).collect()
}

/// 余弦相似度；维度不同或零向量返回 0。
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let (mut dot, mut norm_a, mut norm_b) = (0.0f32, 0.0f32, 0.0f32);
    for (x, y) in a.iter().zip(b) {
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }
    let denom = norm_a.sqrt() * norm_b.sqrt();
    if denom <= f32::EPSILON {
        0.0
    } else {
        dot / denom
    }
}

/// 在 `(name, embedding_bytes)` 候选中找到余弦相似度最高且不低于 `threshold` 的声纹名。
pub fn best_match<'a>(embedding: &[f32], candidates: impl IntoIterator<Item = (&'a str, &'a [u8])>, threshold: f32) -> Option<String> {
    if embedding.is_empty() {
        return None;
    }
    let mut best: Option<(f32, &str)> = None;
    for (name, bytes) in candidates {
        let stored = embedding_from_bytes(bytes);
        let similarity = cosine_similarity(embedding, &stored);
        if similarity >= threshold && best.is_none_or(|(score, _)| similarity > score) {
            best = Some((similarity, name));
        }
    }
    best.map(|(_, name)| name.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedding_roundtrips_f32_le_bytes() {
        let embedding = vec![0.5f32, -1.25, 0.0, 3.5];
        let bytes = embedding_to_bytes(&embedding);
        assert_eq!(bytes.len(), 16);
        assert_eq!(&bytes[..4], &0.5f32.to_le_bytes());
        assert_eq!(embedding_from_bytes(&bytes), embedding);
        assert_eq!(embedding_from_bytes(&[1, 2, 3]), Vec::<f32>::new());
    }

    #[test]
    fn cosine_similarity_handles_identical_orthogonal_and_invalid_vectors() {
        let a = [1.0, 0.0, 0.0];
        let b = [0.0, 1.0, 0.0];
        assert!((cosine_similarity(&a, &a) - 1.0).abs() < 1e-6);
        assert!(cosine_similarity(&a, &b).abs() < 1e-6);
        assert_eq!(cosine_similarity(&a, &[1.0, 0.0]), 0.0);
        assert_eq!(cosine_similarity(&[], &[]), 0.0);
        assert_eq!(cosine_similarity(&[0.0, 0.0], &[0.0, 0.0]), 0.0);
    }

    #[test]
    fn best_match_respects_threshold_and_picks_highest_score() {
        let alice = embedding_to_bytes(&[1.0, 0.0]);
        let bob = embedding_to_bytes(&[0.0, 1.0]);
        let candidates = [("Alice", alice.as_slice()), ("Bob", bob.as_slice())];
        assert_eq!(best_match(&[0.9, 0.1], candidates, 0.8).as_deref(), Some("Alice"));
        assert_eq!(best_match(&[0.1, 0.9], candidates, 0.8).as_deref(), Some("Bob"));
        assert_eq!(best_match(&[0.0, 0.0], candidates, 0.8), None);
        assert_eq!(best_match(&[0.7, 0.7], candidates, 0.9), None);
        assert_eq!(best_match(&[], candidates, 0.0), None);
    }
}
