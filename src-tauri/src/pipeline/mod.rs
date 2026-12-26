//! 采集 → 分段 → 识别 → 翻译 → 落库/发事件的管线与门面服务。
pub mod filter;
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
use crate::domain::subtitle::{InterimSubtitle, PipelinePhase, PipelineState, SubtitleSegment};
use crate::providers::{
    self, AsrInput, AsrOutput, AsrProvider, TranslateOutput, TranslateProvider, TranslateRequest,
};
use crate::storage::history_store::HistoryStore;
use self::worker::{WorkerConfig, WorkerContext, WorkerSessionState};
#[derive(Clone, Debug, PartialEq)]
pub enum PipelineEvent {
    Subtitle(SubtitleSegment),
    Interim(InterimSubtitle),
    State(PipelineState),
    Level(f32),
    Error { phase: String, message: String },
}
pub type EventSink = Arc<dyn Fn(PipelineEvent) + Send + Sync>;
pub type SourceProvider = Arc<dyn Fn() -> AppResult<Box<dyn AudioSource + Send>> + Send + Sync>;
pub(crate) fn context_line(original: &str, translated: &str) -> String {
    format!("{original} => {translated}")
}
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
}
#[derive(Clone)]
struct CaptureControl {
    stop: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    queue: Arc<SegmentQueue>,
    notify: Arc<Notify>,
    closed: Arc<AtomicBool>,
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
    segmenter_config: SegmenterConfig,
    running: Mutex<Option<RunningHandle>>,
}
impl Pipeline {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        asr: Arc<dyn AsrProvider>,
        translator: Arc<dyn TranslateProvider>,
        history: Arc<dyn HistoryStore>,
        sink: EventSink,
        segmenter_config: SegmenterConfig,
        source_lang: String,
        target_lang: String,
        asr_prompt: Option<String>,
    ) -> Self {
        let state = Arc::new(Mutex::new(PipelineState::idle()));
        let sink = wrap_sink(sink, state.clone());
        let cfg = Arc::new(WorkerConfig {
            asr,
            translator,
            history,
            sink,
            state,
            source_lang,
            target_lang,
            asr_prompt,
        });
        Self {
            cfg,
            segmenter_config,
            running: Mutex::new(None),
        }
    }
    pub fn start(
        &self,
        session_id: i64,
        source: Box<dyn AudioSource + Send>,
        source_factory: SourceProvider,
    ) -> AppResult<()> {
        if self.cfg.state.lock().unwrap().running {
            return Err(AppError::Validation("已有翻译会话正在运行".into()));
        }
        let listening = session_state(session_id, PipelinePhase::Listening);
        *self.cfg.state.lock().unwrap() = listening.clone();
        (self.cfg.sink)(PipelineEvent::State(listening));
        let control = CaptureControl {
            stop: Arc::new(AtomicBool::new(false)),
            paused: Arc::new(AtomicBool::new(false)),
            queue: Arc::new(SegmentQueue::new(4)),
            notify: Arc::new(Notify::new()),
            closed: Arc::new(AtomicBool::new(false)),
        };
        let commit_gate = Arc::new(Mutex::new(()));
        let capture_thread = self
            .spawn_capture(source, control.clone())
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
        };
        let consumer = tokio::spawn(consume_segments(control.clone(), finalized.clone(), ctx));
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
        control: CaptureControl,
    ) -> AppResult<ThreadJoinHandle<()>> {
        let sink = self.cfg.sink.clone();
        let config = self.segmenter_config.clone();
        std::thread::Builder::new()
            .name("shio-capture".into())
            .spawn(move || capture_loop(source, config, control, sink))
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
        if !handle.control.paused.load(Ordering::SeqCst) || !self.cfg.state.lock().unwrap().running
        {
            return Ok(self.state());
        }
        let source = (handle.source_factory)()?;
        handle.control.paused.store(false, Ordering::SeqCst);
        let capture_thread = match self.spawn_capture(source, handle.control.clone()) {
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
        if tokio::time::timeout(Duration::from_secs(2), &mut consumer)
            .await
            .is_err()
        {
            consumer.abort();
            let _ = consumer.await;
        }
        finalize_session(&self.cfg, handle.session_id, &handle.finalized);
        Ok(self.state())
    }
    pub fn state(&self) -> PipelineState {
        self.cfg.state.lock().unwrap().clone()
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
fn capture_loop(
    mut source: Box<dyn AudioSource + Send>,
    config: SegmenterConfig,
    control: CaptureControl,
    sink: EventSink,
) {
    let mut segmenter = Segmenter::new(config);
    let mut last_level: Option<Instant> = None;
    loop {
        if control.stop.load(Ordering::SeqCst) || control.paused.load(Ordering::SeqCst) {
            source.stop();
            break;
        }
        match source.next_chunk() {
            Ok(Some(chunk)) => {
                if chunk.is_empty() {
                    continue;
                }
                for segment in segmenter.push(&chunk) {
                    control.queue.push(segment);
                    control.notify.notify_one();
                }
                if last_level.is_none_or(|t| t.elapsed() >= Duration::from_millis(100)) {
                    last_level = Some(Instant::now());
                    (sink)(PipelineEvent::Level(segmenter.last_rms()));
                }
            }
            Ok(None) => break,
            Err(err) => {
                if !control.paused.load(Ordering::SeqCst) && !control.stop.load(Ordering::SeqCst) {
                    (sink)(PipelineEvent::Error {
                        phase: "音频".into(),
                        message: err.to_string(),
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
async fn consume_segments(control: CaptureControl, finalized: Arc<AtomicBool>, ctx: WorkerContext) {
    let mut interim_id: u64 = 0;
    let mut session_state = WorkerSessionState::default();
    loop {
        if ctx.cancel.load(Ordering::SeqCst) {
            break;
        }
        if let Some(segment) = control.queue.pop() {
            interim_id += 1;
            worker::process_segment(segment, &ctx, interim_id, &mut session_state).await;
            continue;
        }
        if control.closed.load(Ordering::SeqCst) {
            break;
        }
        control.notify.notified().await;
    }
    finalize_session(&ctx.cfg, ctx.session_id, &finalized);
}
fn finalize_session(cfg: &WorkerConfig, session_id: i64, finalized: &AtomicBool) {
    if finalized.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Err(err) = cfg.history.end_session(session_id) {
        if !matches!(err, AppError::NotFound(_)) {
            let message = err.to_string();
            (cfg.sink)(PipelineEvent::Error {
                phase: "存储".into(),
                message,
            });
        }
    }
    let idle = PipelineState::idle();
    *cfg.state.lock().unwrap() = idle.clone();
    (cfg.sink)(PipelineEvent::State(idle));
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
        let sink = wrap_sink(sink, state.clone());
        Self {
            history,
            sink,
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
            providers::asr_glossary_prompt(&settings.translation.glossary),
        ));
        let source_factory: SourceProvider = {
            let sources = self.sources.clone();
            let kind = settings.audio.source;
            let device = settings.audio.device_id.clone();
            Arc::new(move || (sources)(kind, device.as_deref()))
        };
        if let Err(err) = pipeline.start(session_id, source, source_factory) {
            let _ = self.history.end_session(session_id);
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
    pub async fn retranslate_segment(
        &self,
        segment_id: i64,
        settings: &TranslationSettings,
    ) -> AppResult<SubtitleSegment> {
        let mut segment = self.history.segment(segment_id)?;
        let prior = self
            .history
            .previous_segments(segment.session_id, segment_id, 2)?;
        let context: Vec<String> = prior
            .iter()
            .filter_map(|item| {
                item.translated
                    .as_deref()
                    .map(|t| context_line(&item.original, t))
            })
            .collect();
        let output = self
            .translate_text(settings, segment.original.clone(), context)
            .await?;
        self.history
            .update_segment_translation(segment_id, Some(&output.text))?;
        segment.translated = Some(output.text);
        Ok(segment)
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
        asr.transcribe(AsrInput {
            wav,
            language: asr_language(&settings.translation.source_language),
            prompt: providers::asr_glossary_prompt(&settings.translation.glossary),
        })
        .await
    }
    async fn translate_text(
        &self,
        settings: &TranslationSettings,
        text: String,
        context: Vec<String>,
    ) -> AppResult<TranslateOutput> {
        let request = TranslateRequest {
            text,
            source: settings.source_language.clone(),
            target: settings.target_language.clone(),
            context,
        };
        (self.providers.translate)(settings)
            .translate(request)
            .await
    }
    pub async fn test_translation(
        &self,
        settings: &Settings,
        text: &str,
    ) -> AppResult<TranslateOutput> {
        self.translate_text(&settings.translation, text.to_string(), Vec::new())
            .await
    }
}
