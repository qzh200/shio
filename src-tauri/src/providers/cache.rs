//! 翻译结果 LRU 缓存（跨会话共享，由 AppState 持有）。
use super::TranslateOutput;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
pub struct TranslationCache { entries: Mutex<VecDeque<(String, TranslateOutput)>>, capacity: usize, hits: AtomicU64, misses: AtomicU64 }
impl TranslationCache {
    pub fn new(capacity: usize) -> Self {
        Self { entries: Mutex::new(VecDeque::with_capacity(capacity.min(1024))), capacity: capacity.max(1), hits: AtomicU64::new(0), misses: AtomicU64::new(0) }
    }
    pub fn get(&self, key: &str) -> Option<TranslateOutput> {
        let mut entries = self.entries.lock().unwrap();
        let index = entries.iter().position(|(k, _)| k == key)?;
        let item = entries.remove(index)?;
        let value = item.1.clone();
        entries.push_back(item);
        self.hits.fetch_add(1, Ordering::Relaxed);
        Some(value)
    }
    pub fn put(&self, key: String, value: TranslateOutput) {
        let mut entries = self.entries.lock().unwrap();
        if let Some(index) = entries.iter().position(|(k, _)| *k == key) { entries.remove(index); }
        while entries.len() >= self.capacity { entries.pop_front(); }
        entries.push_back((key, value));
    }
    pub fn miss(&self) { self.misses.fetch_add(1, Ordering::Relaxed); }
    pub fn clear(&self) -> u32 {
        let mut entries = self.entries.lock().unwrap();
        let count = entries.len() as u32;
        entries.clear();
        count
    }
    pub fn stats(&self) -> (u64, u64, u32) {
        let entries = self.entries.lock().unwrap();
        (self.hits.load(Ordering::Relaxed), self.misses.load(Ordering::Relaxed), entries.len() as u32)
    }
}
#[cfg(test)] mod tests {
    use super::*;
    #[test] fn lru_recency_eviction_stats_and_zero_capacity() {
        let out = |text: &str| TranslateOutput::new(text, None, "test"); let cache = TranslationCache::new(2);
        cache.put("a".into(), out("1")); cache.put("b".into(), out("2")); assert_eq!(cache.get("a"), Some(out("1"))); cache.put("c".into(), out("3"));
        assert_eq!(cache.get("b"), None, "b 最久未使用，应被淘汰"); assert_eq!((cache.get("a"), cache.get("c"), cache.stats()), (Some(out("1")), Some(out("3")), (3, 0, 2)));
        cache.put("a".into(), out("10")); cache.put("d".into(), out("4")); assert_eq!((cache.get("c"), cache.get("a"), cache.get("d")), (None, Some(out("10")), Some(out("4"))));
        cache.miss(); cache.miss(); assert_eq!((cache.stats(), cache.clear(), cache.stats(), cache.clear()), ((5, 2, 2), 2, (5, 2, 0), 0));
        let zero = TranslationCache::new(0); zero.put("a".into(), out("1")); zero.put("b".into(), out("2"));
        assert_eq!((zero.stats().2, zero.get("b"), zero.get("a")), (1, Some(out("2")), None));
    }
}
