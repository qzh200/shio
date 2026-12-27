//! 进程内运行时计数（队列丢弃、重试、重连、麦克风静音），由 AppState 持有。
use crate::{domain::stats::RuntimeStatsSnapshot, storage::history_store::RuntimeCounters};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
#[derive(Default)] pub struct RuntimeStats {
    pub dropped_segments: AtomicU64, pub retry_attempts: AtomicU64, pub reconnects: AtomicU64, pub mic_muted: AtomicBool,
    pub fallbacks: AtomicU64, pub provider_failures: AtomicU64, pub last_provider: std::sync::Mutex<Option<String>>,
}
impl RuntimeStats {
    pub fn add_dropped(&self, n: u64) -> u64 { self.dropped_segments.fetch_add(n, Ordering::Relaxed) + n }
    pub fn add_retry(&self) { self.retry_attempts.fetch_add(1, Ordering::Relaxed); }
    pub fn add_reconnect(&self) { self.reconnects.fetch_add(1, Ordering::Relaxed); }
    pub fn toggle_mic_muted(&self) -> bool { !self.mic_muted.fetch_xor(true, Ordering::SeqCst) }
    pub fn set_mic_muted(&self, muted: bool) { self.mic_muted.store(muted, Ordering::SeqCst); }
    pub fn add_fallback(&self) { self.fallbacks.fetch_add(1, Ordering::Relaxed); }
    pub fn add_provider_failure(&self) { self.provider_failures.fetch_add(1, Ordering::Relaxed); }
    pub fn set_last_provider(&self, provider: &str) { if let Ok(mut slot) = self.last_provider.lock() { *slot = Some(provider.to_string()); } }
    pub fn reset(&self) {
        for c in [&self.dropped_segments, &self.retry_attempts, &self.reconnects, &self.fallbacks, &self.provider_failures] { c.store(0, Ordering::Relaxed); }
        self.mic_muted.store(false, Ordering::SeqCst);
        if let Ok(mut slot) = self.last_provider.lock() { *slot = None; }
    }
    pub fn seed(&self, c: &RuntimeCounters) {
        self.dropped_segments.store(c.dropped, Ordering::Relaxed); self.retry_attempts.store(c.retries, Ordering::Relaxed); self.reconnects.store(c.reconnects, Ordering::Relaxed);
        self.fallbacks.store(c.fallbacks, Ordering::Relaxed); self.provider_failures.store(c.failures, Ordering::Relaxed);
        if let Ok(mut slot) = self.last_provider.lock() { *slot = c.last_provider.clone(); }
    }
    pub fn counters(&self) -> RuntimeCounters {
        RuntimeCounters {
            dropped: self.dropped_segments.load(Ordering::Relaxed), retries: self.retry_attempts.load(Ordering::Relaxed), reconnects: self.reconnects.load(Ordering::Relaxed),
            fallbacks: self.fallbacks.load(Ordering::Relaxed), failures: self.provider_failures.load(Ordering::Relaxed), last_provider: self.last_provider.lock().ok().and_then(|slot| slot.clone()),
        }
    }
    pub fn snapshot(&self, cache_hits: u64, cache_misses: u64, cache_entries: u32) -> RuntimeStatsSnapshot {
        RuntimeStatsSnapshot {
            dropped_segments: self.dropped_segments.load(Ordering::Relaxed), retry_attempts: self.retry_attempts.load(Ordering::Relaxed), cache_hits, cache_misses, cache_entries,
            reconnects: self.reconnects.load(Ordering::Relaxed), mic_muted: self.mic_muted.load(Ordering::SeqCst), fallbacks: self.fallbacks.load(Ordering::Relaxed),
            provider_failures: self.provider_failures.load(Ordering::Relaxed), last_provider: self.last_provider.lock().ok().and_then(|slot| slot.clone()),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn counters_accumulate_reset_and_mic_mute_toggles() {
        let stats = RuntimeStats::default();
        assert_eq!((stats.add_dropped(2), stats.add_dropped(3)), (2, 5));
        stats.add_retry(); stats.add_retry(); stats.add_reconnect(); stats.add_fallback(); stats.add_provider_failure(); stats.set_last_provider("deepl");
        let snap = stats.snapshot(7, 9, 4);
        assert_eq!((snap.dropped_segments, snap.retry_attempts, snap.reconnects, snap.cache_hits, snap.cache_misses, snap.cache_entries, snap.mic_muted, snap.fallbacks, snap.provider_failures, snap.last_provider.as_deref()), (5, 2, 1, 7, 9, 4, false, 1, 1, Some("deepl")));
        stats.reset();
        assert_eq!((stats.snapshot(0, 0, 0).fallbacks, stats.snapshot(0, 0, 0).last_provider.is_none()), (0, true));
        assert!(stats.toggle_mic_muted() && stats.snapshot(0, 0, 0).mic_muted);
        assert!(!stats.toggle_mic_muted() && !stats.snapshot(0, 0, 0).mic_muted);
        stats.set_mic_muted(true); assert!(!stats.toggle_mic_muted() && !stats.snapshot(0, 0, 0).mic_muted);
        stats.set_mic_muted(true); assert!(stats.snapshot(0, 0, 0).mic_muted);
    }
}
