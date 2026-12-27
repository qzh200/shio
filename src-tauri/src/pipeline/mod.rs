//! 采集 → 分段/流式识别 → 翻译 → 落库/发事件的管线与门面服务。
pub mod filter;
pub mod worker;
use std::collections::{HashMap, VecDeque};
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
use crate::domain::settings::{AsrProviderKind, AsrSettings, AudioSettings, ProxySettings, Settings, TranslationSettings};
use crate::domain::stats::AudioCaptureTestResult;
use crate::domain::subtitle::{InterimSubtitle, PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::cache::TranslationCache;
use crate::providers::speaker::SpeakerTracker;
use crate::providers::{self, AsrInput, AsrOutput, AsrProvider, StreamingRecognizer, TranslateOutput, TranslateProvider, TranslateRequest};
use crate::runtime_stats::RuntimeStats;
use crate::storage::history_store::HistoryStore;
use self::worker::{
    AsrSessionState, PhaseKind, RecognizedSegment, SessionAudioWriter, SharedConfig, TranslateSessionState,
    UsageSink, WorkerConfig, WorkerContext,
};
const RECONNECT_MAX_ATTEMPTS: u32 = 10;
const RECONNECT_BASE_MS: u64 = 500;
const RECONNECT_MAX_MS: u64 = 3000;
const STREAM_FEED_SAMPLES: usize = TARGET_SAMPLE_RATE as usize / 10;
/// 音频采集测试的最长采样数（16k 下 3 秒）。
const CAPTURE_TEST_SAMPLES: usize = TARGET_SAMPLE_RATE as usize * 3;
const PARTIAL_THROTTLE: Duration = Duration::from_millis(150);
/// 流式 partial 推测翻译的防抖时长。
const SPECULATIVE_DEBOUNCE_MS: u64 = 350;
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
/// 由完整设置构建（或复用缓存）翻译器：供运行中热更新使用。
pub type SettingsTranslateFactory = Arc<dyn Fn(&Settings) -> AppResult<Arc<dyn TranslateProvider>> + Send + Sync>;
pub struct Pipeline {
    cfg: Arc<WorkerConfig>,
    shared: Arc<SharedConfig>,
    runtime: Arc<RuntimeStats>,
    translate_factory: SettingsTranslateFactory,
    running: Mutex<Option<RunningHandle>>,
}
impl Pipeline {
    fn new(
        cfg: Arc<WorkerConfig>,
        shared: Arc<SharedConfig>,
        runtime: Arc<RuntimeStats>,
        translate_factory: SettingsTranslateFactory,
    ) -> Self {
        Self { cfg, shared, runtime, translate_factory, running: Mutex::new(None) }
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
    /// 运行中热更新：按需重建翻译器（设置未变时复用缓存）并一次性替换翻译器、分段阈值、提示词与翻译开关；空闲时不做任何事。
    pub fn apply_settings(&self, settings: &Settings) -> AppResult<()> {
        if !self.cfg.state.lock().unwrap().running {
            return Ok(());
        }
        let translator = (self.translate_factory)(settings)?;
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
        self.shared.translation_enabled.store(settings.translation.enabled, Ordering::SeqCst);
        self.shared.memory_enabled.store(settings.translation.memory_enabled, Ordering::SeqCst);
        self.shared.speculative.store(settings.translation.speculative_translation, Ordering::SeqCst);
        *self.shared.extra_target_langs.write().unwrap() = settings.translation.extra_target_languages.clone();
        *self.shared.speaker_languages.write().unwrap() = settings.translation.speaker_languages.clone();
        *self.shared.translator.write().unwrap() = translator;
        Ok(())
    }
}
fn session_state(session_id: i64, phase: PipelinePhase) -> PipelineState {
    PipelineState { running: true, session_id: Some(session_id), phase, error: None }
}
pub(crate) fn asr_language(source_lang: &str) -> Option<String> {
    match source_lang {
        "auto" => None,
        other => iso639_1(other).map(str::to_string),
    }
}
/// 重连得到的新采集源需要重新挂上原始采样录音器（原始质量录音）。
fn attach_raw_recorder(cfg: &WorkerConfig, source: &mut Box<dyn AudioSource + Send>) {
    if cfg.raw_recording {
        if let Some(writer) = &cfg.audio_writer {
            source.set_raw_recorder(writer.clone());
        }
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
                Ok(mut next) => {
                    attach_raw_recorder(&cfg, &mut next);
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
/// 流式 partial 的推测翻译：防抖 ~350ms 后异步翻译，不阻塞识别循环；`generation` 变化（新 partial / 端点 / 取消）
/// 时丢弃过期结果，失败静默忽略，且不记录用量（最终字幕段走正式翻译与用量记录）。
#[allow(clippy::too_many_arguments)]
fn spawn_speculative_translation(
    ctx: &WorkerContext,
    generation: Arc<AtomicU64>,
    token: u64,
    text: String,
    interim_id: u64,
    ts_ms: i64,
    detected_lang: Option<String>,
    duration_ms: u32,
) {
    let translator = ctx.cfg.shared.translator.read().unwrap().clone();
    let target_lang = ctx.cfg.shared.target_lang.read().unwrap().clone();
    let ctx = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(SPECULATIVE_DEBOUNCE_MS)).await;
        if ctx.is_cancelled() || generation.load(Ordering::SeqCst) != token {
            return;
        }
        let request = TranslateRequest { text: text.clone(), source: ctx.cfg.source_lang.clone(), target: target_lang.clone(), context: Vec::new() };
        let Ok(output) = translator.translate(request).await else {
            return;
        };
        if ctx.is_cancelled() || generation.load(Ordering::SeqCst) != token {
            return;
        }
        (ctx.cfg.sink)(PipelineEvent::Interim(InterimSubtitle {
            session_id: ctx.session_id,
            interim_id,
            ts_ms,
            original: text,
            detected_lang,
            duration_ms,
            translated: Some(output.text),
            target_lang: Some(target_lang),
        }));
    });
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
    let mut last_spec_text = String::new();
    let mut last_partial_at = throttle_ready_at();
    let spec_generation = Arc::new(AtomicU64::new(0));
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
                    last_spec_text.clear();
                    spec_generation.fetch_add(1, Ordering::SeqCst);
                    last_partial_at = throttle_ready_at();
                    segment_active = false;
                    break;
                }
                match stream.partial() {
                    Ok(text) => {
                        if !text.is_empty() && text != last_spec_text {
                            last_spec_text = text.clone();
                            let token = spec_generation.fetch_add(1, Ordering::SeqCst) + 1;
                            let speculative_enabled = ctx.cfg.shared.speculative.load(Ordering::SeqCst) && ctx.cfg.shared.translation_enabled.load(Ordering::SeqCst);
                            if speculative_enabled {
                                let duration_ms = (segment_samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
                                spawn_speculative_translation(&ctx, spec_generation.clone(), token, text.clone(), interim_id + 1, segment_ts_ms, streaming_detected_language(&ctx), duration_ms);
                            }
                            if last_partial_at.elapsed() >= PARTIAL_THROTTLE {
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
                                    translated: None,
                                    target_lang: None,
                                }));
                            }
                        }
                    }
                    Err(err) => ctx.emit_error("识别", err.to_string()),
                }
                if stream.is_endpoint() {
                    let started = Instant::now();
                    // 端点到达：作废所有在途推测翻译，避免过期 partial 译文在最终段之后出现。
                    spec_generation.fetch_add(1, Ordering::SeqCst);
                    last_spec_text.clear();
                    let raw_text = match stream.finish_segment() {
                        Ok(text) => text,
                        Err(err) => {
                            ctx.emit_error("识别", err.to_string());
                            String::new()
                        }
                    };
                    let finish_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
                    let duration_ms = (segment_samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
                    // 流式识别的识别耗时 = 该段音频的增量解码时长 + 端点收尾解码耗时。
                    let asr_ms = duration_ms.saturating_add(finish_ms).max(1);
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
                            translated: None,
                            target_lang: None,
                        }));
                    }
                    if ctx.is_cancelled() {
                        break 'outer;
                    }
                    let segment = RecognizedSegment { interim_id, ts_ms, text, detected_lang, duration_ms, samples, started, asr_ms };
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

