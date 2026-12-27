//! 翻译服务商装饰器：重试、回退、缓存与术语表后校验。
use super::cache::TranslationCache;
use super::glossary::{apply_post_check, GlossaryPair};
use super::{is_retryable_translation_error, provider_error, TranslateOutput, TranslateProvider, TranslateRequest};
use crate::domain::error::AppResult;
use crate::runtime_stats::RuntimeStats;
use async_trait::async_trait;
use rand::Rng;
use std::sync::Arc;
use std::time::Duration;

const MAX_RETRY_DELAY_MS: u64 = 5_000;

pub struct RetryingTranslator {
    inner: Arc<dyn TranslateProvider>,
    max_attempts: u32,
    base_delay_ms: u32,
    runtime: Arc<RuntimeStats>,
}

impl RetryingTranslator {
    pub fn new(inner: Arc<dyn TranslateProvider>, max_attempts: u32, base_delay_ms: u32, runtime: Arc<RuntimeStats>) -> Self {
        Self { inner, max_attempts: max_attempts.max(1), base_delay_ms, runtime }
    }
}

#[async_trait]
impl TranslateProvider for RetryingTranslator {
    fn name(&self) -> &'static str {
        self.inner.name()
    }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let mut attempt = 1u32;
        loop {
            match self.inner.translate(req.clone()).await {
                Ok(out) => return Ok(out),
                Err(err) if is_retryable_translation_error(&err) && attempt < self.max_attempts => {
                    let exp = self.base_delay_ms.saturating_mul(1u32 << (attempt - 1).min(16));
                    let capped = u64::from(exp).min(MAX_RETRY_DELAY_MS);
                    let jitter = rand::thread_rng().gen_range(0..=capped / 4 + 1);
                    self.runtime.add_retry();
                    tokio::time::sleep(Duration::from_millis(capped + jitter)).await;
                    attempt += 1;
                }
                Err(err) => return Err(err),
            }
        }
    }
}

pub struct FallbackTranslator {
    providers: Vec<Arc<dyn TranslateProvider>>,
    runtime: Arc<RuntimeStats>,
}

impl FallbackTranslator {
    pub fn new(providers: Vec<Arc<dyn TranslateProvider>>, runtime: Arc<RuntimeStats>) -> Self {
        Self { providers, runtime }
    }
}

#[async_trait]
impl TranslateProvider for FallbackTranslator {
    fn name(&self) -> &'static str {
        "fallback"
    }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let mut last_err = None;
        for (index, provider) in self.providers.iter().enumerate() {
            match provider.translate(req.clone()).await {
                Ok(mut out) => {
                    let name = out.provider.clone().unwrap_or_else(|| provider.name().to_string());
                    out.provider = Some(name.clone());
                    if index > 0 {
                        self.runtime.add_fallback();
                    }
                    self.runtime.set_last_provider(&name);
                    return Ok(out);
                }
                Err(err) => {
                    self.runtime.add_provider_failure();
                    log::warn!("翻译服务 {} 失败，尝试下一个：{err}", provider.name());
                    last_err = Some(err);
                }
            }
        }
        Err(last_err.unwrap_or_else(|| provider_error("fallback", "没有可用的翻译服务")))
    }
}

pub struct CachingTranslator {
    inner: Arc<dyn TranslateProvider>,
    cache: Arc<TranslationCache>,
    key_prefix: String,
}

impl CachingTranslator {
    pub fn new(inner: Arc<dyn TranslateProvider>, cache: Arc<TranslationCache>, key_prefix: impl Into<String>) -> Self {
        Self { inner, cache, key_prefix: key_prefix.into() }
    }
    fn key(&self, req: &TranslateRequest) -> String {
        format!("{}|{}|{}|{}", self.key_prefix, req.source, req.target, req.text)
    }
}

#[async_trait]
impl TranslateProvider for CachingTranslator {
    fn name(&self) -> &'static str {
        self.inner.name()
    }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let key = self.key(&req);
        if let Some(hit) = self.cache.get(&key) {
            return Ok(hit);
        }
        self.cache.miss();
        let out = self.inner.translate(req).await?;
        self.cache.put(key, out.clone());
        Ok(out)
    }
}

pub struct GlossaryTranslator {
    inner: Arc<dyn TranslateProvider>,
    pairs: Vec<GlossaryPair>,
}

impl GlossaryTranslator {
    pub fn new(inner: Arc<dyn TranslateProvider>, pairs: Vec<GlossaryPair>) -> Self {
        Self { inner, pairs }
    }
}

