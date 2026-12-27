//! 声纹向量工具：f32 小端字节编解码与余弦相似度最佳匹配。

pub fn embedding_to_bytes(embedding: &[f32]) -> Vec<u8> { embedding.iter().flat_map(|value| value.to_le_bytes()).collect() }
pub fn embedding_from_bytes(bytes: &[u8]) -> Vec<f32> { bytes.chunks_exact(4).map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])).collect() }
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.is_empty() || a.len() != b.len() { return 0.0; }
    let (mut dot, mut norm_a, mut norm_b) = (0.0f32, 0.0f32, 0.0f32);
    for (x, y) in a.iter().zip(b) { dot += x * y; norm_a += x * x; norm_b += y * y; }
    let denom = norm_a.sqrt() * norm_b.sqrt();
    if denom <= f32::EPSILON { 0.0 } else { dot / denom }
}
pub fn best_match<'a>(embedding: &[f32], candidates: impl IntoIterator<Item = (&'a str, &'a [u8])>, threshold: f32) -> Option<String> {
    if embedding.is_empty() { return None; }
    let mut best: Option<(f32, &str)> = None;
    for (name, bytes) in candidates {
        let similarity = cosine_similarity(embedding, &embedding_from_bytes(bytes));
        if similarity >= threshold && best.is_none_or(|(score, _)| similarity > score) { best = Some((similarity, name)); }
    }
    best.map(|(_, name)| name.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedding_roundtrip_cosine_and_best_match() { let embedding = vec![0.5f32, -1.25, 0.0, 3.5]; let bytes = embedding_to_bytes(&embedding); assert_eq!((bytes.len(), &bytes[..4], embedding_from_bytes(&bytes), embedding_from_bytes(&[1, 2, 3])), (16, &0.5f32.to_le_bytes()[..], embedding, Vec::new()));
        let (a, b) = ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0]); assert!((cosine_similarity(&a, &a) - 1.0).abs() < 1e-6 && cosine_similarity(&a, &b).abs() < 1e-6);
        assert_eq!((cosine_similarity(&a, &[1.0, 0.0]), cosine_similarity(&[], &[]), cosine_similarity(&[0.0, 0.0], &[0.0, 0.0])), (0.0, 0.0, 0.0));
        let (alice, bob) = (embedding_to_bytes(&[1.0, 0.0]), embedding_to_bytes(&[0.0, 1.0])); let candidates = [("Alice", alice.as_slice()), ("Bob", bob.as_slice())]; assert_eq!((best_match(&[0.9, 0.1], candidates, 0.8).as_deref(), best_match(&[0.1, 0.9], candidates, 0.8).as_deref(), best_match(&[0.0, 0.0], candidates, 0.8), best_match(&[0.7, 0.7], candidates, 0.9), best_match(&[], candidates, 0.0)), (Some("Alice"), Some("Bob"), None, None, None));
    }
}
