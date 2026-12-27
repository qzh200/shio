//! 翻译服务商装饰器：重试、回退与缓存。
use super::cache::TranslationCache;
use super::{is_retryable_translation_error, provider_error, TranslateOutput, TranslateProvider, TranslateRequest};
use crate::domain::error::AppResult;
use async_trait::async_trait;
use rand::Rng;
use std::sync::Arc;
use std::time::Duration;
const MAX_RETRY_DELAY_MS: u64 = 5_000;
pub struct RetryingTranslator { inner: Arc<dyn TranslateProvider>, max_attempts: u32, base_delay_ms: u32 }
impl RetryingTranslator {
    pub fn new(inner: Arc<dyn TranslateProvider>, max_attempts: u32, base_delay_ms: u32) -> Self {
        Self { inner, max_attempts: max_attempts.max(1), base_delay_ms }
    }
}
#[async_trait]
impl TranslateProvider for RetryingTranslator {
    fn name(&self) -> &'static str { self.inner.name() }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let mut attempt = 1u32;
        loop {
            match self.inner.translate(req.clone()).await {
                Ok(out) => return Ok(out),
                Err(err) if is_retryable_translation_error(&err) && attempt < self.max_attempts => {
                    let exp = self.base_delay_ms.saturating_mul(1u32 << (attempt - 1).min(16));
                    let capped = u64::from(exp).min(MAX_RETRY_DELAY_MS);
                    let jitter = rand::thread_rng().gen_range(0..=capped / 4 + 1);
                    tokio::time::sleep(Duration::from_millis(capped + jitter)).await;
                    attempt += 1;
                }
                Err(err) => return Err(err),
            }
        }
    }
}
pub struct FallbackTranslator { providers: Vec<Arc<dyn TranslateProvider>> }
impl FallbackTranslator {
    pub fn new(providers: Vec<Arc<dyn TranslateProvider>>) -> Self { Self { providers } }
}
#[async_trait]
impl TranslateProvider for FallbackTranslator {
    fn name(&self) -> &'static str { "fallback" }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let mut last_err = None;
        for provider in &self.providers {
            match provider.translate(req.clone()).await {
                Ok(mut out) => {
                    let name = out.provider.clone().unwrap_or_else(|| provider.name().to_string());
                    out.provider = Some(name);
                    return Ok(out);
                }
                Err(err) => {
                    log::warn!("翻译服务 {} 失败，尝试下一个：{err}", provider.name());
                    last_err = Some(err);
                }
            }
        }
        Err(last_err.unwrap_or_else(|| provider_error("fallback", "没有可用的翻译服务")))
    }
}
pub struct CachingTranslator { inner: Arc<dyn TranslateProvider>, cache: Arc<TranslationCache>, key_prefix: String }
impl CachingTranslator {
    pub fn new(inner: Arc<dyn TranslateProvider>, cache: Arc<TranslationCache>, key_prefix: impl Into<String>) -> Self {
        Self { inner, cache, key_prefix: key_prefix.into() }
    }
    fn key(&self, req: &TranslateRequest) -> String { format!("{}|{}|{}|{}", self.key_prefix, req.source, req.target, req.text) }
}
#[async_trait]
impl TranslateProvider for CachingTranslator {
    fn name(&self) -> &'static str { self.inner.name() }
    async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
        let key = self.key(&req);
        if let Some(hit) = self.cache.get(&key) { return Ok(hit); }
        self.cache.miss();
        let out = self.inner.translate(req).await?;
        self.cache.put(key, out.clone());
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
    enum Step { Ok(String), Retryable, Fatal }
    struct ScriptedProvider { name: &'static str, calls: AtomicUsize, script: Mutex<VecDeque<Step>> }
    impl ScriptedProvider { fn new(name: &'static str, steps: Vec<Step>) -> Arc<Self> { Arc::new(Self { name, calls: AtomicUsize::new(0), script: Mutex::new(steps.into()) }) } fn calls(&self) -> usize { self.calls.load(Ordering::SeqCst) } }
    #[async_trait]
    impl TranslateProvider for ScriptedProvider {
        fn name(&self) -> &'static str { self.name }
        async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
            self.calls.fetch_add(1, Ordering::SeqCst); match self.script.lock().unwrap().pop_front().unwrap_or_else(|| Step::Ok(format!("{}-{}", self.name, req.text))) {
                Step::Ok(text) => Ok(TranslateOutput::new(text, None, self.name)),
                Step::Retryable => Err(AppError::Provider { provider: self.name.into(), message: "temporary".into(), retryable: true }),
                Step::Fatal => Err(AppError::Provider { provider: self.name.into(), message: "fatal".into(), retryable: false }),
            } }
    }
    struct CodedProvider(AtomicUsize);
    #[async_trait] impl TranslateProvider for CodedProvider {
        fn name(&self) -> &'static str { "coded" }
        async fn translate(&self, _req: TranslateRequest) -> AppResult<TranslateOutput> { self.0.fetch_add(1, Ordering::SeqCst); Err(AppError::coded("provider.rate_limited", "slow down")) }
    }
    fn request() -> TranslateRequest { TranslateRequest { text: "hello".into(), source: "auto".into(), target: "zh-CN".into(), context: Vec::new() } }
    #[tokio::test]
    async fn retrying_translator_retries_retryable_and_coded_transient_errors() {
        let inner = ScriptedProvider::new("flaky", vec![Step::Retryable, Step::Retryable, Step::Retryable]); let translator = RetryingTranslator::new(inner.clone(), 3, 0);
        assert!(translator.translate(request()).await.unwrap_err().is_retryable() && inner.calls() == 3 && translator.name() == "flaky");
        let inner = ScriptedProvider::new("flaky", vec![Step::Retryable, Step::Ok("ok".into())]); assert_eq!(RetryingTranslator::new(inner.clone(), 4, 0).translate(request()).await.unwrap().text, "ok"); assert_eq!(inner.calls(), 2);
        let fatal = ScriptedProvider::new("fatal", vec![Step::Fatal]); let err = RetryingTranslator::new(fatal.clone(), 4, 0).translate(request()).await.unwrap_err(); assert!(!err.is_retryable() && fatal.calls() == 1);
        let coded = Arc::new(CodedProvider(AtomicUsize::new(0))); let err = RetryingTranslator::new(coded.clone(), 3, 0).translate(request()).await.unwrap_err(); assert_eq!((err.code(), coded.0.load(Ordering::SeqCst)), ("provider.rate_limited".to_string(), 3));
        let zero = ScriptedProvider::new("flaky", vec![Step::Retryable, Step::Ok("never".into())]); assert!(RetryingTranslator::new(zero.clone(), 0, 0).translate(request()).await.is_err() && zero.calls() == 1);
    }
    #[tokio::test]
    async fn fallback_translator_orders_providers_and_sets_provider_name() {
        let (first, second) = (ScriptedProvider::new("first", vec![Step::Fatal]), ScriptedProvider::new("second", vec![Step::Ok("from-second".into())])); let translator = FallbackTranslator::new(vec![first.clone(), second.clone()]);
        let out = translator.translate(request()).await.unwrap(); assert_eq!((translator.name(), out.text.as_str(), out.provider.as_deref(), first.calls(), second.calls()), ("fallback", "from-second", Some("second"), 1, 1));
        let only = ScriptedProvider::new("only", vec![Step::Fatal]); let err = FallbackTranslator::new(vec![only]).translate(request()).await.unwrap_err(); assert!(matches!(err, AppError::Provider { ref provider, ref message, .. } if provider == "only" && message == "fatal"));
        let err = FallbackTranslator::new(Vec::new()).translate(request()).await.unwrap_err(); assert!(matches!(err, AppError::Provider { ref provider, retryable, .. } if provider == "fallback" && !retryable));
        let primary = ScriptedProvider::new("primary", vec![Step::Ok("ok".into())]); let out = FallbackTranslator::new(vec![primary]).translate(request()).await.unwrap(); assert_eq!(out.provider.as_deref(), Some("primary"));
    }
    #[tokio::test]
    async fn caching_translator_wraps_inner_provider() {
        let (inner, cache) = (ScriptedProvider::new("inner", Vec::new()), Arc::new(TranslationCache::new(8))); let translator = CachingTranslator::new(inner.clone(), cache.clone(), "inner"); let (first, second) = (translator.translate(request()).await.unwrap(), translator.translate(request()).await.unwrap());
        assert_eq!((first, second, inner.calls(), cache.stats(), translator.name()), (TranslateOutput::new("inner-hello", None, "inner"), TranslateOutput::new("inner-hello", None, "inner"), 1, (1, 1, 1), "inner"));
        let mut other = request(); other.target = "ja".into(); translator.translate(other).await.unwrap(); assert_eq!((inner.calls(), cache.stats()), (2, (1, 2, 2)));
        let (failing, cache) = (ScriptedProvider::new("inner", vec![Step::Fatal, Step::Ok("recovered".into())]), Arc::new(TranslationCache::new(8))); let translator = CachingTranslator::new(failing.clone(), cache.clone(), "inner"); assert!(translator.translate(request()).await.is_err()); assert_eq!((translator.translate(request()).await.unwrap().text.as_str(), failing.calls(), cache.stats()), ("recovered", 2, (0, 2, 1)));
    }
}