#[async_trait]
impl TranslateProvider for GlossaryTranslator {
    fn name(&self) -> &'static str {
        self.inner.name()
    }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let original = req.text.clone();
        let mut out = self.inner.translate(req).await?;
        out.text = apply_post_check(&original, &out.text, &self.pairs);
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    enum Step {
        Ok(String),
        Retryable,
        Fatal,
    }

    struct ScriptedProvider {
        name: &'static str,
        calls: AtomicUsize,
        script: Mutex<VecDeque<Step>>,
    }

    impl ScriptedProvider {
        fn new(name: &'static str, steps: Vec<Step>) -> Arc<Self> {
            Arc::new(Self { name, calls: AtomicUsize::new(0), script: Mutex::new(steps.into()) })
        }
        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    #[async_trait]
    impl TranslateProvider for ScriptedProvider {
        fn name(&self) -> &'static str {
            self.name
        }
        async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let step = self.script.lock().unwrap().pop_front().unwrap_or_else(|| Step::Ok(format!("{}-{}", self.name, req.text)));
            match step {
                Step::Ok(text) => Ok(TranslateOutput::new(text, None, self.name)),
                Step::Retryable => Err(AppError::Provider { provider: self.name.into(), message: "temporary".into(), retryable: true }),
                Step::Fatal => Err(AppError::Provider { provider: self.name.into(), message: "fatal".into(), retryable: false }),
            }
        }
    }

    fn request() -> TranslateRequest {
        TranslateRequest { text: "hello".into(), source: "auto".into(), target: "zh-CN".into(), context: Vec::new() }
    }

    #[tokio::test]
    async fn retrying_translator_retries_retryable_errors_up_to_max_attempts() {
        let inner = ScriptedProvider::new("flaky", vec![Step::Retryable, Step::Retryable, Step::Retryable]);
        let runtime = Arc::new(RuntimeStats::default());
        let translator = RetryingTranslator::new(inner.clone(), 3, 0, runtime.clone());
        let err = translator.translate(request()).await.unwrap_err();
        assert!(err.is_retryable());
        assert_eq!(inner.calls(), 3);
        assert_eq!(runtime.snapshot(0, 0, 0).retry_attempts, 2);
        assert_eq!(translator.name(), "flaky");
    }

    #[tokio::test]
    async fn retrying_translator_stops_on_success_and_never_retries_fatal_errors() {
        let inner = ScriptedProvider::new("flaky", vec![Step::Retryable, Step::Ok("ok".into())]);
        let runtime = Arc::new(RuntimeStats::default());
        let translator = RetryingTranslator::new(inner.clone(), 4, 0, runtime.clone());
        assert_eq!(translator.translate(request()).await.unwrap().text, "ok");
        assert_eq!(inner.calls(), 2);
        assert_eq!(runtime.snapshot(0, 0, 0).retry_attempts, 1);

        let fatal = ScriptedProvider::new("fatal", vec![Step::Fatal]);
        let runtime = Arc::new(RuntimeStats::default());
        let translator = RetryingTranslator::new(fatal.clone(), 4, 0, runtime.clone());
        let err = translator.translate(request()).await.unwrap_err();
        assert!(!err.is_retryable());
        assert_eq!(fatal.calls(), 1);
        assert_eq!(runtime.snapshot(0, 0, 0).retry_attempts, 0);
    }

    #[tokio::test]
    async fn retrying_translator_retries_coded_transient_errors() {
        struct CodedProvider {
            calls: AtomicUsize,
        }
        #[async_trait]
        impl TranslateProvider for CodedProvider {
            fn name(&self) -> &'static str {
                "coded"
            }
            async fn translate(&self, _req: TranslateRequest) -> AppResult<TranslateOutput> {
                self.calls.fetch_add(1, Ordering::SeqCst);
                Err(crate::domain::error::AppError::coded("provider.rate_limited", "slow down"))
            }
        }
        let inner = Arc::new(CodedProvider { calls: AtomicUsize::new(0) });
        let runtime = Arc::new(RuntimeStats::default());
        let translator = RetryingTranslator::new(inner.clone(), 3, 0, runtime.clone());
        let err = translator.translate(request()).await.unwrap_err();
        assert_eq!(err.code(), "provider.rate_limited");
        assert_eq!(inner.calls.load(Ordering::SeqCst), 3);
        assert_eq!(runtime.snapshot(0, 0, 0).retry_attempts, 2);
    }

    #[tokio::test]
    async fn retrying_translator_treats_zero_max_attempts_as_one() {
        let inner = ScriptedProvider::new("flaky", vec![Step::Retryable, Step::Ok("never".into())]);
        let translator = RetryingTranslator::new(inner.clone(), 0, 0, Arc::new(RuntimeStats::default()));
        assert!(translator.translate(request()).await.is_err());
        assert_eq!(inner.calls(), 1);
    }

    #[tokio::test]
    async fn fallback_translator_tries_next_provider_and_reports_last_error() {
        let runtime = Arc::new(RuntimeStats::default());
        let first = ScriptedProvider::new("first", vec![Step::Fatal]);
        let second = ScriptedProvider::new("second", vec![Step::Ok("from-second".into())]);
        let translator = FallbackTranslator::new(vec![first.clone(), second.clone()], runtime.clone());
        assert_eq!(translator.name(), "fallback");
        let out = translator.translate(request()).await.unwrap();
        assert_eq!(out.text, "from-second");
        assert_eq!(out.provider.as_deref(), Some("second"));
        assert_eq!((first.calls(), second.calls()), (1, 1));
        let snapshot = runtime.snapshot(0, 0, 0);
        assert_eq!(snapshot.provider_failures, 1);
        assert_eq!(snapshot.fallbacks, 1);
        assert_eq!(snapshot.last_provider.as_deref(), Some("second"));

        let runtime = Arc::new(RuntimeStats::default());
        let only_fail = ScriptedProvider::new("only", vec![Step::Fatal]);
        let translator = FallbackTranslator::new(vec![only_fail], runtime.clone());
        let err = translator.translate(request()).await.unwrap_err();
        assert!(matches!(err, AppError::Provider { ref provider, ref message, .. } if provider == "only" && message == "fatal"));
        let snapshot = runtime.snapshot(0, 0, 0);
        assert_eq!(snapshot.provider_failures, 1);
        assert_eq!(snapshot.fallbacks, 0);
        assert_eq!(snapshot.last_provider, None);

        let runtime = Arc::new(RuntimeStats::default());
        let empty = FallbackTranslator::new(Vec::new(), runtime);
        let err = empty.translate(request()).await.unwrap_err();
        assert!(matches!(err, AppError::Provider { ref provider, retryable, .. } if provider == "fallback" && !retryable));
    }

    #[tokio::test]
    async fn fallback_translator_does_not_count_primary_success_as_fallback() {
        let runtime = Arc::new(RuntimeStats::default());
        let primary = ScriptedProvider::new("primary", vec![Step::Ok("ok".into())]);
        let translator = FallbackTranslator::new(vec![primary], runtime.clone());
        let out = translator.translate(request()).await.unwrap();
        assert_eq!(out.provider.as_deref(), Some("primary"));
        let snapshot = runtime.snapshot(0, 0, 0);
        assert_eq!(snapshot.provider_failures, 0);
        assert_eq!(snapshot.fallbacks, 0);
        assert_eq!(snapshot.last_provider.as_deref(), Some("primary"));
    }

    #[tokio::test]
    async fn caching_translator_serves_repeat_requests_from_cache() {
        let inner = ScriptedProvider::new("inner", Vec::new());
        let cache = Arc::new(TranslationCache::new(8));
        let translator = CachingTranslator::new(inner.clone(), cache.clone(), "inner");
        let first = translator.translate(request()).await.unwrap();
        let second = translator.translate(request()).await.unwrap();
        assert_eq!(first, second);
        assert_eq!(first.text, "inner-hello");
        assert_eq!(inner.calls(), 1);
        assert_eq!(cache.stats(), (1, 1, 1));

        let mut other = request();
        other.target = "ja".into();
        translator.translate(other).await.unwrap();
        assert_eq!(inner.calls(), 2);
        assert_eq!(cache.stats(), (1, 2, 2));
        assert_eq!(translator.name(), "inner");
    }

    #[tokio::test]
    async fn caching_translator_does_not_cache_errors() {
        let inner = ScriptedProvider::new("inner", vec![Step::Fatal, Step::Ok("recovered".into())]);
        let cache = Arc::new(TranslationCache::new(8));
        let translator = CachingTranslator::new(inner.clone(), cache.clone(), "inner");
        assert!(translator.translate(request()).await.is_err());
        assert_eq!(translator.translate(request()).await.unwrap().text, "recovered");
        assert_eq!(inner.calls(), 2);
        assert_eq!(cache.stats(), (0, 2, 1));
    }

    #[tokio::test]
    async fn glossary_translator_applies_post_check() {
        let inner = ScriptedProvider::new("inner", vec![Step::Ok("我用 OPENAI 翻译".into())]);
        let pairs = crate::providers::glossary::parse_pairs("openai => OpenAI");
        let translator = GlossaryTranslator::new(inner.clone(), pairs);
        let mut req = request();
        req.text = "I use openai".into();
        assert_eq!(translator.translate(req).await.unwrap().text, "我用 OpenAI 翻译");
        assert_eq!(translator.name(), "inner");
    }
}