fn hash_text(text: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// ASR 构建指纹：提供商类型、模型路径 + 文件大小/修改时间、Sherpa 目录/线程数、OpenAI 地址/模型/Key 哈希、GPU 开关与代理。
fn asr_fingerprint(settings: &Settings) -> String {
    let proxy = format!("{:?}|{}", settings.proxy.mode, settings.proxy.url);
    match settings.asr.provider {
        AsrProviderKind::WhisperLocal => {
            let path = providers::expand_tilde(&settings.asr.local.model_path);
            let (size, mtime) = std::fs::metadata(&path)
                .ok()
                .map(|meta| {
                    let mtime = meta.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map(|duration| duration.as_nanos()).unwrap_or(0);
                    (meta.len(), mtime)
                })
                .unwrap_or((0, 0));
            format!("whisper_local|{}|{size}|{mtime}|{}|{proxy}", settings.asr.local.model_path, settings.asr.local.use_gpu)
        }
        AsrProviderKind::OpenAi => format!(
            "openai|{}|{}|{}|{proxy}",
            settings.asr.openai.base_url,
            settings.asr.openai.model,
            hash_text(&settings.asr.openai.api_key)
        ),
        AsrProviderKind::Sherpa => format!("sherpa|{}|{}|{proxy}", settings.asr.sherpa.model_dir, settings.asr.sherpa.num_threads),
    }
}

/// 翻译器构建指纹：翻译设置与代理的 JSON 哈希（包含服务商/凭据/目标语言变化）。
fn translator_fingerprint(settings: &Settings) -> String {
    let payload = serde_json::to_string(&(&settings.translation, &settings.proxy)).unwrap_or_default();
    hash_text(&payload)
}

#[allow(type_alias_bounds)]
type ProviderCache<T: ?Sized> = Arc<Mutex<Option<(String, Arc<T>)>>>;

fn cached_translator_from(
    slot: &ProviderCache<dyn TranslateProvider>,
    factory: &TranslateFactory,
    cache: &Arc<TranslationCache>,
    runtime: &Arc<RuntimeStats>,
    settings: &Settings,
) -> AppResult<Arc<dyn TranslateProvider>> {
    let key = translator_fingerprint(settings);
    let mut guard = slot.lock().unwrap();
    if let Some((cached_key, provider)) = guard.as_ref() {
        if *cached_key == key {
            return Ok(provider.clone());
        }
    }
    let provider = (factory)(&settings.translation, &settings.proxy, cache, runtime)?;
    *guard = Some((key, provider.clone()));
    Ok(provider)
}

fn cached_asr_from(slot: &ProviderCache<dyn AsrProvider>, factory: &AsrFactory, settings: &Settings) -> AppResult<Arc<dyn AsrProvider>> {
    let key = asr_fingerprint(settings);
    let mut guard = slot.lock().unwrap();
    if let Some((cached_key, provider)) = guard.as_ref() {
        if *cached_key == key {
            return Ok(provider.clone());
        }
    }
    let provider = (factory)(&settings.asr, &settings.proxy)?;
    *guard = Some((key, provider.clone()));
    Ok(provider)
}

pub struct PipelineService {
    history: Arc<dyn HistoryStore>,
    sink: EventSink,
    providers: ProviderFactory,
    sources: SourceFactory,
    state: Arc<Mutex<PipelineState>>,
    pipeline: Mutex<Option<Arc<Pipeline>>>,
    translation_cache: Arc<TranslationCache>,
    runtime_stats: Arc<RuntimeStats>,
    asr_cache: ProviderCache<dyn AsrProvider>,
    translator_cache: ProviderCache<dyn TranslateProvider>,
    retranslate_cancel: Mutex<HashMap<i64, Arc<AtomicBool>>>,
    /// 会话音频目录；`None` 时使用 `paths::audio_dir()`（测试可注入临时目录）。
    audio_dir: Option<std::path::PathBuf>,
}

struct RetranslateGuard<'a> {
    slot: &'a Mutex<HashMap<i64, Arc<AtomicBool>>>,
    session_id: i64,
}
impl Drop for RetranslateGuard<'_> {
    fn drop(&mut self) {
        self.slot.lock().unwrap().remove(&self.session_id);
    }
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
        Self {
            history,
            sink,
            providers,
            sources,
            state,
            pipeline: Mutex::new(None),
            translation_cache,
            runtime_stats,
            asr_cache: Arc::new(Mutex::new(None)),
            translator_cache: Arc::new(Mutex::new(None)),
            retranslate_cancel: Mutex::new(HashMap::new()),
            audio_dir: None,
        }
    }
    /// 指定会话音频目录（默认 `paths::audio_dir()`）。
    pub fn with_audio_dir(mut self, dir: std::path::PathBuf) -> Self {
        self.audio_dir = Some(dir);
        self
    }
    pub fn state(&self) -> PipelineState {
        self.state.lock().unwrap().clone()
    }
    fn cached_asr(&self, settings: &Settings) -> AppResult<Arc<dyn AsrProvider>> {
        cached_asr_from(&self.asr_cache, &self.providers.asr, settings)
    }
    fn cached_translator(&self, settings: &Settings) -> AppResult<Arc<dyn TranslateProvider>> {
        cached_translator_from(&self.translator_cache, &self.providers.translate, &self.translation_cache, &self.runtime_stats, settings)
    }
    fn settings_translate_factory(&self) -> SettingsTranslateFactory {
        let factory = self.providers.translate.clone();
        let cache = self.translation_cache.clone();
        let runtime = self.runtime_stats.clone();
        let slot = self.translator_cache.clone();
        Arc::new(move |settings: &Settings| cached_translator_from(&slot, &factory, &cache, &runtime, settings))
    }
    pub async fn start(&self, settings: &Settings, resume: bool) -> AppResult<PipelineState> {
        if self.state.lock().unwrap().running {
            return Err(AppError::Validation("已有翻译会话正在运行".into()));
        }
        let asr = self.cached_asr(settings)?;
        let streaming = asr.streaming();
        let translator = self.cached_translator(settings)?;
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
        let mut raw_recording = false;
        let audio_writer = if persist && settings.history.keep_audio {
            let original_quality = settings.audio.record_original_quality && source.supports_raw_recording();
            let sample_rate = if original_quality { source.native_sample_rate().max(1) } else { TARGET_SAMPLE_RATE };
            let audio_dir = self.audio_dir.clone().unwrap_or_else(crate::paths::audio_dir);
            match SessionAudioWriter::create_in(&audio_dir, session_id, sample_rate) {
                Ok(writer) => {
                    let writer = Arc::new(writer);
                    if original_quality {
                        // 原始质量录音：采集源在重采样到 16k 之前把原始采样直接写入 WAV。
                        source.set_raw_recorder(writer.clone());
                        raw_recording = true;
                    }
                    Some(writer)
                }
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
            translation_enabled: AtomicBool::new(settings.translation.enabled),
            memory_enabled: AtomicBool::new(settings.translation.memory_enabled),
            extra_target_langs: RwLock::new(settings.translation.extra_target_languages.clone()),
            speculative: AtomicBool::new(settings.translation.speculative_translation),
            speaker_languages: RwLock::new(settings.translation.speaker_languages.clone()),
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
            raw_recording,
            diarization: settings.asr.diarization.clone(),
        });
        let pipeline = Arc::new(Pipeline::new(cfg.clone(), shared, self.runtime_stats.clone(), self.settings_translate_factory()));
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
    /// 按当前设置重译单段：说话人语言映射、次目标、额外目标与用量记录与实时管线一致。
    pub async fn retranslate_segment(&self, segment_id: i64, settings: &Settings) -> AppResult<SubtitleSegment> {
        if !settings.translation.enabled {
            return Err(AppError::Validation("翻译功能已关闭，无法重译".into()));
        }
        let mut segment = self.history.segment(segment_id)?;
        let prior = self.history.previous_segments(segment.session_id, segment_id, 2)?;
        let context: Vec<String> = prior.iter().filter_map(|item| item.translated.as_deref().map(|translated| context_line(&item.original, translated))).collect();
        let translator = self.cached_translator(settings)?;
        let speaker_lang = segment.speaker.as_ref().and_then(|speaker| settings.translation.speaker_languages.get(speaker).cloned());
        let plan = worker::plan_translation(
            &settings.translation.target_language,
            settings.translation.bidirectional.then_some(settings.translation.secondary_target_language.as_str()),
            &settings.translation.extra_target_languages,
            speaker_lang.as_deref(),
        );
        let usage = UsageSink {
            history: self.history.as_ref(),
            persist: settings.history.enabled,
            memory_enabled: settings.translation.memory_enabled,
        };
        let outcome = worker::execute_translation(&translator, usage, &segment.original, &settings.translation.source_language, segment.detected_lang.as_deref(), &plan, &context).await;
        let primary = outcome.primary?;
        let secondary = match outcome.secondary {
            Some(Ok(text)) => Some(text),
            Some(Err(err)) => {
                log::warn!("重译第 {} 段次要目标失败：{err}", segment.id);
                segment.translated_secondary.clone()
            }
            None if settings.translation.bidirectional => None,
            None => segment.translated_secondary.clone(),
        };
        let extras: Vec<String> = outcome
            .extras
            .into_iter()
            .map(|result| match result {
                Ok(text) => text,
                Err(err) => {
                    log::warn!("重译第 {} 段额外目标失败：{err}", segment.id);
                    String::new()
                }
            })
            .collect();
        self.history.update_segment_translation_full(segment_id, Some(&primary), secondary.as_deref(), &extras)?;
        segment.translated = Some(primary);
        segment.translated_secondary = secondary;
        segment.translated_extra = extras;
        segment.translation_skipped = false;
        segment.target_lang = Some(plan.primary);
        Ok(segment)
    }
    /// 批量重译：跳过手工编辑段（除非 `force`），段间检查取消标记；返回成功更新的段数。
    pub async fn retranslate_segments(&self, session_id: i64, segment_ids: Option<Vec<i64>>, only_failed: bool, force: bool, settings: &Settings) -> AppResult<u32> {
        if !settings.translation.enabled {
            return Err(AppError::Validation("翻译功能已关闭，无法重译".into()));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        self.retranslate_cancel.lock().unwrap().insert(session_id, cancel.clone());
        let _guard = RetranslateGuard { slot: &self.retranslate_cancel, session_id };
        let segments: Vec<SubtitleSegment> = match segment_ids {
            Some(ids) => {
                let mut selected = Vec::new();
                for id in ids {
                    match self.history.segment(id) {
                        Ok(segment) if segment.session_id == session_id => selected.push(segment),
                        Ok(_) => log::warn!("重译跳过不属于会话 {session_id} 的字幕段 {id}"),
                        Err(err) => log::warn!("重译跳过不存在的字幕段 {id}：{err}"),
                    }
                }
                selected
            }
            None if only_failed => self.history.failed_segments(session_id)?,
            None => self.history.session_segments(session_id)?,
        };
        let candidates: Vec<SubtitleSegment> = segments
            .into_iter()
            .filter(|segment| force || !segment.edited)
            .filter(|segment| !only_failed || segment.translated.is_none() || segment.translation_skipped)
            .collect();
        let total = candidates.len() as u32;
        let translator = self.cached_translator(settings)?;
        (self.sink)(PipelineEvent::RetranslateProgress { session_id, done: 0, total });
        let usage = UsageSink {
            history: self.history.as_ref(),
            persist: settings.history.enabled,
            memory_enabled: settings.translation.memory_enabled,
        };
        let mut updated = 0u32;
        for (index, segment) in candidates.iter().enumerate() {
            let done = index as u32 + 1;
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            if segment.original.trim().is_empty() {
                (self.sink)(PipelineEvent::RetranslateProgress { session_id, done, total });
                continue;
            }
            let prior = self.history.previous_segments(session_id, segment.id, 2)?;
            let context: Vec<String> = prior.iter().filter_map(|item| item.translated.as_deref().map(|translated| context_line(&item.original, translated))).collect();
            let speaker_lang = segment.speaker.as_ref().and_then(|speaker| settings.translation.speaker_languages.get(speaker).cloned());
            let plan = worker::plan_translation(
                &settings.translation.target_language,
                settings.translation.bidirectional.then_some(settings.translation.secondary_target_language.as_str()),
                &settings.translation.extra_target_languages,
                speaker_lang.as_deref(),
            );
            let outcome = worker::execute_translation(&translator, usage, &segment.original, &settings.translation.source_language, segment.detected_lang.as_deref(), &plan, &context).await;
            match outcome.primary {
                Ok(primary) => {
                    let secondary = match outcome.secondary {
                        Some(Ok(text)) => Some(text),
                        Some(Err(err)) => {
                            log::warn!("重译第 {} 段次要目标失败：{err}", segment.id);
                            segment.translated_secondary.clone()
                        }
                        None if settings.translation.bidirectional => None,
                        None => segment.translated_secondary.clone(),
                    };
                    let extras: Vec<String> = outcome
                        .extras
                        .into_iter()
                        .map(|result| match result {
                            Ok(text) => text,
                            Err(err) => {
                                log::warn!("重译第 {} 段额外目标失败：{err}", segment.id);
                                String::new()
                            }
                        })
                        .collect();
                    match self.history.update_segment_translation_full(segment.id, Some(&primary), secondary.as_deref(), &extras) {
                        Ok(()) => updated += 1,
                        Err(err) => log::warn!("重译第 {} 段写库失败：{err}", segment.id),
                    }
                }
                Err(err) => log::warn!("重译第 {} 段失败：{err}", segment.id),
            }
            (self.sink)(PipelineEvent::RetranslateProgress { session_id, done, total });
        }
        Ok(updated)
    }
    /// 取消正在进行的批量重译；没有进行中的重译时返回 false。
    pub fn cancel_retranslate(&self, session_id: i64) -> bool {
        let guard = self.retranslate_cancel.lock().unwrap();
        match guard.get(&session_id) {
            Some(flag) => {
                flag.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        }
    }
    pub async fn retranslate_session(&self, session_id: i64, only_failed: bool, settings: &Settings) -> AppResult<u32> {
        self.retranslate_segments(session_id, None, only_failed, false, settings).await
    }
    pub async fn test_asr(&self, settings: &Settings) -> AppResult<AsrOutput> {
        let asr = self.cached_asr(settings)?;
        let (samples, rate) = decode_wav_mono(providers::TEST_SPEECH_WAV)?;
        let samples = if rate == TARGET_SAMPLE_RATE { samples } else { resample(&samples, rate, TARGET_SAMPLE_RATE) };
        let wav = encode_wav_16k_mono(&samples);
        let base_prompt = providers::asr_glossary_prompt(&settings.translation.glossary);
        let simplified = matches!(settings.translation.source_language.as_str(), "zh-CN" | "auto");
        let prompt = worker::compose_asr_prompt(base_prompt.as_deref(), simplified, None);
        asr.transcribe(AsrInput { wav, language: asr_language(&settings.translation.source_language), prompt }).await
    }
    /// 音频采集测试：采样至多约 3 秒，统计电平与人声时长；有声音时调用识别服务。
    pub async fn test_audio_capture(&self, settings: &Settings) -> AppResult<AudioCaptureTestResult> {
        let mut source = (self.sources)(&settings.audio, &self.runtime_stats)?;
        let threshold = settings.audio.threshold;
        let samples = tokio::task::spawn_blocking(move || -> AppResult<Vec<f32>> {
            let started = Instant::now();
            let mut samples: Vec<f32> = Vec::new();
            // 采集端每次回调的块大小因平台而异（约 10ms–100ms），按样本数与墙钟双上限收敛。
            for _ in 0..600 {
                if samples.len() >= CAPTURE_TEST_SAMPLES || started.elapsed() >= Duration::from_secs(5) {
                    break;
                }
                match source.next_chunk() {
                    Ok(Some(chunk)) => samples.extend_from_slice(&chunk),
                    Ok(None) => break,
                    Err(err) => {
                        source.stop();
                        return Err(err);
                    }
                }
            }
            source.stop();
            Ok(samples)
        })
        .await
        .map_err(|err| AppError::Io(format!("音频采集测试任务异常终止：{err}")))??;
        let overall_rms = rms(&samples);
        let peak = samples.iter().fold(0.0f32, |acc, &sample| acc.max(sample.abs()));
        let voiced_ms = samples
            .chunks_exact(TARGET_SAMPLE_RATE as usize / 100)
            .filter(|window| rms(window) >= threshold)
            .count() as u32
            * 10;
        let duration_ms = (samples.len() as u64 * 1000 / TARGET_SAMPLE_RATE as u64).min(u32::MAX as u64) as u32;
        if samples.is_empty() || peak < 1e-5 {
            return Ok(AudioCaptureTestResult {
                text: String::new(),
                detected_language: None,
                rms: overall_rms,
                peak,
                threshold,
                voiced_ms,
                duration_ms,
            });
        }
        let asr = self.cached_asr(settings)?;
        let wav = encode_wav_16k_mono(&samples);
        let base_prompt = providers::asr_glossary_prompt(&settings.translation.glossary);
        let simplified = matches!(settings.translation.source_language.as_str(), "zh-CN" | "auto");
        let prompt = worker::compose_asr_prompt(base_prompt.as_deref(), simplified, None);
        let output = asr.transcribe(AsrInput { wav, language: asr_language(&settings.translation.source_language), prompt }).await?;
        Ok(AudioCaptureTestResult {
            text: output.text.trim().to_string(),
            detected_language: output.detected_language,
            rms: overall_rms,
            peak,
            threshold,
            voiced_ms,
            duration_ms,
        })
    }
    async fn translate_text(&self, settings: &Settings, text: String, context: Vec<String>) -> AppResult<TranslateOutput> {
        let translation = &settings.translation;
        let request = TranslateRequest {
            text,
            source: translation.source_language.clone(),
            target: translation.target_language.clone(),
            context,
        };
        self.cached_translator(settings)?.translate(request).await
    }
    pub async fn test_translation(&self, settings: &Settings, text: &str) -> AppResult<TranslateOutput> {
        self.translate_text(settings, text.to_string(), Vec::new()).await
    }
    /// 离线媒体导入：解码 → 分段 → 识别 → 翻译 → 写入指定会话（会话由命令层预先创建并命名）。
    /// 取消时保留已识别段并结束会话；解码失败或无任何识别结果返回编码错误。
    pub async fn import_media(
        &self,
        task_id: String,
        session_id: i64,
        path: std::path::PathBuf,
        settings: Settings,
        cancel: Arc<AtomicBool>,
        progress: Arc<dyn Fn(crate::domain::stats::MediaProgressPayload) + Send + Sync>,
    ) -> AppResult<i64> {
        let emit = |stage: &str, done: u32, total: u32, finished: bool| {
            progress(crate::domain::stats::MediaProgressPayload {
                task_id: task_id.clone(),
                stage: stage.to_string(),
                done,
                total,
                finished,
            });
        };
        emit("decode", 0, 1, false);
        let decode_path = path.clone();
        let decoded = match tokio::task::spawn_blocking(move || crate::media_import::decode_media(&decode_path)).await {
            Ok(result) => result,
            Err(err) => Err(AppError::Io(format!("媒体解码任务异常终止：{err}"))),
        };
        let decoded = match decoded {
            Ok(decoded) => decoded,
            Err(err) => {
                let _ = self.history.delete_session(session_id);
                emit("error", 0, 0, true);
                return Err(err);
            }
        };
        emit("decode", 1, 1, false);
        let segments = crate::media_import::segment_decoded(&decoded.samples, &settings.audio);
        let total = segments.len() as u32;
        if total == 0 {
            let _ = self.history.delete_session(session_id);
            emit("error", 0, 0, true);
            return Err(AppError::coded("media.decode_failed", "未检测到可识别的语音内容"));
        }
        let asr = match self.cached_asr(&settings) {
            Ok(asr) => asr,
            Err(err) => {
                let _ = self.history.delete_session(session_id);
                emit("error", 0, total, true);
                return Err(err);
            }
        };
        let translator = if settings.translation.enabled {
            match self.cached_translator(&settings) {
                Ok(translator) => Some(translator),
                Err(err) => {
                    let _ = self.history.delete_session(session_id);
                    emit("error", 0, total, true);
                    return Err(err);
                }
            }
        } else {
            None
        };
        let base_prompt = providers::asr_glossary_prompt(&settings.translation.glossary);
        let simplified = matches!(settings.translation.source_language.as_str(), "zh-CN" | "auto");
        let mut last_accepted: Option<String> = None;
        let mut context_pairs: VecDeque<(String, Option<String>)> = VecDeque::new();
        let usage = worker::UsageSink {
            history: self.history.as_ref(),
            persist: true,
            memory_enabled: settings.translation.memory_enabled,
        };
        let mut inserted = 0u32;
        let mut last_error: Option<AppError> = None;
        for (index, segment) in segments.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            emit("recognize", index as u32, total, false);
            let segment_started = Instant::now();
            let wav = crate::audio::pcm::encode_wav_mono(&segment.samples, TARGET_SAMPLE_RATE);
            let prompt = worker::compose_asr_prompt(base_prompt.as_deref(), simplified, last_accepted.as_deref());
            let asr_started = Instant::now();
            let output = match asr
                .transcribe(AsrInput { wav, language: asr_language(&settings.translation.source_language), prompt })
                .await
            {
                Ok(output) => output,
                Err(err) => {
                    log::warn!("媒体导入第 {} 段识别失败：{err}", index + 1);
                    last_error = Some(err);
                    continue;
                }
            };
            let asr_ms = (asr_started.elapsed().as_millis().min(u32::MAX as u128) as u32).max(1);
            let text = output.text.trim().to_string();
            if text.is_empty() {
                continue;
            }
            if text.chars().count() >= 4 {
                last_accepted = Some(text.clone());
            }
            let context: Vec<String> = context_pairs
                .iter()
                .filter_map(|(original, translated)| translated.as_deref().map(|translated| context_line(original, translated)))
                .collect();
            let (mut translated, mut translated_secondary, mut translated_extra, mut target_lang, mut translate_ms, translation_skipped) = (None, None, Vec::new(), None, 0u32, translator.is_none());
            if let Some(translator) = &translator {
                let plan = worker::plan_translation(
                    &settings.translation.target_language,
                    settings.translation.bidirectional.then_some(settings.translation.secondary_target_language.as_str()),
                    &settings.translation.extra_target_languages,
                    None,
                );
                let outcome = worker::execute_translation(
                    translator,
                    usage,
                    &text,
                    &settings.translation.source_language,
                    output.detected_language.as_deref(),
                    &plan,
                    &context,
                )
                .await;
                translate_ms = outcome.translate_ms;
                target_lang = Some(plan.primary.clone());
                match outcome.primary {
                    Ok(primary) => translated = Some(primary),
                    Err(err) => {
                        log::warn!("媒体导入第 {} 段翻译失败：{err}", index + 1);
                        last_error = Some(err);
                    }
                }
                translated_secondary = match outcome.secondary {
                    Some(Ok(text)) => Some(text),
                    Some(Err(err)) => {
                        log::warn!("媒体导入第 {} 段次要目标翻译失败：{err}", index + 1);
                        None
                    }
                    None => None,
                };
                translated_extra = outcome
                    .extras
                    .into_iter()
                    .map(|result| match result {
                        Ok(text) => text,
                        Err(err) => {
                            log::warn!("媒体导入第 {} 段额外目标翻译失败：{err}", index + 1);
                            String::new()
                        }
                    })
                    .collect();
            }
            let latency_ms = segment_started.elapsed().as_millis().min(u32::MAX as u128) as u32;
            let new_segment = crate::domain::subtitle::NewSegment {
                ts_ms: segment.start_ms,
                original: &text,
                translated: translated.as_deref(),
                translated_secondary: translated_secondary.as_deref(),
                detected_lang: output.detected_language.as_deref(),
                target_lang: target_lang.as_deref(),
                speaker: None,
                duration_ms: segment.duration_ms,
                latency_ms,
                translated_extra: &translated_extra,
                edited: false,
                translation_skipped: translation_skipped || (translator.is_some() && translated.is_none()),
                asr_ms,
                translate_ms,
            };
            match self.history.add_segment(session_id, new_segment) {
                Ok(_) => inserted += 1,
                Err(err) => {
                    log::warn!("媒体导入第 {} 段写库失败：{err}", index + 1);
                    last_error = Some(err);
                }
            }
            if context_pairs.len() == 2 {
                context_pairs.pop_front();
            }
            context_pairs.push_back((text, translated));
            emit("translate", index as u32 + 1, total, false);
        }
        let _ = self.history.end_session(session_id);
        if inserted == 0 {
            let _ = self.history.delete_session(session_id);
            emit("error", total, total, true);
            return Err(last_error.unwrap_or_else(|| AppError::coded("media.decode_failed", "未能识别出任何文本")));
        }
        emit("done", total, total, true);
        Ok(inserted as i64)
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
        fail_targets: Vec<String>,
        delay_ms: u64,
    }

    impl FakeTranslator {
        fn failing() -> Arc<Self> {
            Arc::new(Self { fail: true, ..Default::default() })
        }
        fn failing_targets(targets: &[&str]) -> Arc<Self> {
            Arc::new(Self { fail_targets: targets.iter().map(|target| target.to_string()).collect(), ..Default::default() })
        }
        fn slow(delay_ms: u64) -> Arc<Self> {
            Arc::new(Self { delay_ms, ..Default::default() })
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
            if self.delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(self.delay_ms)).await;
            }
            if self.fail || self.fail_targets.iter().any(|target| target.eq_ignore_ascii_case(&req.target)) {
                return Err(AppError::Provider { provider: "fake_translate".into(), message: "translate failed".into(), retryable: false });
            }
            Ok(TranslateOutput {
                text: format!("{}:{}", req.target, req.text),
                detected_source: Some("en".into()),
                provider: Some("fake_translate".into()),
                tokens_in: None,
                tokens_out: None,
            })
        }
    }

    /// 脚本化流式识别：按已接收采样数输出 partial，达到端点阈值时结束当前段。
    #[derive(Clone)]
    struct FakeStreamingAsr {
        script: Vec<(usize, &'static str)>,
        endpoint_at: usize,
        final_text: &'static str,
        stall_feed: Option<usize>,
        stall_ms: u64,
    }

    struct FakeStreamingRecognizer {
        cfg: FakeStreamingAsr,
    }

    struct FakeStream {
        cfg: FakeStreamingAsr,
        accepted: usize,
        feeds: usize,
    }

    impl StreamingRecognizer for FakeStreamingRecognizer {
        fn create_stream(&self) -> AppResult<Box<dyn crate::providers::StreamingStream + Send>> {
            Ok(Box::new(FakeStream { cfg: self.cfg.clone(), accepted: 0, feeds: 0 }))
        }
    }

    impl crate::providers::StreamingStream for FakeStream {
        fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> {
            self.feeds += 1;
            if self.cfg.stall_feed == Some(self.feeds) {
                std::thread::sleep(Duration::from_millis(self.cfg.stall_ms));
            }
            self.accepted += samples.len();
            Ok(())
        }
        fn partial(&mut self) -> AppResult<String> {
            Ok(self.cfg.script.iter().rev().find(|(threshold, _)| self.accepted >= *threshold).map(|(_, text)| text.to_string()).unwrap_or_default())
        }
        fn is_endpoint(&self) -> bool {
            self.accepted >= self.cfg.endpoint_at
        }
        fn finish_segment(&mut self) -> AppResult<String> {
            self.accepted = 0;
            Ok(self.cfg.final_text.to_string())
        }
        fn reset(&mut self) -> AppResult<()> {
            self.accepted = 0;
            Ok(())
        }
    }

    #[async_trait]
    impl AsrProvider for FakeStreamingAsr {
        fn name(&self) -> &'static str {
            "fake_streaming"
        }
        async fn transcribe(&self, _input: AsrInput) -> AppResult<AsrOutput> {
            Ok(AsrOutput { text: self.final_text.into(), detected_language: Some("en".into()) })
        }
        fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> {
            Some(Arc::new(FakeStreamingRecognizer { cfg: self.clone() }))
        }
    }

    struct Harness {
        _dir: tempfile::TempDir,
        audio_dir: std::path::PathBuf,
        history: Arc<SqliteHistoryStore>,
        service: Arc<PipelineService>,
        runtime: Arc<RuntimeStats>,
        events: Arc<Mutex<Vec<PipelineEvent>>>,
        asr_builds: Arc<std::sync::atomic::AtomicUsize>,
        translate_builds: Arc<std::sync::atomic::AtomicUsize>,
    }

    fn harness_with_source(asr: Arc<dyn AsrProvider>, translator: Arc<FakeTranslator>, sources: SourceFactory) -> Harness {
        harness_with_source_events(asr, translator, sources, Arc::new(Mutex::new(Vec::new())))
    }

    fn harness_with_source_events(asr: Arc<dyn AsrProvider>, translator: Arc<FakeTranslator>, sources: SourceFactory, events: Arc<Mutex<Vec<PipelineEvent>>>) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        let audio_dir = dir.path().join("audio");
        let history = Arc::new(SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap());
        let sink: EventSink = {
            let events = events.clone();
            Arc::new(move |event| events.lock().unwrap().push(event))
        };
        let asr_builds = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let translate_builds = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let providers = ProviderFactory {
            asr: {
                let builds = asr_builds.clone();
                Arc::new(move |_, _| {
                    builds.fetch_add(1, Ordering::SeqCst);
                    Ok(asr.clone())
                })
            },
            translate: {
                let builds = translate_builds.clone();
                let translator = translator.clone();
                Arc::new(move |_, _, _, _| {
                    builds.fetch_add(1, Ordering::SeqCst);
                    Ok(translator.clone() as Arc<dyn TranslateProvider>)
                })
            },
        };
        let cache = Arc::new(TranslationCache::new(16));
        let runtime = Arc::new(RuntimeStats::default());
        let service = Arc::new(PipelineService::new(history.clone(), sink, providers, sources, cache, runtime.clone()).with_audio_dir(audio_dir.clone()));
        Harness { _dir: dir, audio_dir, history, service, runtime, events, asr_builds, translate_builds }
    }

    fn harness_with(asr: Arc<dyn AsrProvider>, translator: Arc<FakeTranslator>, chunks: Vec<Vec<f32>>) -> Harness {
        let sources: SourceFactory = Arc::new(move |_, _| Ok(Box::new(FakeSource { chunks: chunks.clone().into(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>));
        harness_with_source(asr, translator, sources)
    }


    fn harness(asr: Arc<FakeAsr>, translator: Arc<FakeTranslator>, chunks: Vec<Vec<f32>>) -> Harness {
        harness_with(asr, translator, chunks)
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
        assert!(segment.asr_ms > 0, "应记录识别耗时");
        assert!(segment.translate_ms <= segment.latency_ms.max(1));
        assert!(segment.translated_extra.is_empty());
        assert!(!segment.translation_skipped);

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

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn translation_memory_short_circuits_provider() {
        let translator = FakeTranslator::failing();
        let h = harness(FakeAsr::new("hello world", Some("en")), translator.clone(), speech_chunks());
        h.history.remember_translation("hello world", "zh-CN", "记忆译文").unwrap();
        let mut settings = test_settings();
        settings.translation.memory_enabled = true;
        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();

        let sessions = h.history.list_sessions().unwrap();
        let segments = h.history.session_segments(sessions[0].id).unwrap();
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].translated.as_deref(), Some("记忆译文"));
        assert!(translator.calls.lock().unwrap().is_empty(), "记忆命中不应调用翻译服务商");
        assert_eq!(h.history.usage_report(7, 0.0, 0.0).unwrap().total_requests, 0, "记忆命中不应记录用量");

        // 隐私模式（persist=false）下仍可读取翻译记忆。
        let provider: Arc<dyn TranslateProvider> = translator.clone();
        let outcome = worker::execute_translation(
            &provider,
            UsageSink { history: h.history.as_ref(), persist: false, memory_enabled: true },
            "hello world",
            "en",
            Some("en"),
            &worker::plan_translation("zh-CN", None, &[], None),
            &[],
        )
        .await;
        assert_eq!(outcome.primary.unwrap(), "记忆译文");
        assert!(translator.calls.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn retranslate_session_updates_failed_segments_and_reports_progress() {
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(FakeAsr::new("unused", None), translator.clone(), Vec::new());
        let session = h.history.create_session("en", "zh-CN").unwrap();
        let failed = h.history.add_segment(session, NewSegment { ts_ms: 1_000, original: "hello", translated: None, translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        let done = h.history.add_segment(session, NewSegment { ts_ms: 2_000, original: "world", translated: Some("世界"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();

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

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn warm_provider_cache_reuses_providers_until_settings_change() {
        let asr = FakeAsr::new("hello world", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr, translator, speech_chunks());
        let settings = test_settings();

        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();
        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();
        assert_eq!(h.asr_builds.load(Ordering::SeqCst), 1, "相同设置应复用已构建的 ASR 提供者");
        assert_eq!(h.translate_builds.load(Ordering::SeqCst), 1, "相同设置应复用已构建的翻译提供者");

        // 目标语言变化只重建翻译器，ASR 缓存保持不变。
        let mut changed_target = settings.clone();
        changed_target.translation.target_language = "ja".into();
        h.service.start(&changed_target, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();
        assert_eq!(h.asr_builds.load(Ordering::SeqCst), 1);
        assert_eq!(h.translate_builds.load(Ordering::SeqCst), 2);

        // 模型路径变化重建 ASR，翻译设置不变继续复用。
        let mut changed_model = changed_target.clone();
        changed_model.asr.local.model_path = "C:/models/another.bin".into();
        h.service.start(&changed_model, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();
        assert_eq!(h.asr_builds.load(Ordering::SeqCst), 2);
        assert_eq!(h.translate_builds.load(Ordering::SeqCst), 2);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn translation_disabled_marks_segment_skipped_and_retranslate_fills_later() {
        let asr = FakeAsr::new("hello world", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr, translator.clone(), speech_chunks());
        let mut settings = test_settings();
        settings.translation.enabled = false;

        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();

        let sessions = h.history.list_sessions().unwrap();
        let segments = h.history.session_segments(sessions[0].id).unwrap();
        assert_eq!(segments.len(), 1);
        let segment = &segments[0];
        assert_eq!(segment.original, "hello world");
        assert!(segment.translation_skipped);
        assert_eq!(segment.translated, None);
        assert_eq!(segment.target_lang, None);
        assert!(translator.calls.lock().unwrap().is_empty(), "仅识别模式不应调用翻译服务");
        {
            let events = h.events.lock().unwrap();
            assert!(events.iter().any(|event| matches!(event, PipelineEvent::Subtitle(seg) if seg.translation_skipped && seg.translated.is_none() && seg.target_lang.is_none())));
            assert!(!events.iter().any(|event| matches!(event, PipelineEvent::Error { phase, .. } if phase == "翻译")), "仅识别不计为翻译失败");
        }

        // 仅识别模式下的重译返回明确错误。
        let err = h.service.retranslate_session(sessions[0].id, false, &settings).await.unwrap_err();
        assert!(matches!(err, AppError::Validation(message) if message.contains("翻译功能已关闭")));

        // 重新开启翻译后，重译可补全译文并清除跳过标记。
        settings.translation.enabled = true;
        let updated = h.service.retranslate_session(sessions[0].id, false, &settings).await.unwrap();
        assert_eq!(updated, 1);
        let segment = h.history.segment(segment.id).unwrap();
        assert_eq!(segment.translated.as_deref(), Some("zh-CN:hello world"));
        assert!(!segment.translation_skipped);
        assert_eq!(translator.targets(), vec!["zh-CN".to_string()]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn extra_target_languages_translate_in_order_and_isolate_failures() {
        let asr = FakeAsr::new("hello world", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr.clone(), translator.clone(), speech_chunks());
        let mut settings = test_settings();
        settings.translation.extra_target_languages = vec!["ja".into(), "fr".into()];

        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();

        let sessions = h.history.list_sessions().unwrap();
        let segment = &h.history.session_segments(sessions[0].id).unwrap()[0];
        assert_eq!(segment.translated.as_deref(), Some("zh-CN:hello world"));
        assert_eq!(segment.translated_extra, vec!["ja:hello world".to_string(), "fr:hello world".to_string()]);
        let mut targets = translator.targets();
        targets.sort();
        assert_eq!(targets, vec!["fr".to_string(), "ja".to_string(), "zh-CN".to_string()]);
        assert!(h.events.lock().unwrap().iter().any(|event| matches!(event, PipelineEvent::Subtitle(seg) if seg.translated_extra == vec!["ja:hello world".to_string(), "fr:hello world".to_string()])));

        // 额外目标失败：主段仍成功、额外目标位置保留空串、记录用量失败。
        let partial_fail = FakeTranslator::failing_targets(&["fr"]);
        let h = harness(asr, partial_fail, speech_chunks());
        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();
        let sessions = h.history.list_sessions().unwrap();
        let segment = &h.history.session_segments(sessions[0].id).unwrap()[0];
        assert_eq!(segment.translated.as_deref(), Some("zh-CN:hello world"));
        assert_eq!(segment.translated_extra, vec!["ja:hello world".to_string(), String::new()]);
        assert!(!h.events.lock().unwrap().iter().any(|event| matches!(event, PipelineEvent::Error { phase, .. } if phase == "翻译")), "额外目标失败不应让主段报错");
        let report = h.history.usage_report(1, 0.0, 0.0).unwrap();
        assert_eq!(report.total_requests, 3, "主目标 + 2 个额外目标都应记录用量");
        assert_eq!(report.total_failures, 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn speaker_language_mapping_overrides_primary_and_skips_duplicates() {
        let asr = FakeAsr::new("hello world", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr, translator.clone(), Vec::new());
        let session = h.history.create_session("en", "zh-CN").unwrap();
        let segment_id = h
            .history
            .add_segment(
                session,
                NewSegment {
                    ts_ms: 1_000,
                    original: "hello world",
                    translated: None,
                    translated_secondary: None,
                    detected_lang: Some("en"),
                    target_lang: Some("zh-CN"),
                    speaker: Some("Alice"),
                    duration_ms: 500,
                    latency_ms: 10,
                    translated_extra: &[],
                    edited: false,
                    translation_skipped: true,
                    asr_ms: 5,
                    translate_ms: 0,
                },
            )
            .unwrap();
        let mut settings = test_settings();
        settings.translation.bidirectional = true;
        settings.translation.secondary_target_language = "ja".into();
        settings.translation.extra_target_languages = vec!["ja".into(), "ko".into()];
        settings.translation.speaker_languages.insert("Alice".into(), "ja".into());

        let updated = h.service.retranslate_segment(segment_id, &settings).await.unwrap();
        assert_eq!(updated.translated.as_deref(), Some("ja:hello world"));
        assert_eq!(updated.target_lang.as_deref(), Some("ja"));
        assert_eq!(updated.translated_secondary, None, "次目标与说话人映射主目标相同应跳过");
        assert_eq!(updated.translated_extra, vec!["ja:hello world".to_string(), "ko:hello world".to_string()], "额外目标按顺序对齐并复用重复目标");
        assert!(!updated.translation_skipped);
        let mut targets = translator.targets();
        targets.sort();
        assert_eq!(targets, vec!["ja".to_string(), "ko".to_string()], "与主目标重复的次目标/额外目标不应重复调用翻译");
    }

    #[test]
    fn plan_translation_applies_speaker_override_and_dedupe() {
        let extras = vec!["ja".to_string(), "fr".to_string()];
        let plan = worker::plan_translation("zh-CN", Some("ja"), &extras, Some("ja"));
        assert_eq!(plan.primary, "ja");
        assert_eq!(plan.secondary, None);
        assert_eq!(plan.extras, vec!["ja".to_string(), "fr".to_string()]);
        let plan = worker::plan_translation("zh-CN", Some("en"), &extras, None);
        assert_eq!(plan.primary, "zh-CN");
        assert_eq!(plan.secondary.as_deref(), Some("en"));
        let plan = worker::plan_translation("zh-CN", Some("zh-cn"), &[], None);
        assert_eq!(plan.secondary, None, "次目标与主目标相同（忽略大小写）应去重");
    }

    /// 采集端在发出第 4 块音频前阻塞，直到事件中出现带推测译文的 interim（确定性等待推测翻译完成）。
    struct GatedSource {
        chunks: VecDeque<Vec<f32>>,
        sent: usize,
        events: Arc<Mutex<Vec<PipelineEvent>>>,
    }

    impl AudioSource for GatedSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
            if self.sent == 3 {
                let deadline = Instant::now() + Duration::from_secs(5);
                while Instant::now() < deadline {
                    let emitted = self
                        .events
                        .lock()
                        .unwrap()
                        .iter()
                        .any(|event| matches!(event, PipelineEvent::Interim(interim) if interim.translated.is_some()));
                    if emitted {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
            self.sent += 1;
            Ok(self.chunks.pop_front())
        }
        fn stop(&mut self) {}
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn speculative_translation_emits_partial_translation_with_same_interim_id() {
        // 800ms 音频：前 3 块产生 partial，第 4 块在采集端等待推测翻译事件发出，第 8 块触发端点。
        let translator = Arc::new(FakeTranslator::default());
        let asr: Arc<dyn AsrProvider> = Arc::new(FakeStreamingAsr {
            script: vec![(1600, "hel"), (3200, "hello"), (4800, "hello world")],
            endpoint_at: 12_800,
            final_text: "hello world",
            stall_feed: None,
            stall_ms: 0,
        });
        let chunks = vec![tone(100); 8];
        let events = Arc::new(Mutex::new(Vec::new()));
        let events_for_source = events.clone();
        let sources: SourceFactory = Arc::new(move |_, _| {
            Ok(Box::new(GatedSource { chunks: chunks.clone().into(), sent: 0, events: events_for_source.clone() }) as Box<dyn AudioSource + Send>)
        });
        let h = harness_with_source_events(asr, translator.clone(), sources, events);
        let mut settings = test_settings();
        settings.translation.speculative_translation = true;

        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();

        let events = h.events.lock().unwrap();
        let partial = events
            .iter()
            .find_map(|event| match event {
                PipelineEvent::Interim(interim) if interim.translated.is_some() => Some(interim),
                _ => None,
            })
            .expect("应发出带推测译文的 interim 事件");
        assert_eq!(partial.original, "hello world");
        assert_eq!(partial.translated.as_deref(), Some("zh-CN:hello world"));
        assert_eq!(partial.target_lang.as_deref(), Some("zh-CN"));
        let final_subtitle = events
            .iter()
            .find_map(|event| match event {
                PipelineEvent::Subtitle(segment) => Some(segment),
                _ => None,
            })
            .expect("最终字幕段");
        assert_eq!(partial.interim_id, final_subtitle.id as u64, "推测译文 interim_id 应与最终段 interim_id 一致（隐私关闭时 id=interim_id）");
        assert_eq!(final_subtitle.original, "hello world");
        assert_eq!(final_subtitle.translated.as_deref(), Some("zh-CN:hello world"));
        drop(events);
        // 推测翻译 + 最终翻译共 2 次翻译调用；用量只记录最终翻译 1 次。
        assert_eq!(translator.calls.lock().unwrap().len(), 2);
        let report = h.history.usage_report(1, 0.0, 0.0).unwrap();
        assert_eq!(report.total_requests, 1, "推测翻译不记录用量");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn speculative_translation_discards_stale_results_after_endpoint() {
        // 端点在 feed 3 立即触发：推测翻译在 350ms 防抖醒来时 generation 已变化，不得翻译也不得发出 interim 译文。
        let asr: Arc<dyn AsrProvider> = Arc::new(FakeStreamingAsr {
            script: vec![(1600, "hel"), (3200, "hello"), (4800, "hello world")],
            endpoint_at: 4_800,
            final_text: "hello world",
            stall_feed: None,
            stall_ms: 0,
        });
        let translator = Arc::new(FakeTranslator::default());
        let chunks = vec![tone(100); 3];
        let h = harness_with(asr, translator.clone(), chunks);
        let mut settings = test_settings();
        settings.translation.speculative_translation = true;

        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        // 给推测任务足够时间醒来并发现过期。
        tokio::time::sleep(Duration::from_millis(500)).await;
        h.service.stop().await.unwrap();

        let events = h.events.lock().unwrap();
        assert!(!events.iter().any(|event| matches!(event, PipelineEvent::Interim(interim) if interim.translated.is_some())), "过期的推测译文不应发出");
        drop(events);
        assert_eq!(translator.calls.lock().unwrap().len(), 1, "仅最终字幕段调用翻译");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn retranslate_skips_edited_segments_unless_forced() {
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(FakeAsr::new("unused", None), translator, Vec::new());
        let session = h.history.create_session("en", "zh-CN").unwrap();
        let edited = h
            .history
            .add_segment(
                session,
                NewSegment { ts_ms: 1_000, original: "hello", translated: Some("手工译文"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 },
            )
            .unwrap();
        let plain = h
            .history
            .add_segment(
                session,
                NewSegment { ts_ms: 2_000, original: "world", translated: Some("旧译文"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 },
            )
            .unwrap();
        // 手工编辑一段（H 的 update_segment 会置 edited=1）。
        h.history.update_segment(edited, None, Some(Some("手工译文")), None, None).unwrap();
        assert!(h.history.segment(edited).unwrap().edited);

        let settings = test_settings();
        let updated = h.service.retranslate_session(session, false, &settings).await.unwrap();
        assert_eq!(updated, 1, "默认跳过手工编辑段");
        assert_eq!(h.history.segment(edited).unwrap().translated.as_deref(), Some("手工译文"));
        assert_eq!(h.history.segment(plain).unwrap().translated.as_deref(), Some("zh-CN:world"));

        let forced = h.service.retranslate_segments(session, None, false, true, &settings).await.unwrap();
        assert_eq!(forced, 2, "force 时重译编辑段");
        assert_eq!(h.history.segment(edited).unwrap().translated.as_deref(), Some("zh-CN:hello"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn cancel_retranslate_stops_between_segments() {
        let translator = FakeTranslator::slow(80);
        let h = harness(FakeAsr::new("unused", None), translator, Vec::new());
        let session = h.history.create_session("en", "zh-CN").unwrap();
        for index in 0..6 {
            h.history
                .add_segment(
                    session,
                    NewSegment { ts_ms: (index as i64 + 1) * 1_000, original: "hello", translated: Some("旧"), translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), speaker: None, duration_ms: 500, latency_ms: 10, translated_extra: &[], edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 },
                )
                .unwrap();
        }
        let settings = test_settings();
        assert!(!h.service.cancel_retranslate(session), "没有进行中的重译时取消返回 false");
        let service = h.service.clone();
        let result = tokio::spawn(async move {
            let updated = service.retranslate_segments(session, None, false, false, &settings).await.unwrap();
            (updated, service.cancel_retranslate(session))
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(h.service.cancel_retranslate(session), "进行中的重译可被取消");
        let (updated, still_active) = result.await.unwrap();
        assert!(updated < 6, "取消后应在段间停止，实际更新 {updated} 段");
        assert!(!still_active, "重译结束后取消标记应清理");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn usage_records_real_translations_and_privacy_mode_skips_it() {
        let asr = FakeAsr::new("hello world", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr, translator, speech_chunks());
        h.service.start(&test_settings(), false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();
        let report = h.history.usage_report(1, 0.0, 0.0).unwrap();
        assert_eq!(report.total_requests, 1);
        assert_eq!(report.total_failures, 0);
        assert_eq!(report.total_chars, "hello world".chars().count() as u64);
        assert_eq!(report.providers.first().map(|usage| usage.provider.as_str()), Some("fake_translate"));

        // 隐私模式：不写库也不记录用量。
        let asr = FakeAsr::new("hello world", Some("en"));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness(asr, translator, speech_chunks());
        let mut settings = test_settings();
        settings.history.enabled = false;
        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();
        assert_eq!(h.history.usage_report(1, 0.0, 0.0).unwrap().total_requests, 0);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn original_quality_recording_attaches_raw_recorder_at_native_rate() {
        use crate::audio::RawAudioSink;
        use std::sync::atomic::AtomicUsize;

        struct RawFakeSource {
            chunks: VecDeque<Vec<f32>>,
            stopped: Arc<AtomicBool>,
            raw: Option<Arc<dyn RawAudioSink>>,
            raw_samples: Arc<AtomicUsize>,
        }
        impl AudioSource for RawFakeSource {
            fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
                if self.stopped.load(Ordering::SeqCst) {
                    return Ok(None);
                }
                match self.chunks.pop_front() {
                    Some(chunk) => {
                        if let Some(raw) = &self.raw {
                            raw.write_native(&chunk);
                            self.raw_samples.fetch_add(chunk.len(), Ordering::SeqCst);
                        }
                        Ok(Some(chunk))
                    }
                    None => Ok(None),
                }
            }
            fn stop(&mut self) {
                self.stopped.store(true, Ordering::SeqCst);
            }
            fn native_sample_rate(&self) -> u32 {
                48_000
            }
            fn supports_raw_recording(&self) -> bool {
                true
            }
            fn set_raw_recorder(&mut self, recorder: Arc<dyn RawAudioSink>) {
                self.raw = Some(recorder);
            }
        }

        let raw_samples = Arc::new(AtomicUsize::new(0));
        let chunks = speech_chunks();
        let expected_raw: usize = chunks.iter().map(Vec::len).sum();
        let raw_samples_for_source = raw_samples.clone();
        let sources: SourceFactory = Arc::new(move |_, _| {
            Ok(Box::new(RawFakeSource { chunks: chunks.clone().into(), stopped: Arc::new(AtomicBool::new(false)), raw: None, raw_samples: raw_samples_for_source.clone() }) as Box<dyn AudioSource + Send>)
        });
        let h = harness_with_source(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), sources);
        let mut settings = test_settings();
        settings.history.keep_audio = true;
        settings.audio.record_original_quality = true;
        h.service.start(&settings, false).await.unwrap();
        wait_idle(&h.service).await;
        h.service.stop().await.unwrap();
        assert_eq!(raw_samples.load(Ordering::SeqCst), expected_raw, "原始质量录音应在采集源侧写入全部原始采样");
        // 录音文件按采集端原始采样率写入，且只写一次（worker 不重复追加 16k 分段）。
        let sessions = h.history.list_sessions().unwrap();
        let wav_path = h.audio_dir.join(format!("session-{}.wav", sessions[0].id));
        let reader = hound::WavReader::open(&wav_path).unwrap();
        assert_eq!(reader.spec().sample_rate, 48_000, "原始质量录音应使用采集端原始采样率");
        assert_eq!(reader.spec().channels, 1);
        assert_eq!(reader.len() as usize, expected_raw, "录音样本数应等于采集端原始采样总数");
    }

    #[test]
    fn session_audio_writer_honors_sample_rate() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("native.wav");
        let writer = SessionAudioWriter::create_at(&path, 48_000).unwrap();
        writer.append(&[0.25; 480]);
        writer.finalize();
        let reader = hound::WavReader::open(&path).unwrap();
        assert_eq!(reader.spec().sample_rate, 48_000);
        assert_eq!(reader.spec().channels, 1);
        assert_eq!(reader.len(), 480);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn import_media_decodes_segments_translates_and_reports_progress() {
        let dir = tempfile::tempdir().unwrap();
        let wav_path = dir.path().join("talk.wav");
        let spec = hound::WavSpec { channels: 1, sample_rate: 16_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut writer = hound::WavWriter::create(&wav_path, spec).unwrap();
        let mut samples: Vec<f32> = vec![0.0; 1_600];
        samples.extend(tone(400));
        samples.extend(vec![0.0; 8_000]);
        samples.extend(tone(300));
        samples.extend(vec![0.0; 6_400]);
        for sample in &samples {
            writer.write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).unwrap();
        }
        writer.finalize().unwrap();

        let h = harness(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), Vec::new());
        let mut settings = test_settings();
        settings.translation.extra_target_languages = vec!["ja".into()];
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let progress: Arc<Mutex<Vec<crate::domain::stats::MediaProgressPayload>>> = Arc::new(Mutex::new(Vec::new()));
        let progress_for_sink = progress.clone();
        let inserted = h
            .service
            .import_media(
                "task-1".into(),
                session,
                wav_path,
                settings,
                Arc::new(AtomicBool::new(false)),
                Arc::new(move |payload| progress_for_sink.lock().unwrap().push(payload)),
            )
            .await
            .unwrap();
        assert!(inserted >= 1, "至少应识别并写入一段字幕，实际 {inserted}");
        let segments = h.history.session_segments(session).unwrap();
        assert!(!segments.is_empty());
        assert_eq!(segments[0].original, "hello world");
        assert_eq!(segments[0].translated.as_deref(), Some("zh-CN:hello world"));
        assert_eq!(segments[0].translated_extra, vec!["ja:hello world".to_string()]);
        assert!(segments[0].asr_ms > 0);
        assert!(segments.iter().all(|segment| segment.ts_ms >= 0 && segment.duration_ms > 0));
        let summary = h.history.list_sessions().unwrap().into_iter().find(|item| item.id == session).unwrap();
        assert!(summary.ended_at.is_some(), "导入完成后会话应关闭");
        let events = progress.lock().unwrap();
        assert!(events.iter().any(|event| event.stage == "decode"));
        assert!(events.iter().any(|event| event.stage == "done" && event.finished), "应发出完成进度事件");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn import_media_returns_coded_error_for_corrupt_file_and_cleans_up_session() {
        let dir = tempfile::tempdir().unwrap();
        let broken = dir.path().join("broken.mp3");
        std::fs::write(&broken, b"not audio").unwrap();
        let h = harness(FakeAsr::new("unused", Some("en")), Arc::new(FakeTranslator::default()), Vec::new());
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let err = h
            .service
            .import_media("task-2".into(), session, broken, test_settings(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {}))
            .await
            .unwrap_err();
        assert_eq!(err.code(), "media.decode_failed");
        assert!(h.history.list_sessions().unwrap().iter().all(|item| item.id != session), "解码失败的会话应被清理");
    }
}
