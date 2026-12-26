//! 翻译结果 LRU 缓存（跨会话共享，由 AppState 持有）。
use super::TranslateOutput;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
pub struct TranslationCache {
    entries: Mutex<VecDeque<(String, TranslateOutput)>>,
    capacity: usize,
    hits: AtomicU64,
    misses: AtomicU64,
}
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
        if let Some(index) = entries.iter().position(|(k, _)| *k == key) {
            entries.remove(index);
        }
        while entries.len() >= self.capacity {
            entries.pop_front();
        }
        entries.push_back((key, value));
    }
    pub fn miss(&self) {
        self.misses.fetch_add(1, Ordering::Relaxed);
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn out(text: &str) -> TranslateOutput {
        TranslateOutput { text: text.into(), detected_source: None }
    }

    #[test]
    fn put_get_updates_recency_and_evicts_least_recently_used() {
        let cache = TranslationCache::new(2);
        cache.put("a".into(), out("1"));
        cache.put("b".into(), out("2"));
        assert_eq!(cache.get("a"), Some(out("1")));
        cache.put("c".into(), out("3"));
        assert_eq!(cache.get("b"), None, "b 最久未使用，应被淘汰");
        assert_eq!(cache.get("a"), Some(out("1")));
        assert_eq!(cache.get("c"), Some(out("3")));
        assert_eq!(cache.stats(), (3, 0, 2));

        // 重复写入同一 key 刷新顺序并替换值。
        cache.put("a".into(), out("10"));
        cache.put("d".into(), out("4"));
        assert_eq!(cache.get("c"), None);
        assert_eq!(cache.get("a"), Some(out("10")));
        assert_eq!(cache.get("d"), Some(out("4")));
    }

    #[test]
    fn miss_clear_and_stats_are_tracked() {
        let cache = TranslationCache::new(1);
        cache.put("a".into(), out("1"));
        cache.put("b".into(), out("2"));
        assert_eq!(cache.get("a"), None);
        cache.miss();
        cache.miss();
        assert_eq!(cache.stats(), (0, 2, 1));
        assert_eq!(cache.clear(), 1);
        assert_eq!(cache.stats(), (0, 2, 0));
        assert_eq!(cache.get("b"), None);
        assert_eq!(cache.clear(), 0);
    }

    #[test]
    fn zero_capacity_is_clamped_to_one() {
        let cache = TranslationCache::new(0);
        cache.put("a".into(), out("1"));
        cache.put("b".into(), out("2"));
        assert_eq!(cache.stats().2, 1);
        assert_eq!(cache.get("b"), Some(out("2")));
        assert_eq!(cache.get("a"), None);
    }
}
