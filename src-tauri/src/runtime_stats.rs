//! 进程内运行时计数（队列丢弃、重试、重连、麦克风静音），由 AppState 持有。
use crate::domain::stats::RuntimeStatsSnapshot;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
#[derive(Default)]
pub struct RuntimeStats {
    pub dropped_segments: AtomicU64,
    pub retry_attempts: AtomicU64,
    pub reconnects: AtomicU64,
    pub mic_muted: AtomicBool,
    pub fallbacks: AtomicU64,
    pub provider_failures: AtomicU64,
    pub last_provider: std::sync::Mutex<Option<String>>,
}
impl RuntimeStats {
    pub fn add_dropped(&self, n: u64) -> u64 {
        self.dropped_segments.fetch_add(n, Ordering::Relaxed) + n
    }
    pub fn add_retry(&self) {
        self.retry_attempts.fetch_add(1, Ordering::Relaxed);
    }
    pub fn add_reconnect(&self) {
        self.reconnects.fetch_add(1, Ordering::Relaxed);
    }
    pub fn toggle_mic_muted(&self) -> bool {
        let prev = self.mic_muted.fetch_xor(true, Ordering::SeqCst);
        !prev
    }
    pub fn set_mic_muted(&self, muted: bool) {
        self.mic_muted.store(muted, Ordering::SeqCst);
    }
    pub fn add_fallback(&self) {
        self.fallbacks.fetch_add(1, Ordering::Relaxed);
    }
    pub fn add_provider_failure(&self) {
        self.provider_failures.fetch_add(1, Ordering::Relaxed);
    }
    pub fn set_last_provider(&self, provider: &str) {
        if let Ok(mut slot) = self.last_provider.lock() {
            *slot = Some(provider.to_string());
        }
    }
    pub fn reset(&self) {
        self.dropped_segments.store(0, Ordering::Relaxed);
        self.retry_attempts.store(0, Ordering::Relaxed);
        self.reconnects.store(0, Ordering::Relaxed);
        self.fallbacks.store(0, Ordering::Relaxed);
        self.provider_failures.store(0, Ordering::Relaxed);
        self.mic_muted.store(false, Ordering::SeqCst);
        if let Ok(mut slot) = self.last_provider.lock() {
            *slot = None;
        }
    }
    /// 用持久化的计数初始化进程内统计（启动时调用）。
    pub fn seed(&self, counters: &crate::storage::history_store::RuntimeCounters) {
        self.dropped_segments.store(counters.dropped, Ordering::Relaxed);
        self.retry_attempts.store(counters.retries, Ordering::Relaxed);
        self.reconnects.store(counters.reconnects, Ordering::Relaxed);
        self.fallbacks.store(counters.fallbacks, Ordering::Relaxed);
        self.provider_failures.store(counters.failures, Ordering::Relaxed);
        if let Ok(mut slot) = self.last_provider.lock() {
            *slot = counters.last_provider.clone();
        }
    }
    /// 导出当前计数以持久化（不含缓存命中与麦克风静音状态）。
    pub fn counters(&self) -> crate::storage::history_store::RuntimeCounters {
        crate::storage::history_store::RuntimeCounters {
            dropped: self.dropped_segments.load(Ordering::Relaxed),
            retries: self.retry_attempts.load(Ordering::Relaxed),
            reconnects: self.reconnects.load(Ordering::Relaxed),
            fallbacks: self.fallbacks.load(Ordering::Relaxed),
            failures: self.provider_failures.load(Ordering::Relaxed),
            last_provider: self.last_provider.lock().ok().and_then(|slot| slot.clone()),
        }
    }
    pub fn snapshot(&self, cache_hits: u64, cache_misses: u64, cache_entries: u32) -> RuntimeStatsSnapshot {
        RuntimeStatsSnapshot {
            dropped_segments: self.dropped_segments.load(Ordering::Relaxed),
            retry_attempts: self.retry_attempts.load(Ordering::Relaxed),
            cache_hits,
            cache_misses,
            cache_entries,
            reconnects: self.reconnects.load(Ordering::Relaxed),
            mic_muted: self.mic_muted.load(Ordering::SeqCst),
            fallbacks: self.fallbacks.load(Ordering::Relaxed),
            provider_failures: self.provider_failures.load(Ordering::Relaxed),
            last_provider: self.last_provider.lock().ok().and_then(|slot| slot.clone()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counters_accumulate_and_snapshot_reports_cache_and_mic_state() {
        let stats = RuntimeStats::default();
        assert_eq!(stats.add_dropped(2), 2);
        assert_eq!(stats.add_dropped(3), 5);
        stats.add_retry();
        stats.add_retry();
        stats.add_reconnect();
        let snapshot = stats.snapshot(7, 9, 4);
        assert_eq!(snapshot.dropped_segments, 5);
        assert_eq!(snapshot.retry_attempts, 2);
        assert_eq!(snapshot.reconnects, 1);
        assert_eq!((snapshot.cache_hits, snapshot.cache_misses, snapshot.cache_entries), (7, 9, 4));
        assert!(!snapshot.mic_muted);
        stats.add_fallback();
        stats.add_provider_failure();
        stats.set_last_provider("deepl");
        let snapshot = stats.snapshot(0, 0, 0);
        assert_eq!(snapshot.fallbacks, 1);
        assert_eq!(snapshot.provider_failures, 1);
        assert_eq!(snapshot.last_provider.as_deref(), Some("deepl"));
        stats.reset();
        assert_eq!(stats.snapshot(0, 0, 0).fallbacks, 0);
        assert!(stats.snapshot(0, 0, 0).last_provider.is_none());
    }

    #[test]
    fn mic_mute_toggles_and_can_be_set_explicitly() {
        let stats = RuntimeStats::default();
        assert!(stats.toggle_mic_muted());
        assert!(stats.snapshot(0, 0, 0).mic_muted);
        assert!(!stats.toggle_mic_muted());
        assert!(!stats.snapshot(0, 0, 0).mic_muted);
        stats.set_mic_muted(true);
        assert!(!stats.toggle_mic_muted());
        assert!(!stats.snapshot(0, 0, 0).mic_muted);
        stats.set_mic_muted(true);
        assert!(stats.snapshot(0, 0, 0).mic_muted);
    }
}
