//! 采集 → 分段/流式识别 → 翻译 → 落库/发事件的管线与门面服务。
pub mod filter;
pub mod worker;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::JoinHandle as ThreadJoinHandle;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Notify};
use tokio::task::JoinHandle as TaskJoinHandle;
use crate::audio::pcm::{decode_wav_mono, encode_wav_16k_mono, resample, rms, TARGET_SAMPLE_RATE};
use crate::audio::segmenter::{Segmenter, SegmenterConfig};
use crate::audio::AudioSource;
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::iso639_1;
use crate::domain::settings::{AsrSettings, AudioSettings, ProxySettings, Settings, TranslationSettings};
use crate::domain::subtitle::{InterimSubtitle, PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::cache::TranslationCache;
use crate::providers::speaker::SpeakerTracker;
use crate::providers::{self, AsrInput, AsrOutput, AsrProvider, StreamingRecognizer, TranslateOutput, TranslateProvider};
use crate::runtime_stats::RuntimeStats;
use crate::storage::history_store::HistoryStore;
use self::worker::{
    AsrSessionState, PhaseKind, RecognizedSegment, SessionAudioWriter, SharedConfig, TranslateSessionState,
    WorkerConfig, WorkerContext,
};
const RECONNECT_MAX_ATTEMPTS: u32 = 10;
const RECONNECT_BASE_MS: u64 = 500;
const RECONNECT_MAX_MS: u64 = 3000;
const STREAM_FEED_SAMPLES: usize = TARGET_SAMPLE_RATE as usize / 10;
const PARTIAL_THROTTLE: Duration = Duration::from_millis(150);
#[derive(Clone, Debug, PartialEq)]
pub enum PipelineEvent {
    Subtitle(SubtitleSegment),
    Interim(InterimSubtitle),
    State(PipelineState),
    Level(f32),
    Error { phase: String, message: String },
    Dropped { session_id: i64, dropped: u64 },
    RetranslateProgress { session_id: i64, done: u32, total: u32 },
}
pub type EventSink = Arc<dyn Fn(PipelineEvent) + Send + Sync>;
pub type SourceProvider = Arc<dyn Fn() -> AppResult<Box<dyn AudioSource + Send>> + Send + Sync>;
pub(crate) fn context_line(original: &str, translated: &str) -> String {
    format!("{original} => {translated}")
}
/// 有界队列：满时丢弃最旧条目，`push` 返回被丢弃的条目数。
pub struct SegmentQueue {
    inner: Mutex<VecDeque<Vec<f32>>>,
    capacity: usize,
}
impl SegmentQueue {
    pub fn new(capacity: usize) -> Self {
        Self { inner: Mutex::new(VecDeque::new()), capacity: capacity.max(1) }
    }
    pub fn push(&self, segment: Vec<f32>) -> u64 {
        let mut inner = self.inner.lock().unwrap();
        let mut dropped = 0;
        while inner.len() >= self.capacity {
            inner.pop_front();
            dropped += 1;
        }
        inner.push_back(segment);
        dropped
    }
    pub fn pop(&self) -> Option<Vec<f32>> {
        self.inner.lock().unwrap().pop_front()
    }
    pub fn clear(&self) {
        self.inner.lock().unwrap().clear();
    }
}
#[derive(Clone)]
struct CaptureControl {
    session_id: i64,
    stop: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    queue: Arc<SegmentQueue>,
    notify: Arc<Notify>,
    closed: Arc<AtomicBool>,
    dropped: Arc<AtomicU64>,
    runtime: Arc<RuntimeStats>,
    auto_reconnect: bool,
}
impl CaptureControl {
    fn record_dropped(&self, count: u64, sink: &EventSink) {
        if count == 0 {
            return;
        }
        self.runtime.add_dropped(count);
        let total = self.dropped.fetch_add(count, Ordering::Relaxed) + count;
        (sink)(PipelineEvent::Dropped { session_id: self.session_id, dropped: total });
    }
}
struct RunningHandle {
    session_id: i64,
    finalized: Arc<AtomicBool>,
    commit_gate: Arc<Mutex<()>>,
    capture_thread: Option<ThreadJoinHandle<()>>,
    consumer: TaskJoinHandle<()>,
    control: CaptureControl,
    source_factory: SourceProvider,
}
pub struct Pipeline {
    cfg: Arc<WorkerConfig>,
    shared: Arc<SharedConfig>,
    runtime: Arc<RuntimeStats>,
    translate_factory: TranslateFactory,
    translation_cache: Arc<TranslationCache>,
    running: Mutex<Option<RunningHandle>>,
}
impl Pipeline {
    fn new(
        cfg: Arc<WorkerConfig>,
        shared: Arc<SharedConfig>,
        runtime: Arc<RuntimeStats>,
        translate_factory: TranslateFactory,
        translation_cache: Arc<TranslationCache>,
    ) -> Self {
        Self { cfg, shared, runtime, translate_factory, translation_cache, running: Mutex::new(None) }
    }
    pub fn start(
        &self,
        source: Box<dyn AudioSource + Send>,
        source_factory: SourceProvider,
        auto_reconnect: bool,
        queue_capacity: usize,
    ) -> AppResult<()> {
        if self.cfg.state.lock().unwrap().running {
            return Err(AppError::Validation("已有翻译会话正在运行".into()));
        }
        let session_id = self.cfg.session_id;
        let listening = session_state(session_id, PipelinePhase::Listening);
        *self.cfg.state.lock().unwrap() = listening.clone();
        (self.cfg.sink)(PipelineEvent::State(listening));
        let control = CaptureControl {
            session_id,
            stop: Arc::new(AtomicBool::new(false)),
            paused: Arc::new(AtomicBool::new(false)),
            queue: Arc::new(SegmentQueue::new(queue_capacity)),
            notify: Arc::new(Notify::new()),
            closed: Arc::new(AtomicBool::new(false)),
            dropped: Arc::new(AtomicU64::new(0)),
            runtime: self.runtime.clone(),
            auto_reconnect,
        };
        let commit_gate = Arc::new(Mutex::new(()));
        let streaming = self.cfg.streaming.clone();
        let capture_thread = self
            .spawn_capture(source, source_factory.clone(), control.clone(), streaming.is_some())
            .inspect_err(|_| {
                let idle = PipelineState::idle();
                *self.cfg.state.lock().unwrap() = idle.clone();
                (self.cfg.sink)(PipelineEvent::State(idle));
            })?;
        let finalized = Arc::new(AtomicBool::new(false));
        let ctx = WorkerContext {
            cfg: self.cfg.clone(),
            cancel: control.stop.clone(),
            paused: control.paused.clone(),
            commit_gate: commit_gate.clone(),
            session_id,
            phase: Arc::new(worker::PhaseState::default()),
        };
        let speaker_tracker = SpeakerTracker::load(&self.cfg.diarization);
        let capacity = queue_capacity.max(1);
        let consumer = match streaming {
            Some(recognizer) => tokio::spawn(consume_streaming(control.clone(), finalized.clone(), ctx, recognizer, capacity, speaker_tracker)),
            None => tokio::spawn(consume_segments(control.clone(), finalized.clone(), ctx, capacity, speaker_tracker)),
        };
        *self.running.lock().unwrap() = Some(RunningHandle {
            session_id,
            finalized,
            commit_gate,
            capture_thread: Some(capture_thread),
            consumer,
            control,
            source_factory,
        });
        Ok(())
    }
    fn spawn_capture(
        &self,
        source: Box<dyn AudioSource + Send>,
        source_factory: SourceProvider,
        control: CaptureControl,
        streaming: bool,
    ) -> AppResult<ThreadJoinHandle<()>> {
        let cfg = self.cfg.clone();
        std::thread::Builder::new()
            .name("shio-capture".into())
            .spawn(move || capture_loop(source, source_factory, cfg, control, streaming))
            .map_err(|err| AppError::Io(format!("无法启动采集线程：{err}")))
    }
    pub async fn pause(&self) -> AppResult<PipelineState> {
        let (session_id, capture_thread) = {
            let mut running = self.running.lock().unwrap();
            let Some(handle) = running.as_mut() else {
                return Ok(self.state());
            };
            if handle.control.paused.load(Ordering::SeqCst) {
                return Ok(self.state());
            }
            handle.control.paused.store(true, Ordering::SeqCst);
            (handle.session_id, handle.capture_thread.take())
        };
        join_capture(capture_thread).await;
        if let Some(handle) = self.running.lock().unwrap().as_ref() {
            handle.control.queue.clear();
        }
        let next = {
            let mut current = self.cfg.state.lock().unwrap();
            if current.running && current.session_id == Some(session_id) {
                let paused = session_state(session_id, PipelinePhase::Paused);
                *current = paused.clone();
                Some(paused)
            } else {
                None
            }
        };
        let Some(state) = next else {
            return Ok(self.state());
        };
        (self.cfg.sink)(PipelineEvent::State(state.clone()));
        Ok(state)
    }
    pub async fn resume(&self) -> AppResult<PipelineState> {
        let mut running = self.running.lock().unwrap();
        let Some(handle) = running.as_mut() else {
            return Ok(self.state());
        };
        if !handle.control.paused.load(Ordering::SeqCst) || !self.cfg.state.lock().unwrap().running {
            return Ok(self.state());
        }
        let source = (handle.source_factory)()?;
        handle.control.paused.store(false, Ordering::SeqCst);
        let capture_thread = match self.spawn_capture(source, handle.source_factory.clone(), handle.control.clone(), self.cfg.streaming.is_some()) {
            Ok(thread) => thread,
            Err(err) => {
                handle.control.paused.store(true, Ordering::SeqCst);
                return Err(err);
            }
        };
        handle.capture_thread = Some(capture_thread);
        let listening = session_state(handle.session_id, PipelinePhase::Listening);
        *self.cfg.state.lock().unwrap() = listening.clone();
        drop(running);
        (self.cfg.sink)(PipelineEvent::State(listening.clone()));
        Ok(listening)
    }
    pub async fn stop(&self) -> AppResult<PipelineState> {
        let handle = self.running.lock().unwrap().take();
        let Some(mut handle) = handle else {
            return Ok(self.state());
        };
        {
            let _gate = handle.commit_gate.lock().unwrap();
            handle.control.stop.store(true, Ordering::SeqCst);
        }
        join_capture(handle.capture_thread.take()).await;
        handle.control.queue.clear();
        handle.control.closed.store(true, Ordering::SeqCst);
        handle.control.notify.notify_one();
        let mut consumer = handle.consumer;
        if tokio::time::timeout(Duration::from_secs(2), &mut consumer).await.is_err() {
            consumer.abort();
            let _ = consumer.await;
        }
        finalize_session(&self.cfg, handle.session_id, &handle.finalized);
        Ok(self.state())
    }
    pub fn state(&self) -> PipelineState {
        self.cfg.state.lock().unwrap().clone()
    }
    /// 运行中热更新：重建翻译器后一次性替换翻译器、分段阈值、提示词与双向开关；空闲时不做任何事。
    pub fn apply_settings(&self, settings: &Settings) -> AppResult<()> {
        if !self.cfg.state.lock().unwrap().running {
            return Ok(());
        }
        let translator = (self.translate_factory)(&settings.translation, &settings.proxy, &self.translation_cache, &self.runtime)?;
        let segmenter = SegmenterConfig {
            sample_rate: TARGET_SAMPLE_RATE,
            silence_ms: settings.audio.silence_ms,
            min_speech_ms: settings.audio.min_speech_ms,
            max_segment_ms: settings.audio.max_segment_ms,
            threshold: settings.audio.threshold,
        };
        *self.shared.segmenter.write().unwrap() = segmenter;
        *self.shared.asr_prompt.write().unwrap() = providers::asr_glossary_prompt(&settings.translation.glossary);
        *self.shared.target_lang.write().unwrap() = settings.translation.target_language.clone();
        *self.shared.secondary_target_lang.write().unwrap() = settings.translation.secondary_target_language.clone();
        self.shared.bidirectional.store(settings.translation.bidirectional, Ordering::SeqCst);
        *self.shared.translator.write().unwrap() = translator;
        Ok(())
    }
}
fn session_state(session_id: i64, phase: PipelinePhase) -> PipelineState {
    PipelineState { running: true, session_id: Some(session_id), phase, error: None }
}
fn asr_language(source_lang: &str) -> Option<String> {
    match source_lang {
        "auto" => None,
        other => iso639_1(other).map(str::to_string),
    }
}
async fn join_capture(thread: Option<ThreadJoinHandle<()>>) {
    if let Some(thread) = thread {
        let _ = tokio::task::spawn_blocking(move || drop(thread.join())).await;
    }
}
fn wrap_sink(sink: EventSink, state: Arc<Mutex<PipelineState>>) -> EventSink {
    Arc::new(move |event| {
        if let PipelineEvent::State(next) = &event {
            *state.lock().unwrap() = next.clone();
        }
        sink(event);
    })
}
fn reconnect_backoff(attempt: u32) -> Duration {
    let shift = attempt.saturating_sub(1).min(3);
    Duration::from_millis((RECONNECT_BASE_MS << shift).min(RECONNECT_MAX_MS))
}
fn capture_loop(
    mut source: Box<dyn AudioSource + Send>,
    source_factory: SourceProvider,
    cfg: Arc<WorkerConfig>,
    control: CaptureControl,
    streaming: bool,
) {
    let mut current_config = cfg.shared.segmenter.read().unwrap().clone();
    let mut segmenter = (!streaming).then(|| Segmenter::new(current_config.clone()));
    let mut last_level: Option<Instant> = None;
    let mut reconnect_attempts: u32 = 0;
    loop {
        if control.stop.load(Ordering::SeqCst) || control.paused.load(Ordering::SeqCst) {
            source.stop();
            break;
        }
        let failure = match source.next_chunk() {
            Ok(Some(chunk)) => {
                reconnect_attempts = 0;
                if chunk.is_empty() {
                    continue;
                }
                if streaming {
                    if last_level.is_none_or(|t| t.elapsed() >= Duration::from_millis(100)) {
                        last_level = Some(Instant::now());
                        (cfg.sink)(PipelineEvent::Level(rms(&chunk)));
                    }
                    let dropped = control.queue.push(chunk);
                    control.record_dropped(dropped, &cfg.sink);
                    control.notify.notify_one();
                } else {
                    let latest = cfg.shared.segmenter.read().unwrap().clone();
                    if latest != current_config {
                        current_config = latest;
                        segmenter = Some(Segmenter::new(current_config.clone()));
                    }
                    if let Some(segmenter) = segmenter.as_mut() {
                        for segment in segmenter.push(&chunk) {
                            let dropped = control.queue.push(segment);
                            control.record_dropped(dropped, &cfg.sink);
                            control.notify.notify_one();
                        }
                        if last_level.is_none_or(|t| t.elapsed() >= Duration::from_millis(100)) {
                            last_level = Some(Instant::now());
                            (cfg.sink)(PipelineEvent::Level(segmenter.last_rms()));
                        }
                    }
                }
                continue;
            }
            Ok(None) => None,
            Err(err) => Some(err.to_string()),
        };
        if control.stop.load(Ordering::SeqCst) || control.paused.load(Ordering::SeqCst) {
            source.stop();
            break;
        }
        if !control.auto_reconnect {
            if let Some(message) = failure {
                (cfg.sink)(PipelineEvent::Error { phase: "音频".into(), message });
            }
            break;
        }
        source.stop();
        let mut last_error = failure.unwrap_or_else(|| "音频源已断开".to_string());
        let mut reopened: Option<Box<dyn AudioSource + Send>> = None;
        while reconnect_attempts < RECONNECT_MAX_ATTEMPTS {
            if control.stop.load(Ordering::SeqCst) || control.paused.load(Ordering::SeqCst) {
                break;
            }
            reconnect_attempts += 1;
            control.runtime.add_reconnect();
            (cfg.sink)(PipelineEvent::State(session_state(control.session_id, PipelinePhase::Reconnecting)));
            let wake = Instant::now() + reconnect_backoff(reconnect_attempts);
            while Instant::now() < wake {
                if control.stop.load(Ordering::SeqCst) || control.paused.load(Ordering::SeqCst) {
                    break;
                }
                let remain = wake.saturating_duration_since(Instant::now());
                std::thread::sleep(Duration::from_millis(50).min(remain));
            }
            if control.stop.load(Ordering::SeqCst) || control.paused.load(Ordering::SeqCst) {
                break;
            }
            match (source_factory)() {
                Ok(next) => {
                    reopened = Some(next);
                    break;
                }
                Err(err) => last_error = err.to_string(),
            }
        }
        match reopened {
            Some(next) => {
                source = next;
                if !control.paused.load(Ordering::SeqCst) {
                    (cfg.sink)(PipelineEvent::State(session_state(control.session_id, PipelinePhase::Listening)));
                }
            }
            None => {
                if !control.stop.load(Ordering::SeqCst) && !control.paused.load(Ordering::SeqCst) {
                    (cfg.sink)(PipelineEvent::Error {
                        phase: "音频".into(),
                        message: format!("音频采集中断，重连 {RECONNECT_MAX_ATTEMPTS} 次后仍未恢复：{last_error}"),
                    });
                }
                break;
            }
        }
    }
    if !control.paused.load(Ordering::SeqCst) {
        control.closed.store(true, Ordering::SeqCst);
        control.notify.notify_one();
    }
}
async fn finish_translator(task: &mut TaskJoinHandle<()>) {
    if tokio::time::timeout(Duration::from_secs(1), &mut *task).await.is_err() {
        task.abort();
        let _ = (&mut *task).await;
    }
}
async fn translate_worker(ctx: WorkerContext, mut rx: mpsc::Receiver<RecognizedSegment>, speaker_tracker: Option<SpeakerTracker>) {
    let mut state = TranslateSessionState::default();
    let mut speaker_tracker = speaker_tracker;
    while let Some(segment) = rx.recv().await {
        if ctx.is_cancelled() {
            break;
        }
        worker::translate_and_persist(segment, &ctx, &mut state, &mut speaker_tracker).await;
    }
}
async fn consume_segments(
    control: CaptureControl,
    finalized: Arc<AtomicBool>,
    ctx: WorkerContext,
    capacity: usize,
    speaker_tracker: Option<SpeakerTracker>,
) {
    let (tx, rx) = mpsc::channel::<RecognizedSegment>(capacity);
    let mut translator_task = tokio::spawn(translate_worker(ctx.clone(), rx, speaker_tracker));
    let mut session = AsrSessionState::default();
    let mut interim_id: u64 = 0;
    loop {
        if ctx.is_cancelled() {
            break;
        }
        if let Some(samples) = control.queue.pop() {
            interim_id += 1;
            if let Some(segment) = worker::recognize_segment(samples, &ctx, interim_id, &mut session).await {
                if tx.send(segment).await.is_err() {
                    break;
                }
            }
            continue;
        }
        if control.closed.load(Ordering::SeqCst) {
            break;
        }
        control.notify.notified().await;
    }
    drop(tx);
    finish_translator(&mut translator_task).await;
    finalize_session(&ctx.cfg, ctx.session_id, &finalized);
}
fn streaming_detected_language(ctx: &WorkerContext) -> Option<String> {
    (ctx.cfg.source_lang != "auto").then(|| ctx.cfg.source_lang.clone())
}
fn throttle_ready_at() -> Instant {
    Instant::now().checked_sub(PARTIAL_THROTTLE).unwrap_or_else(Instant::now)
}
async fn consume_streaming(
    control: CaptureControl,
    finalized: Arc<AtomicBool>,
    ctx: WorkerContext,
    recognizer: Arc<dyn StreamingRecognizer>,
    capacity: usize,
    speaker_tracker: Option<SpeakerTracker>,
) {
    let (tx, rx) = mpsc::channel::<RecognizedSegment>(capacity);
    let mut translator_task = tokio::spawn(translate_worker(ctx.clone(), rx, speaker_tracker));
    let mut stream = match recognizer.create_stream() {
        Ok(stream) => stream,
        Err(err) => {
            ctx.emit_error("识别", err.to_string());
            drop(tx);
            finish_translator(&mut translator_task).await;
            finalize_session(&ctx.cfg, ctx.session_id, &finalized);
            return;
        }
    };
    let mut asr_state = AsrSessionState::default();
    let mut pending: Vec<f32> = Vec::new();
    let mut segment_samples: Vec<f32> = Vec::new();
    let mut segment_ts_ms: i64 = 0;
    let mut segment_active = false;
    let mut interim_id: u64 = 0;
    let mut last_partial = String::new();
    let mut last_partial_at = throttle_ready_at();
    'outer: loop {
        if ctx.is_cancelled() {
            break;
        }
        if let Some(chunk) = control.queue.pop() {
            pending.extend_from_slice(&chunk);
            while pending.len() >= STREAM_FEED_SAMPLES {
                let feed: Vec<f32> = pending.drain(..STREAM_FEED_SAMPLES).collect();
                if !segment_active {
                    segment_active = true;
                    segment_ts_ms = chrono::Utc::now().timestamp_millis();
                }
                segment_samples.extend_from_slice(&feed);
                let _guard = ctx.phase_guard(PhaseKind::Asr);
                if let Err(err) = stream.accept_samples(&feed) {
                    ctx.emit_error("识别", err.to_string());
                    let _ = stream.reset();
                    pending.clear();
                    segment_samples.clear();
                    last_partial.clear();
                    last_partial_at = throttle_ready_at();
                    segment_active = false;
                    break;
                }
                match stream.partial() {
                    Ok(text) => {
                        if !text.is_empty() && text != last_partial && last_partial_at.elapsed() >= PARTIAL_THROTTLE {
                            last_partial = text.clone();
                            last_partial_at = Instant::now();
                            let duration_ms = (segment_samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
                            (ctx.cfg.sink)(PipelineEvent::Interim(InterimSubtitle {
                                session_id: ctx.session_id,
                                interim_id: interim_id + 1,
                                ts_ms: segment_ts_ms,
                                original: text,
                                detected_lang: streaming_detected_language(&ctx),
                                duration_ms,
                            }));
                        }
                    }
                    Err(err) => ctx.emit_error("识别", err.to_string()),
                }
                if stream.is_endpoint() {
                    let started = Instant::now();
                    let raw_text = match stream.finish_segment() {
                        Ok(text) => text,
                        Err(err) => {
                            ctx.emit_error("识别", err.to_string());
                            String::new()
                        }
                    };
                    let duration_ms = (segment_samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
                    let samples = std::mem::take(&mut segment_samples);
                    let ts_ms = segment_ts_ms;
                    segment_active = false;
                    last_partial.clear();
                    last_partial_at = throttle_ready_at();
                    let detected_lang = streaming_detected_language(&ctx);
                    let Some(text) = filter::filter_transcript(&raw_text, asr_state.last_accepted.as_deref()) else {
                        continue;
                    };
                    interim_id += 1;
                    asr_state.last_accepted = Some(text.clone());
                    {
                        let _gate = ctx.commit_gate.lock().unwrap();
                        if ctx.is_cancelled() {
                            break 'outer;
                        }
                        (ctx.cfg.sink)(PipelineEvent::Interim(InterimSubtitle {
                            session_id: ctx.session_id,
                            interim_id,
                            ts_ms,
                            original: text.clone(),
                            detected_lang: detected_lang.clone(),
                            duration_ms,
                        }));
                    }
                    if ctx.is_cancelled() {
                        break 'outer;
                    }
                    let segment = RecognizedSegment { interim_id, ts_ms, text, detected_lang, duration_ms, samples, started };
                    if tx.send(segment).await.is_err() {
                        break 'outer;
                    }
                }
            }
            continue;
        }
        if control.closed.load(Ordering::SeqCst) {
            break;
        }
        control.notify.notified().await;
    }
    drop(tx);
    finish_translator(&mut translator_task).await;
    finalize_session(&ctx.cfg, ctx.session_id, &finalized);
}
fn finalize_session(cfg: &WorkerConfig, session_id: i64, finalized: &AtomicBool) {
    if finalized.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(writer) = &cfg.audio_writer {
        writer.finalize();
    }
    if cfg.persist {
        if let Err(err) = cfg.history.end_session(session_id) {
            if !matches!(err, AppError::NotFound(_)) {
                let message = err.to_string();
                (cfg.sink)(PipelineEvent::Error { phase: "存储".into(), message });
            }
        }
    }
    let idle = PipelineState::idle();
    *cfg.state.lock().unwrap() = idle.clone();
    (cfg.sink)(PipelineEvent::State(idle));
}
pub type AsrFactory = Arc<dyn Fn(&AsrSettings, &ProxySettings) -> AppResult<Arc<dyn AsrProvider>> + Send + Sync>;
pub type TranslateFactory = Arc<
    dyn Fn(
            &TranslationSettings,
            &ProxySettings,
            &Arc<TranslationCache>,
            &Arc<RuntimeStats>,
        ) -> AppResult<Arc<dyn TranslateProvider>>
        + Send
        + Sync,
>;
pub struct ProviderFactory {
    pub asr: AsrFactory,
    pub translate: TranslateFactory,
}
impl ProviderFactory {
    pub fn production() -> Self {
        Self { asr: Arc::new(providers::build_asr_provider), translate: Arc::new(providers::build_translate_provider) }
    }
}
pub type SourceFactory = Arc<dyn Fn(&AudioSettings, &Arc<RuntimeStats>) -> AppResult<Box<dyn AudioSource + Send>> + Send + Sync>;
pub struct PipelineService {
    history: Arc<dyn HistoryStore>,
    sink: EventSink,
    providers: ProviderFactory,
    sources: SourceFactory,
    state: Arc<Mutex<PipelineState>>,
    pipeline: Mutex<Option<Arc<Pipeline>>>,
    translation_cache: Arc<TranslationCache>,
    runtime_stats: Arc<RuntimeStats>,
}
impl PipelineService {
    pub fn new(
        history: Arc<dyn HistoryStore>,
        sink: EventSink,
        providers: ProviderFactory,
        sources: SourceFactory,
        translation_cache: Arc<TranslationCache>,
        runtime_stats: Arc<RuntimeStats>,
    ) -> Self {
        let state = Arc::new(Mutex::new(PipelineState::idle()));
        let sink = wrap_sink(sink, state.clone());
        Self { history, sink, providers, sources, state, pipeline: Mutex::new(None), translation_cache, runtime_stats }
    }
    pub fn state(&self) -> PipelineState {
        self.state.lock().unwrap().clone()
    }
    pub async fn start(&self, settings: &Settings, resume: bool) -> AppResult<PipelineState> {
        if self.state.lock().unwrap().running {
            return Err(AppError::Validation("已有翻译会话正在运行".into()));
        }
        let asr = (self.providers.asr)(&settings.asr, &settings.proxy)?;
        let streaming = asr.streaming();
        let translator = (self.providers.translate)(&settings.translation, &settings.proxy, &self.translation_cache, &self.runtime_stats)?;
        let mut source = (self.sources)(&settings.audio, &self.runtime_stats)?;
        let persist = settings.history.enabled;
        let session_id = if !persist {
            -1
        } else {
            let created = if resume {
                match self.history.last_open_session() {
                    Ok(Some(summary)) => Ok(summary.id),
                    Ok(None) => self.history.create_session(&settings.translation.source_language, &settings.translation.target_language),
                    Err(err) => Err(err),
                }
            } else {
                self.history.end_stale_sessions().and_then(|_| self.history.create_session(&settings.translation.source_language, &settings.translation.target_language))
            };
            match created {
                Ok(id) => id,
                Err(err) => {
                    source.stop();
                    return Err(err);
                }
            }
        };
        let audio_writer = if persist && settings.history.keep_audio {
            match SessionAudioWriter::create(session_id) {
                Ok(writer) => Some(Arc::new(writer)),
                Err(err) => {
                    log::warn!("创建会话音频文件失败：{err}");
                    None
                }
            }
        } else {
            None
        };
        let segmenter_config = SegmenterConfig {
            sample_rate: TARGET_SAMPLE_RATE,
            silence_ms: settings.audio.silence_ms,
            min_speech_ms: settings.audio.min_speech_ms,
            max_segment_ms: settings.audio.max_segment_ms,
            threshold: settings.audio.threshold,
        };
        let shared = Arc::new(SharedConfig {
            segmenter: RwLock::new(segmenter_config),
            asr_prompt: RwLock::new(providers::asr_glossary_prompt(&settings.translation.glossary)),
            target_lang: RwLock::new(settings.translation.target_language.clone()),
            secondary_target_lang: RwLock::new(settings.translation.secondary_target_language.clone()),
            bidirectional: AtomicBool::new(settings.translation.bidirectional),
            translator: RwLock::new(translator),
        });
        let cfg = Arc::new(WorkerConfig {
            asr,
            streaming,
            history: self.history.clone(),
            sink: self.sink.clone(),
            state: self.state.clone(),
            shared: shared.clone(),
            source_lang: settings.translation.source_language.clone(),
            persist,
            session_id,
            audio_writer,
            diarization: settings.asr.diarization.clone(),
        });
        let pipeline = Arc::new(Pipeline::new(cfg.clone(), shared, self.runtime_stats.clone(), self.providers.translate.clone(), self.translation_cache.clone()));
        let source_factory: SourceProvider = {
            let sources = self.sources.clone();
            let audio = settings.audio.clone();
            let runtime = self.runtime_stats.clone();
            Arc::new(move || (sources)(&audio, &runtime))
        };
        if let Err(err) = pipeline.start(source, source_factory, settings.audio.auto_reconnect, settings.audio.queue_capacity as usize) {
            if persist {
                let _ = self.history.end_session(session_id);
            }
            if let Some(writer) = &cfg.audio_writer {
                writer.finalize();
            }
            return Err(err);
        }
        *self.pipeline.lock().unwrap() = Some(pipeline.clone());
        Ok(pipeline.state())
    }
    pub async fn pause(&self) -> AppResult<PipelineState> {
        let pipeline = self.pipeline.lock().unwrap().clone();
        if let Some(pipeline) = pipeline {
            pipeline.pause().await?;
        }
        Ok(self.state())
    }
    pub async fn resume(&self) -> AppResult<PipelineState> {
        let pipeline = self.pipeline.lock().unwrap().clone();
        if let Some(pipeline) = pipeline {
            pipeline.resume().await?;
        }
        Ok(self.state())
    }
    pub async fn stop(&self) -> AppResult<PipelineState> {
        let pipeline = self.pipeline.lock().unwrap().take();
        if let Some(pipeline) = pipeline {
            pipeline.stop().await?;
        }
        Ok(self.state())
    }
    pub fn apply_settings(&self, settings: &Settings) -> AppResult<()> {
        let pipeline = self.pipeline.lock().unwrap().clone();
        let Some(pipeline) = pipeline else {
            return Ok(());
        };
        pipeline.apply_settings(settings)
    }
    pub async fn retranslate_segment(&self, segment_id: i64, settings: &Settings) -> AppResult<SubtitleSegment> {
        let mut segment = self.history.segment(segment_id)?;
        let prior = self.history.previous_segments(segment.session_id, segment_id, 2)?;
        let context: Vec<String> = prior.iter().filter_map(|item| item.translated.as_deref().map(|translated| context_line(&item.original, translated))).collect();
        let translator = (self.providers.translate)(&settings.translation, &settings.proxy, &self.translation_cache, &self.runtime_stats)?;
        let secondary_target = settings.translation.bidirectional.then_some(settings.translation.secondary_target_language.as_str());
        let (primary, secondary_result) = worker::translate_targets(&translator, &segment.original, &settings.translation.source_language, segment.detected_lang.as_deref(), &settings.translation.target_language, secondary_target, &context).await;
        let primary = primary?;
        let secondary = match secondary_result {
            Some(result) => Some(result?),
            None => segment.translated_secondary.clone(),
        };
        self.history.update_segment_translation(segment_id, Some(&primary), secondary.as_deref())?;
        segment.translated = Some(primary);
        segment.translated_secondary = secondary;
        Ok(segment)
    }
    pub async fn retranslate_session(&self, session_id: i64, only_failed: bool, settings: &Settings) -> AppResult<u32> {
        let segments = if only_failed { self.history.failed_segments(session_id)? } else { self.history.session_segments(session_id)? };
        let total = segments.len() as u32;
        let translator = (self.providers.translate)(&settings.translation, &settings.proxy, &self.translation_cache, &self.runtime_stats)?;
        let secondary_target = settings.translation.bidirectional.then_some(settings.translation.secondary_target_language.as_str());
        (self.sink)(PipelineEvent::RetranslateProgress { session_id, done: 0, total });
        let mut updated = 0u32;
        for (done, segment) in segments.iter().enumerate() {
            let done = done as u32 + 1;
            if !segment.original.trim().is_empty() {
                let prior = self.history.previous_segments(session_id, segment.id, 2)?;
                let context: Vec<String> = prior.iter().filter_map(|item| item.translated.as_deref().map(|translated| context_line(&item.original, translated))).collect();
                let (primary, secondary_result) = worker::translate_targets(&translator, &segment.original, &settings.translation.source_language, segment.detected_lang.as_deref(), &settings.translation.target_language, secondary_target, &context).await;
                let outcome = match primary {
                    Ok(primary) => {
                        let secondary = match secondary_result {
                            Some(Ok(text)) => Some(text),
                            Some(Err(err)) => {
                                log::warn!("重译第 {} 段次要目标失败：{err}", segment.id);
                                segment.translated_secondary.clone()
                            }
                            None => segment.translated_secondary.clone(),
                        };
                        self.history.update_segment_translation(segment.id, Some(&primary), secondary.as_deref()).map(|_| ())
                    }
                    Err(err) => Err(err),
                };
                match outcome {
                    Ok(()) => updated += 1,
                    Err(err) => log::warn!("重译第 {} 段失败：{err}", segment.id),
                }
            }
            (self.sink)(PipelineEvent::RetranslateProgress { session_id, done, total });
        }
        Ok(updated)
    }
    pub async fn test_asr(&self, settings: &Settings) -> AppResult<AsrOutput> {
        let asr = (self.providers.asr)(&settings.asr, &settings.proxy)?;
        let (samples, rate) = decode_wav_mono(providers::TEST_SPEECH_WAV)?;
        let samples = if rate == TARGET_SAMPLE_RATE { samples } else { resample(&samples, rate, TARGET_SAMPLE_RATE) };
        let wav = encode_wav_16k_mono(&samples);
        let base_prompt = providers::asr_glossary_prompt(&settings.translation.glossary);
        let simplified = matches!(settings.translation.source_language.as_str(), "zh-CN" | "auto");
        let prompt = worker::compose_asr_prompt(base_prompt.as_deref(), simplified, None);
        asr.transcribe(AsrInput { wav, language: asr_language(&settings.translation.source_language), prompt }).await
    }
    async fn translate_text(&self, settings: &Settings, text: String, context: Vec<String>) -> AppResult<TranslateOutput> {
        let translation = &settings.translation;
        let request = crate::providers::TranslateRequest {
            text,
            source: translation.source_language.clone(),
            target: translation.target_language.clone(),
            context,
        };
        (self.providers.translate)(translation, &settings.proxy, &self.translation_cache, &self.runtime_stats)?.translate(request).await
    }
    pub async fn test_translation(&self, settings: &Settings, text: &str) -> AppResult<TranslateOutput> {
        self.translate_text(settings, text.to_string(), Vec::new()).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;
    use crate::domain::subtitle::{NewSegment, PipelinePhase};
    use crate::providers::cache::TranslationCache;
    use crate::providers::TranslateRequest;
    use crate::storage::history_store::SqliteHistoryStore;
    use async_trait::async_trait;

    fn tone(ms: u32) -> Vec<f32> {
        (0..(16 * ms)).map(|i| ((i as f32) * 0.17).sin() * 0.3).collect()
    }

    fn silence(ms: u32) -> Vec<f32> {
        vec![0.0; (16 * ms) as usize]
    }

    fn speech_chunks() -> Vec<Vec<f32>> {
        vec![silence(100), tone(300), silence(400)]
    }

    fn test_settings() -> Settings {
        let mut settings = Settings::default();
        settings.audio.auto_reconnect = false;
        settings.audio.silence_ms = 150;
        settings.audio.min_speech_ms = 100;
        settings.audio.max_segment_ms = 6000;
        settings.history.enabled = true;
        settings.history.keep_audio = false;
        settings
    }

    struct FakeSource {
        chunks: VecDeque<Vec<f32>>,
        stopped: Arc<AtomicBool>,
    }

    impl AudioSource for FakeSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
            if self.stopped.load(Ordering::SeqCst) {
                return Ok(None);
            }
            Ok(self.chunks.pop_front())
        }
        fn stop(&mut self) {
            self.stopped.store(true, Ordering::SeqCst);
        }
    }

    struct FakeAsr {
        text: String,
        detected: Option<String>,
        inputs: Mutex<Vec<AsrInput>>,
    }

    impl FakeAsr {
        fn new(text: &str, detected: Option<&str>) -> Arc<Self> {
            Arc::new(Self { text: text.into(), detected: detected.map(str::to_string), inputs: Mutex::new(Vec::new()) })
        }
    }

    #[async_trait]
    impl AsrProvider for FakeAsr {
        fn name(&self) -> &'static str {
            "fake_asr"
        }
        async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
            self.inputs.lock().unwrap().push(input);
            Ok(AsrOutput { text: self.text.clone(), detected_language: self.detected.clone() })
        }
    }

    #[derive(Default)]
    struct FakeTranslator {
        calls: Mutex<Vec<TranslateRequest>>,
        fail: bool,
    }

    impl FakeTranslator {
        fn failing() -> Arc<Self> {
            Arc::new(Self { calls: Mutex::new(Vec::new()), fail: true })
        }
        fn targets(&self) -> Vec<String> {
            self.calls.lock().unwrap().iter().map(|req| req.target.clone()).collect()
        }
    }

    #[async_trait]
    impl TranslateProvider for FakeTranslator {
        fn name(&self) -> &'static str {
            "fake_translate"
        }
        async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
            self.calls.lock().unwrap().push(req.clone());
            if self.fail {
                return Err(AppError::Provider { provider: "fake_translate".into(), message: "translate failed".into(), retryable: false });
            }
            Ok(TranslateOutput { text: format!("{}:{}", req.target, req.text), detected_source: Some("en".into()) })
        }
    }

    struct Harness {
        _dir: tempfile::TempDir,
        history: Arc<SqliteHistoryStore>,
        service: PipelineService,
        runtime: Arc<RuntimeStats>,
        events: Arc<Mutex<Vec<PipelineEvent>>>,
    }

    fn harness(asr: Arc<FakeAsr>, translator: Arc<FakeTranslator>, chunks: Vec<Vec<f32>>) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        let history = Arc::new(SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap());
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink: EventSink = {
            let events = events.clone();
            Arc::new(move |event| events.lock().unwrap().push(event))
        };
        let asr_factory = asr.clone();
        let translate_factory = translator.clone();
        let providers = ProviderFactory {
            asr: Arc::new(move |_, _| Ok(asr_factory.clone() as Arc<dyn AsrProvider>)),
            translate: Arc::new(move |_, _, _, _| Ok(translate_factory.clone() as Arc<dyn TranslateProvider>)),
        };
        let sources: SourceFactory = Arc::new(move |_, _| Ok(Box::new(FakeSource { chunks: chunks.clone().into(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>));
        let cache = Arc::new(TranslationCache::new(16));
        let runtime = Arc::new(RuntimeStats::default());
        let service = PipelineService::new(history.clone(), sink, providers, sources, cache, runtime.clone());
        Harness { _dir: dir, history, service, runtime, events }
    }

    async fn wait_idle(service: &PipelineService) -> PipelineState {
        for _ in 0..400 {
            let state = service.state();
            if !state.running {
                return state;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("管线未在超时内回到空闲状态：{:?}", service.state());
    }

    #[test]
    fn segment_queue_drops_oldest_when_full() {
        let queue = SegmentQueue::new(2);
        assert_eq!(queue.push(vec![1.0]), 0);
        assert_eq!(queue.push(vec![2.0]), 0);
        assert_eq!(queue.push(vec![3.0]), 1);
        assert_eq!(queue.pop(), Some(vec![2.0]));
        assert_eq!(queue.pop(), Some(vec![3.0]));
        assert_eq!(queue.pop(), None);
        queue.push(vec![4.0]);
        queue.clear();
        assert_eq!(queue.pop(), None);
        let single = SegmentQueue::new(0);
        assert_eq!(single.push(vec![1.0]), 0);
        assert_eq!(single.push(vec![2.0]), 1);
        assert_eq!(single.pop(), Some(vec![2.0]));
    }

    #[test]
    fn helper_functions_match_contract() {
        assert_eq!(context_line("hello", "你好"), "hello => 你好");
        assert_eq!(asr_language("auto"), None);
        assert_eq!(asr_language("en"), Some("en".into()));
        assert_eq!(asr_language("zh-CN"), Some("zh".into()));
        assert_eq!(asr_language("unknown"), None);
        assert_eq!(reconnect_backoff(1), Duration::from_millis(500));
        assert_eq!(reconnect_backoff(2), Duration::from_millis(1000));
        assert_eq!(reconnect_backoff(3), Duration::from_millis(2000));
        assert_eq!(reconnect_backoff(4), Duration::from_millis(3000));
        assert_eq!(reconnect_backoff(10), Duration::from_millis(3000));
        assert_eq!(session_state(5, PipelinePhase::Listening), PipelineState { running: true, session_id: Some(5), phase: PipelinePhase::Listening, error: None });
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn pipeline_persists_translated_segment_and_emits_events() {
        let asr = FakeAsr::new(" hello world ", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr.clone(), translator.clone(), speech_chunks());
        let settings = test_settings();

        let started = h.service.start(&settings, false).await.unwrap();
        assert!(started.running);
        assert_eq!(started.session_id, Some(1));
        let idle = wait_idle(&h.service).await;
        assert!(!idle.running);
        assert_eq!(idle.phase, PipelinePhase::Idle);
        h.service.stop().await.unwrap();

        let sessions = h.history.list_sessions().unwrap();
        assert_eq!(sessions.len(), 1);
        assert!(sessions[0].ended_at.is_some(), "会话结束时应写入 ended_at");
        let segments = h.history.session_segments(sessions[0].id).unwrap();
        assert_eq!(segments.len(), 1);
        let segment = &segments[0];
        assert_eq!(segment.original, "hello world");
        assert_eq!(segment.translated.as_deref(), Some("zh-CN:hello world"));
        assert_eq!(segment.translated_secondary, None);
        assert_eq!(segment.target_lang.as_deref(), Some("zh-CN"));
        assert_eq!(segment.detected_lang.as_deref(), Some("en"));
        assert!(segment.duration_ms > 0);

        let events = h.events.lock().unwrap();
        assert!(events.iter().any(|event| matches!(event, PipelineEvent::Subtitle(seg) if seg.original == "hello world" && seg.translated.as_deref() == Some("zh-CN:hello world"))));
        assert!(events.iter().any(|event| matches!(event, PipelineEvent::State(state) if state.running && state.phase == PipelinePhase::Listening)));
        assert!(events.iter().any(|event| matches!(event, PipelineEvent::State(state) if !state.running)));
        assert!(events.iter().any(|event| matches!(event, PipelineEvent::Interim(interim) if interim.original == "hello world")));

        assert_eq!(translator.targets(), vec!["zh-CN".to_string()]);
        let inputs = asr.inputs.lock().unwrap();
        assert_eq!(inputs.len(), 1);
        assert_eq!(inputs[0].language, None);
        assert!(!inputs[0].wav.is_empty());
        assert_eq!(h.runtime.snapshot(0, 0, 0).dropped_segments, 0);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn pipeline_privacy_mode_writes_nothing_to_history() {
        let asr = FakeAsr::new("hello world", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr, translator.clone(), speech_chunks());
        let mut settings = test_settings();
        settings.history.enabled = false;

        let started = h.service.start(&settings, false).await.unwrap();
        assert_eq!(started.session_id, Some(-1));
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();

        assert!(h.history.list_sessions().unwrap().is_empty(), "隐私模式不得创建会话");
        let events = h.events.lock().unwrap();
        let subtitle = events.iter().find_map(|event| match event {
            PipelineEvent::Subtitle(seg) => Some(seg),
            _ => None,
        }).expect("隐私模式仍应发送字幕事件");
        assert_eq!(subtitle.session_id, -1);
        assert!(subtitle.id < 0);
        assert_eq!(subtitle.translated.as_deref(), Some("zh-CN:hello world"));
        assert_eq!(translator.targets().len(), 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn pipeline_bidirectional_stores_secondary_translation() {
        let asr = FakeAsr::new("hello world", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr, translator.clone(), speech_chunks());
        let mut settings = test_settings();
        settings.translation.bidirectional = true;
        settings.translation.secondary_target_language = "ja".into();

        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();

        let sessions = h.history.list_sessions().unwrap();
        let segments = h.history.session_segments(sessions[0].id).unwrap();
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].translated.as_deref(), Some("zh-CN:hello world"));
        assert_eq!(segments[0].translated_secondary.as_deref(), Some("ja:hello world"));
        assert_eq!(segments[0].target_lang.as_deref(), Some("zh-CN"));
        let mut targets = translator.targets();
        targets.sort();
        assert_eq!(targets, vec!["ja".to_string(), "zh-CN".to_string()]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn pipeline_reuses_original_when_source_matches_a_target_language() {
        let asr = FakeAsr::new("hello world", Some("ja"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr, translator.clone(), speech_chunks());
        let mut settings = test_settings();
        settings.translation.bidirectional = true;
        settings.translation.secondary_target_language = "ja".into();

        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();

        let sessions = h.history.list_sessions().unwrap();
        let segments = h.history.session_segments(sessions[0].id).unwrap();
        assert_eq!(segments[0].translated.as_deref(), Some("zh-CN:hello world"));
        assert_eq!(segments[0].translated_secondary.as_deref(), Some("hello world"), "与源语言一致的一侧直接使用原文");
        assert_eq!(translator.targets(), vec!["zh-CN".to_string()], "不应为同语言一侧调用翻译服务");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn pipeline_stores_failed_translation_as_null_and_emits_error() {
        let asr = FakeAsr::new("hello world", Some("en"));
        let translator = FakeTranslator::failing();
        let h = harness(asr, translator, speech_chunks());

        h.service.start(&test_settings(), false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();

        let sessions = h.history.list_sessions().unwrap();
        let segments = h.history.session_segments(sessions[0].id).unwrap();
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].translated, None);
        assert_eq!(h.history.failed_segments(sessions[0].id).unwrap().len(), 1);
        let events = h.events.lock().unwrap();
        assert!(events.iter().any(|event| matches!(event, PipelineEvent::Error { phase, message } if phase == "翻译" && message.contains("translate failed"))));
        assert!(events.iter().any(|event| matches!(event, PipelineEvent::Subtitle(seg) if seg.translated.is_none())));
    }

    #[tokio::test]
    async fn retranslate_session_updates_failed_segments_and_reports_progress() {
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(FakeAsr::new("unused", None), translator.clone(), Vec::new());
        let session = h.history.create_session("en", "zh-CN").unwrap();
        let failed = h.history.add_segment(session, NewSegment { ts_ms: 1_000, original: "hello", translated: None, translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10 }).unwrap();
        let done = h.history.add_segment(session, NewSegment { ts_ms: 2_000, original: "world", translated: Some("世界"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10 }).unwrap();

        let updated = h.service.retranslate_session(session, true, &test_settings()).await.unwrap();
        assert_eq!(updated, 1);
        assert_eq!(h.history.segment(failed).unwrap().translated.as_deref(), Some("zh-CN:hello"));
        assert_eq!(h.history.segment(done).unwrap().translated.as_deref(), Some("世界"), "only_failed 不应重译已成功的段");
        {
            let events = h.events.lock().unwrap();
            assert!(events.iter().any(|event| matches!(event, PipelineEvent::RetranslateProgress { session_id, done: 0, total: 1 } if *session_id == session)));
            assert!(events.iter().any(|event| matches!(event, PipelineEvent::RetranslateProgress { session_id, done: 1, total: 1 } if *session_id == session)));
        }

        let updated_all = h.service.retranslate_session(session, false, &test_settings()).await.unwrap();
        assert_eq!(updated_all, 2);
        assert_eq!(h.history.segment(done).unwrap().translated.as_deref(), Some("zh-CN:world"));
        // 上下文包含上一段译文。
        let requests = translator.calls.lock().unwrap();
        let last = requests.last().unwrap();
        assert_eq!(last.text, "world");
        assert_eq!(last.context, vec!["hello => zh-CN:hello".to_string()]);
    }

    #[tokio::test]
    async fn test_translation_and_test_asr_use_injected_providers() {
        let asr = FakeAsr::new("test speech", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr.clone(), translator.clone(), Vec::new());
        let settings = test_settings();
        let out = h.service.test_translation(&settings, "hi").await.unwrap();
        assert_eq!(out.text, "zh-CN:hi");
        let asr_out = h.service.test_asr(&settings).await.unwrap();
        assert_eq!(asr_out.text, "test speech");
        assert_eq!(asr_out.detected_language.as_deref(), Some("en"));
        assert_eq!(asr.inputs.lock().unwrap().len(), 1);
        // 空闲时 apply_settings 为无操作。
        h.service.apply_settings(&settings).unwrap();
        assert!(!h.service.state().running);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn start_rejects_concurrent_sessions_and_stop_is_idempotent() {
        let h = harness(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), vec![silence(100), tone(2000), silence(500)]);
        let settings = test_settings();
        h.service.start(&settings, false).await.unwrap();
        let err = h.service.start(&settings, false).await.unwrap_err();
        assert!(matches!(err, AppError::Validation(message) if message.contains("已有翻译会话")));
        let state = h.service.stop().await.unwrap();
        assert!(!state.running);
        let again = h.service.stop().await.unwrap();
        assert!(!again.running);
        assert!(h.history.list_sessions().unwrap().len() == 1);
    }
}
