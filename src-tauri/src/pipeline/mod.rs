//! 采集 → 分段 → 识别 → 翻译 → 落库/发事件的管线与门面服务。

pub mod worker;

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle as ThreadJoinHandle;
use std::time::{Duration, Instant};

use tokio::sync::Notify;
use tokio::task::JoinHandle as TaskJoinHandle;

use crate::audio::pcm::{
    decode_wav_mono, encode_wav_16k_mono, resample_linear, TARGET_SAMPLE_RATE,
};
use crate::audio::segmenter::{Segmenter, SegmenterConfig};
use crate::audio::AudioSource;
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::iso639_1;
use crate::domain::settings::{AsrSettings, AudioSourceKind, Settings, TranslationSettings};
use crate::domain::subtitle::{PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::{
    self, AsrInput, AsrOutput, AsrProvider, TranslateOutput, TranslateProvider, TranslateRequest,
};
use crate::storage::history_store::HistoryStore;

use self::worker::WorkerContext;

#[derive(Clone, Debug, PartialEq)]
pub enum PipelineEvent {
    Subtitle(SubtitleSegment),
    State(PipelineState),
    Level(f32),
    Error { phase: String, message: String },
}

pub type EventSink = Arc<dyn Fn(PipelineEvent) + Send + Sync>;

/// 待处理语音段队列；满时丢弃最旧的一段。
pub struct SegmentQueue {
    inner: Mutex<VecDeque<Vec<f32>>>,
    capacity: usize,
}

impl SegmentQueue {
    pub fn new(capacity: usize) -> Self {
        Self {
            inner: Mutex::new(VecDeque::new()),
            capacity: capacity.max(1),
        }
    }

    pub fn push(&self, segment: Vec<f32>) {
        let mut inner = self.inner.lock().unwrap();
        if inner.len() >= self.capacity {
            inner.pop_front();
        }
        inner.push_back(segment);
    }

    pub fn pop(&self) -> Option<Vec<f32>> {
        self.inner.lock().unwrap().pop_front()
    }

    pub fn clear(&self) {
        self.inner.lock().unwrap().clear();
    }

    pub fn len(&self) -> usize {
        self.inner.lock().unwrap().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

struct RunningHandle {
    capture_thread: ThreadJoinHandle<()>,
    consumer: TaskJoinHandle<()>,
    stop_flag: Arc<AtomicBool>,
    queue: Arc<SegmentQueue>,
    notify: Arc<Notify>,
    closed: Arc<AtomicBool>,
}

pub struct Pipeline {
    asr: Arc<dyn AsrProvider>,
    translator: Arc<dyn TranslateProvider>,
    history: Arc<dyn HistoryStore>,
    sink: EventSink,
    segmenter_config: SegmenterConfig,
    source_lang: String,
    target_lang: String,
    state: Arc<Mutex<PipelineState>>,
    running: Mutex<Option<RunningHandle>>,
}

impl Pipeline {
    pub fn new(
        asr: Arc<dyn AsrProvider>,
        translator: Arc<dyn TranslateProvider>,
        history: Arc<dyn HistoryStore>,
        sink: EventSink,
        segmenter_config: SegmenterConfig,
        source_lang: String,
        target_lang: String,
    ) -> Self {
        let state = Arc::new(Mutex::new(PipelineState::idle()));
        let wrapped: EventSink = {
            let state = state.clone();
            let sink = sink.clone();
            Arc::new(move |event| {
                if let PipelineEvent::State(next) = &event {
                    *state.lock().unwrap() = next.clone();
                }
                sink(event);
            })
        };
        Self {
            asr,
            translator,
            history,
            sink: wrapped,
            segmenter_config,
            source_lang,
            target_lang,
            state,
            running: Mutex::new(None),
        }
    }

    pub fn start(&self, session_id: i64, source: Box<dyn AudioSource + Send>) -> AppResult<()> {
        if self.state.lock().unwrap().running {
            return Err(AppError::Validation("已有翻译会话正在运行".into()));
        }
        let listening = session_state(session_id, PipelinePhase::Listening);
        *self.state.lock().unwrap() = listening.clone();
        (self.sink)(PipelineEvent::State(listening));

        let stop_flag = Arc::new(AtomicBool::new(false));
        let queue = Arc::new(SegmentQueue::new(4));
        let notify = Arc::new(Notify::new());
        let closed = Arc::new(AtomicBool::new(false));

        let capture_thread = {
            let stop_flag = stop_flag.clone();
            let queue = queue.clone();
            let notify = notify.clone();
            let closed = closed.clone();
            let sink = self.sink.clone();
            let config = self.segmenter_config.clone();
            std::thread::Builder::new()
                .name("shio-capture".into())
                .spawn(move || capture_loop(source, config, stop_flag, queue, notify, closed, sink))
                .map_err(|err| {
                    let idle = PipelineState::idle();
                    *self.state.lock().unwrap() = idle.clone();
                    (self.sink)(PipelineEvent::State(idle));
                    AppError::Io(format!("无法启动采集线程：{err}"))
                })?
        };

        let ctx = WorkerContext {
            asr: self.asr.clone(),
            translator: self.translator.clone(),
            history: self.history.clone(),
            sink: self.sink.clone(),
            state: self.state.clone(),
            session_id,
            source_lang: self.source_lang.clone(),
            target_lang: self.target_lang.clone(),
        };
        let consumer = tokio::spawn(consume_segments(
            queue.clone(),
            notify.clone(),
            closed.clone(),
            ctx,
        ));

        *self.running.lock().unwrap() = Some(RunningHandle {
            capture_thread,
            consumer,
            stop_flag,
            queue,
            notify,
            closed,
        });
        Ok(())
    }

    pub async fn stop(&self) -> AppResult<PipelineState> {
        let handle = self.running.lock().unwrap().take();
        let Some(handle) = handle else {
            return Ok(self.state());
        };
        let RunningHandle {
            capture_thread,
            consumer,
            stop_flag,
            queue,
            notify,
            closed,
        } = handle;
        stop_flag.store(true, Ordering::SeqCst);
        let _ = tokio::task::spawn_blocking(move || {
            let _ = capture_thread.join();
        })
        .await;
        queue.clear();
        closed.store(true, Ordering::SeqCst);
        notify.notify_one();
        let _ = tokio::time::timeout(Duration::from_secs(2), consumer).await;
        Ok(self.state())
    }

    pub fn state(&self) -> PipelineState {
        self.state.lock().unwrap().clone()
    }

    #[cfg(test)]
    fn shared_state(&self) -> Arc<Mutex<PipelineState>> {
        self.state.clone()
    }
}

fn session_state(session_id: i64, phase: PipelinePhase) -> PipelineState {
    PipelineState {
        running: true,
        session_id: Some(session_id),
        phase,
        error: None,
    }
}

fn capture_loop(
    mut source: Box<dyn AudioSource + Send>,
    config: SegmenterConfig,
    stop_flag: Arc<AtomicBool>,
    queue: Arc<SegmentQueue>,
    notify: Arc<Notify>,
    closed: Arc<AtomicBool>,
    sink: EventSink,
) {
    let mut segmenter = Segmenter::new(config);
    let mut last_level: Option<Instant> = None;
    loop {
        if stop_flag.load(Ordering::SeqCst) {
            source.stop();
            break;
        }
        match source.next_chunk() {
            Ok(Some(chunk)) => {
                if chunk.is_empty() {
                    continue;
                }
                for segment in segmenter.push(&chunk) {
                    queue.push(segment);
                    notify.notify_one();
                }
                let due = last_level.is_none_or(|t| t.elapsed() >= Duration::from_millis(100));
                if due {
                    last_level = Some(Instant::now());
                    (sink)(PipelineEvent::Level(segmenter.last_rms()));
                }
            }
            Ok(None) => break,
            Err(err) => {
                (sink)(PipelineEvent::Error {
                    phase: "音频".into(),
                    message: err.to_string(),
                });
                break;
            }
        }
    }
    closed.store(true, Ordering::SeqCst);
    notify.notify_one();
}

async fn consume_segments(
    queue: Arc<SegmentQueue>,
    notify: Arc<Notify>,
    closed: Arc<AtomicBool>,
    ctx: WorkerContext,
) {
    loop {
        if let Some(segment) = queue.pop() {
            worker::process_segment(segment, &ctx).await;
            continue;
        }
        if closed.load(Ordering::SeqCst) {
            break;
        }
        notify.notified().await;
    }
    if let Err(err) = ctx.history.end_session(ctx.session_id) {
        (ctx.sink)(PipelineEvent::Error {
            phase: "存储".into(),
            message: err.to_string(),
        });
    }
    let idle = PipelineState::idle();
    *ctx.state.lock().unwrap() = idle.clone();
    (ctx.sink)(PipelineEvent::State(idle));
}

pub type AsrFactory = Arc<dyn Fn(&AsrSettings) -> Arc<dyn AsrProvider> + Send + Sync>;
pub type TranslateFactory =
    Arc<dyn Fn(&TranslationSettings) -> Arc<dyn TranslateProvider> + Send + Sync>;

pub struct ProviderFactory {
    pub asr: AsrFactory,
    pub translate: TranslateFactory,
}

impl ProviderFactory {
    pub fn production() -> Self {
        let client = providers::http_client();
        let asr_client = client.clone();
        Self {
            asr: Arc::new(move |cfg| providers::build_asr_provider(cfg, asr_client.clone())),
            translate: Arc::new(move |cfg| {
                providers::build_translate_provider(cfg, client.clone())
            }),
        }
    }
}

pub type SourceFactory = Arc<
    dyn Fn(AudioSourceKind, Option<&str>) -> AppResult<Box<dyn AudioSource + Send>> + Send + Sync,
>;

pub struct PipelineService {
    history: Arc<dyn HistoryStore>,
    sink: EventSink,
    providers: ProviderFactory,
    sources: SourceFactory,
    state: Arc<Mutex<PipelineState>>,
    pipeline: Mutex<Option<Arc<Pipeline>>>,
}

impl PipelineService {
    pub fn new(
        history: Arc<dyn HistoryStore>,
        sink: EventSink,
        providers: ProviderFactory,
        sources: SourceFactory,
    ) -> Self {
        let state = Arc::new(Mutex::new(PipelineState::idle()));
        let wrapped: EventSink = {
            let state = state.clone();
            let outer = sink.clone();
            Arc::new(move |event| {
                if let PipelineEvent::State(next) = &event {
                    *state.lock().unwrap() = next.clone();
                }
                outer(event);
            })
        };
        Self {
            history,
            sink: wrapped,
            providers,
            sources,
            state,
            pipeline: Mutex::new(None),
        }
    }

    pub fn state(&self) -> PipelineState {
        self.state.lock().unwrap().clone()
    }

    pub async fn start(&self, settings: &Settings) -> AppResult<PipelineState> {
        if self.state.lock().unwrap().running {
            return Err(AppError::Validation("已有翻译会话正在运行".into()));
        }
        let source = (self.sources)(settings.audio.source, settings.audio.device_id.as_deref())?;
        let session_id = self.history.create_session(
            &settings.translation.source_language,
            &settings.translation.target_language,
        )?;
        let asr = (self.providers.asr)(&settings.asr);
        let translator = (self.providers.translate)(&settings.translation);
        let segmenter_config = SegmenterConfig {
            sample_rate: TARGET_SAMPLE_RATE,
            silence_ms: settings.audio.silence_ms,
            min_speech_ms: settings.audio.min_speech_ms,
            max_segment_ms: settings.audio.max_segment_ms,
            threshold: settings.audio.threshold,
        };
        let pipeline = Arc::new(Pipeline::new(
            asr,
            translator,
            self.history.clone(),
            self.sink.clone(),
            segmenter_config,
            settings.translation.source_language.clone(),
            settings.translation.target_language.clone(),
        ));
        if let Err(err) = pipeline.start(session_id, source) {
            let _ = self.history.end_session(session_id);
            return Err(err);
        }
        *self.pipeline.lock().unwrap() = Some(pipeline.clone());
        Ok(pipeline.state())
    }

    pub async fn stop(&self) -> AppResult<PipelineState> {
        let pipeline = self.pipeline.lock().unwrap().take();
        if let Some(pipeline) = pipeline {
            pipeline.stop().await?;
        }
        Ok(self.state())
    }

    pub async fn test_asr(&self, settings: &Settings) -> AppResult<AsrOutput> {
        let asr = (self.providers.asr)(&settings.asr);
        let (samples, rate) = decode_wav_mono(providers::TEST_SPEECH_WAV)?;
        let samples = if rate == TARGET_SAMPLE_RATE {
            samples
        } else {
            resample_linear(&samples, rate, TARGET_SAMPLE_RATE)
        };
        let wav = encode_wav_16k_mono(&samples);
        let language = if settings.translation.source_language == "auto" {
            None
        } else {
            iso639_1(&settings.translation.source_language).map(str::to_string)
        };
        asr.transcribe(AsrInput { wav, language }).await
    }

    pub async fn test_translation(
        &self,
        settings: &Settings,
        text: &str,
    ) -> AppResult<TranslateOutput> {
        let translator = (self.providers.translate)(&settings.translation);
        translator
            .translate(TranslateRequest {
                text: text.to_string(),
                source: settings.translation.source_language.clone(),
                target: settings.translation.target_language.clone(),
            })
            .await
    }

    #[cfg(test)]
    fn shared_state(&self) -> Arc<Mutex<PipelineState>> {
        self.state.clone()
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use async_trait::async_trait;

    use super::*;
    use crate::audio::pcm::TARGET_SAMPLE_RATE;
    use crate::audio::segmenter::SegmenterConfig;
    use crate::audio::AudioSource;
    use crate::domain::error::{AppError, AppResult};
    use crate::domain::settings::Settings;
    use crate::domain::subtitle::{PipelinePhase, PipelineState, SessionSummary, SubtitleSegment};
    use crate::providers::{
        AsrInput, AsrOutput, AsrProvider, TranslateOutput, TranslateProvider, TranslateRequest,
    };
    use crate::storage::history_store::HistoryStore;

    struct FakeSource {
        chunks: VecDeque<Vec<f32>>,
    }

    impl AudioSource for FakeSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
            Ok(self.chunks.pop_front())
        }
        fn stop(&mut self) {}
    }

    struct EndlessSource {
        stopped: Arc<AtomicBool>,
    }

    impl AudioSource for EndlessSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
            if self.stopped.load(Ordering::SeqCst) {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(5));
            Ok(Some(vec![0.0; 320]))
        }
        fn stop(&mut self) {
            self.stopped.store(true, Ordering::SeqCst);
        }
    }

    struct FakeAsr {
        fail: bool,
    }

    #[async_trait]
    impl AsrProvider for FakeAsr {
        fn name(&self) -> &'static str {
            "fake_asr"
        }
        async fn transcribe(&self, _input: AsrInput) -> AppResult<AsrOutput> {
            if self.fail {
                return Err(AppError::Provider {
                    provider: "fake_asr".into(),
                    message: "boom".into(),
                });
            }
            Ok(AsrOutput {
                text: " hello world ".into(),
                detected_language: Some("en".into()),
            })
        }
    }

    struct FakeTranslator {
        fail: bool,
    }

    #[async_trait]
    impl TranslateProvider for FakeTranslator {
        fn name(&self) -> &'static str {
            "fake_translate"
        }
        async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
            if self.fail {
                return Err(AppError::Provider {
                    provider: "fake_translate".into(),
                    message: "nope".into(),
                });
            }
            Ok(TranslateOutput {
                text: format!("译:{}", req.text),
                detected_source: Some("en".into()),
            })
        }
    }

    #[derive(Default)]
    struct MemoryHistory {
        inner: Mutex<Mem>,
    }

    #[derive(Default)]
    struct Mem {
        sessions: Vec<(i64, bool)>,
        segments: Vec<SubtitleSegment>,
        next_id: i64,
        end_calls: usize,
    }

    impl HistoryStore for MemoryHistory {
        fn create_session(&self, _source_lang: &str, _target_lang: &str) -> AppResult<i64> {
            let mut mem = self.inner.lock().unwrap();
            let id = mem.sessions.len() as i64 + 1;
            mem.sessions.push((id, false));
            Ok(id)
        }

        fn end_session(&self, session_id: i64) -> AppResult<()> {
            let mut mem = self.inner.lock().unwrap();
            if let Some((_, ended)) = mem.sessions.iter_mut().find(|(id, _)| *id == session_id) {
                *ended = true;
            }
            mem.end_calls += 1;
            Ok(())
        }

        fn add_segment(
            &self,
            session_id: i64,
            ts_ms: i64,
            original: &str,
            translated: Option<&str>,
            detected_lang: Option<&str>,
            duration_ms: u32,
            latency_ms: u32,
        ) -> AppResult<i64> {
            let mut mem = self.inner.lock().unwrap();
            mem.next_id += 1;
            let id = mem.next_id;
            mem.segments.push(SubtitleSegment {
                id,
                session_id,
                ts_ms,
                original: original.into(),
                translated: translated.map(str::to_string),
                detected_lang: detected_lang.map(str::to_string),
                duration_ms,
                latency_ms,
            });
            Ok(id)
        }

        fn list_sessions(&self) -> AppResult<Vec<SessionSummary>> {
            unimplemented!()
        }
        fn session_segments(&self, _session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
            unimplemented!()
        }
        fn delete_session(&self, _session_id: i64) -> AppResult<()> {
            unimplemented!()
        }
        fn clear_all(&self) -> AppResult<()> {
            unimplemented!()
        }
        fn session_markdown(&self, _session_id: i64) -> AppResult<String> {
            unimplemented!()
        }
    }

    fn speech_chunk(ms: u32) -> Vec<f32> {
        let n = TARGET_SAMPLE_RATE as usize * ms as usize / 1000;
        (0..n)
            .map(|i| {
                (i as f32 * 2.0 * std::f32::consts::PI * 440.0 / TARGET_SAMPLE_RATE as f32).sin()
                    * 0.1
            })
            .collect()
    }

    fn silence_chunk(ms: u32) -> Vec<f32> {
        vec![0.0; TARGET_SAMPLE_RATE as usize * ms as usize / 1000]
    }

    fn speech_then_silence() -> VecDeque<Vec<f32>> {
        VecDeque::from(vec![speech_chunk(600), silence_chunk(600)])
    }

    fn default_segmenter_config() -> SegmenterConfig {
        let audio = Settings::default().audio;
        SegmenterConfig {
            sample_rate: TARGET_SAMPLE_RATE,
            silence_ms: audio.silence_ms,
            min_speech_ms: audio.min_speech_ms,
            max_segment_ms: audio.max_segment_ms,
            threshold: audio.threshold,
        }
    }

    fn collecting_sink() -> (EventSink, Arc<Mutex<Vec<PipelineEvent>>>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let target = events.clone();
        let sink: EventSink = Arc::new(move |event| target.lock().unwrap().push(event));
        (sink, events)
    }

    async fn wait_idle(state: &Arc<Mutex<PipelineState>>) {
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if !state.lock().unwrap().running {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "pipeline did not become idle in time: {:?}",
                *state.lock().unwrap()
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    fn fake_providers() -> ProviderFactory {
        ProviderFactory {
            asr: Arc::new(|_| Arc::new(FakeAsr { fail: false }) as Arc<dyn AsrProvider>),
            translate: Arc::new(|_| {
                Arc::new(FakeTranslator { fail: false }) as Arc<dyn TranslateProvider>
            }),
        }
    }

    fn source_factory(
        make: impl Fn() -> VecDeque<Vec<f32>> + Send + Sync + 'static,
    ) -> SourceFactory {
        Arc::new(move |_kind, _device| {
            Ok(Box::new(FakeSource { chunks: make() }) as Box<dyn AudioSource + Send>)
        })
    }

    fn endless_source_factory() -> SourceFactory {
        Arc::new(|_kind, _device| {
            Ok(Box::new(EndlessSource {
                stopped: Arc::new(AtomicBool::new(false)),
            }) as Box<dyn AudioSource + Send>)
        })
    }

    fn has_subtitle(events: &[PipelineEvent], original: &str, translated: Option<&str>) -> bool {
        events.iter().any(|event| {
            matches!(
                event,
                PipelineEvent::Subtitle(SubtitleSegment {
                    original: o,
                    translated: t,
                    ..
                }) if o == original && t.as_deref() == translated
            )
        })
    }

    fn has_error(events: &[PipelineEvent], phase: &str) -> bool {
        events
            .iter()
            .any(|event| matches!(event, PipelineEvent::Error { phase: p, .. } if p == phase))
    }

    #[tokio::test]
    async fn pipeline_transcribes_translates_persists_and_emits_subtitle() {
        let history = Arc::new(MemoryHistory::default());
        assert_eq!(history.create_session("auto", "zh-CN").unwrap(), 1);
        let (sink, events) = collecting_sink();
        let pipeline = Pipeline::new(
            Arc::new(FakeAsr { fail: false }),
            Arc::new(FakeTranslator { fail: false }),
            history.clone(),
            sink,
            default_segmenter_config(),
            "auto".into(),
            "zh-CN".into(),
        );
        pipeline
            .start(
                1,
                Box::new(FakeSource {
                    chunks: speech_then_silence(),
                }),
            )
            .unwrap();
        wait_idle(&pipeline.shared_state()).await;

        let events = events.lock().unwrap();
        assert!(has_subtitle(&events, "hello world", Some("译:hello world")));
        let mem = history.inner.lock().unwrap();
        assert_eq!(mem.segments.len(), 1);
        assert_eq!(mem.segments[0].original, "hello world");
        assert_eq!(
            mem.segments[0].translated.as_deref(),
            Some("译:hello world")
        );
        assert_eq!(mem.segments[0].detected_lang.as_deref(), Some("en"));
        assert!(mem.sessions[0].1);
        assert_eq!(mem.end_calls, 1);
        let state = pipeline.state();
        assert!(!state.running);
        assert_eq!(state.phase, PipelinePhase::Idle);
    }

    #[tokio::test]
    async fn translation_failure_keeps_original_and_continues_listening() {
        let history = Arc::new(MemoryHistory::default());
        let (sink, events) = collecting_sink();
        let pipeline = Pipeline::new(
            Arc::new(FakeAsr { fail: false }),
            Arc::new(FakeTranslator { fail: true }),
            history.clone(),
            sink,
            default_segmenter_config(),
            "auto".into(),
            "zh-CN".into(),
        );
        pipeline
            .start(
                1,
                Box::new(FakeSource {
                    chunks: speech_then_silence(),
                }),
            )
            .unwrap();
        wait_idle(&pipeline.shared_state()).await;

        let events = events.lock().unwrap();
        assert!(has_subtitle(&events, "hello world", None));
        assert!(has_error(&events, "翻译"));
        let mem = history.inner.lock().unwrap();
        assert_eq!(mem.segments.len(), 1);
        assert!(mem.segments[0].translated.is_none());
        assert_eq!(pipeline.state().phase, PipelinePhase::Idle);
    }

    #[tokio::test]
    async fn asr_failure_emits_error_and_persists_nothing() {
        let history = Arc::new(MemoryHistory::default());
        let (sink, events) = collecting_sink();
        let pipeline = Pipeline::new(
            Arc::new(FakeAsr { fail: true }),
            Arc::new(FakeTranslator { fail: false }),
            history.clone(),
            sink,
            default_segmenter_config(),
            "auto".into(),
            "zh-CN".into(),
        );
        pipeline
            .start(
                1,
                Box::new(FakeSource {
                    chunks: speech_then_silence(),
                }),
            )
            .unwrap();
        wait_idle(&pipeline.shared_state()).await;

        let events = events.lock().unwrap();
        assert!(!events
            .iter()
            .any(|event| matches!(event, PipelineEvent::Subtitle(_))));
        assert!(has_error(&events, "识别"));
        let mem = history.inner.lock().unwrap();
        assert!(mem.segments.is_empty());
        assert_eq!(pipeline.state().phase, PipelinePhase::Idle);
    }

    #[tokio::test]
    async fn stop_ends_session_once_and_returns_idle() {
        let history = Arc::new(MemoryHistory::default());
        assert_eq!(history.create_session("auto", "zh-CN").unwrap(), 1);
        let (sink, _events) = collecting_sink();
        let pipeline = Pipeline::new(
            Arc::new(FakeAsr { fail: false }),
            Arc::new(FakeTranslator { fail: false }),
            history.clone(),
            sink,
            default_segmenter_config(),
            "auto".into(),
            "zh-CN".into(),
        );
        pipeline
            .start(
                1,
                Box::new(EndlessSource {
                    stopped: Arc::new(AtomicBool::new(false)),
                }),
            )
            .unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        let state = pipeline.stop().await.unwrap();
        assert_eq!(state.phase, PipelinePhase::Idle);
        assert!(!state.running);
        let mem = history.inner.lock().unwrap();
        assert_eq!(mem.end_calls, 1);
        assert!(mem.sessions[0].1);
    }

    #[test]
    fn queue_drops_oldest_when_full() {
        let queue = SegmentQueue::new(4);
        for i in 0..=4 {
            queue.push(vec![i as f32]);
        }
        assert_eq!(queue.len(), 4);
        for expected in 1..=4 {
            assert_eq!(queue.pop(), Some(vec![expected as f32]));
        }
        assert_eq!(queue.pop(), None);
    }

    #[tokio::test]
    async fn service_start_creates_session_and_stop_ends_it() {
        let history = Arc::new(MemoryHistory::default());
        let (sink, events) = collecting_sink();
        let service = PipelineService::new(
            history.clone(),
            sink,
            fake_providers(),
            source_factory(speech_then_silence),
        );
        let started = service.start(&Settings::default()).await.unwrap();
        assert!(started.running);
        assert_eq!(started.session_id, Some(1));
        wait_idle(&service.shared_state()).await;
        let stopped = service.stop().await.unwrap();
        assert_eq!(stopped.phase, PipelinePhase::Idle);
        assert!(!stopped.running);

        let mem = history.inner.lock().unwrap();
        assert_eq!(mem.sessions.len(), 1);
        assert!(mem.sessions[0].1);
        assert_eq!(mem.end_calls, 1);
        assert_eq!(mem.segments.len(), 1);
        let events = events.lock().unwrap();
        assert!(has_subtitle(&events, "hello world", Some("译:hello world")));
    }

    #[tokio::test]
    async fn service_start_twice_errors() {
        let history = Arc::new(MemoryHistory::default());
        let (sink, _events) = collecting_sink();
        let service = PipelineService::new(
            history.clone(),
            sink,
            fake_providers(),
            endless_source_factory(),
        );
        let settings = Settings::default();
        service.start(&settings).await.unwrap();
        let second = service.start(&settings).await;
        assert!(matches!(second, Err(AppError::Validation(_))));
        assert_eq!(history.inner.lock().unwrap().sessions.len(), 1);
        let stopped = service.stop().await.unwrap();
        assert_eq!(stopped.phase, PipelinePhase::Idle);
        assert_eq!(history.inner.lock().unwrap().end_calls, 1);
    }

    #[tokio::test]
    async fn service_test_translation_uses_configured_provider() {
        let history = Arc::new(MemoryHistory::default());
        let (sink, _events) = collecting_sink();
        let service = PipelineService::new(
            history,
            sink,
            fake_providers(),
            source_factory(speech_then_silence),
        );
        let out = service
            .test_translation(&Settings::default(), "hi")
            .await
            .unwrap();
        assert_eq!(out.text, "译:hi");
    }
}
