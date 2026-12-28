//! 采集 → 分段/流式识别 → 翻译 → 落库/发事件的管线与门面服务。
pub mod filter;
pub mod segment_text;
pub mod worker;
use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::JoinHandle as ThreadJoinHandle;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Notify};
use tokio::task::JoinHandle as TaskJoinHandle;
use crate::audio::{enhance::AudioEnhancer, pcm::{decode_wav_mono, encode_wav_16k_mono, resample, rms, TARGET_SAMPLE_RATE}, segmenter::{Segmenter, SegmenterConfig}, AudioSource};
use crate::domain::{error::{AppError, AppResult}, language::{is_valid_target_language, iso639_1}, settings::{AsrProviderKind, AsrSettings, AudioSettings, AudioSourceKind, ProxySettings, Settings, TranslationSettings}, stats::AudioCaptureTestResult, subtitle::{InterimSubtitle, LiveSessionConfig, LiveSessionOptions, PipelinePhase, PipelineState, SubtitleSegment}};
use crate::providers::{self, cache::TranslationCache, AsrInput, AsrOutput, AsrProvider, FinishedSegment, StreamConfig, StreamingRecognizer, TranslateOutput, TranslateProvider, TranslateRequest};
use crate::storage::history_store::SqliteHistoryStore;
use self::worker::{AsrSessionState, LiveTranslation, PhaseKind, RecognizedSegment, SessionAudioWriter, SharedConfig, TranslateSessionState, WorkerConfig, WorkerContext};
const RECONNECT_MAX_ATTEMPTS: u32 = 10;
const RECONNECT_BASE_MS: u64 = 500;
const RECONNECT_MAX_MS: u64 = 3000;
const STREAM_FEED_SAMPLES: usize = TARGET_SAMPLE_RATE as usize / 10;
/// 流式模式下采集线程按小块（约 10–20ms）入队，解码期间需要足够的缓冲避免丢块；普通模式队列按语音段计数。
const STREAM_QUEUE_CHUNKS: usize = 512;
const SEGMENT_QUEUE_CAPACITY: usize = 8;
/// 音频采集测试的最长采样数（16k 下 3 秒）。
const CAPTURE_TEST_SAMPLES: usize = TARGET_SAMPLE_RATE as usize * 3;
const PARTIAL_THROTTLE: Duration = Duration::from_millis(150);
/// 流式 partial 推测翻译的防抖时长。
const SPECULATIVE_DEBOUNCE_MS: u64 = 350;
/// 自动分段下暂存以逗号/冒号结尾的片段，等待下一段合并；超过该时长没有新语音就按片段输出。
const FRAGMENT_HOLD: Duration = Duration::from_millis(900);
/// 合并后的字幕段最多比 `maxSegmentMs` 多出的时长。
const FRAGMENT_MERGE_SLACK_MS: u32 = 4000;
#[derive(Clone, Debug, PartialEq)]
pub enum PipelineEvent {
    Subtitle { segment: SubtitleSegment, interim_id: u64 }, Interim(InterimSubtitle), State(PipelineState), Level(f32),
    Error { phase: String, message: String }, Dropped { session_id: i64, dropped: u64 }, RetranslateProgress { session_id: i64, done: u32, total: u32 },
}
pub type EventSink = Arc<dyn Fn(PipelineEvent) + Send + Sync>;
pub type SourceProvider = Arc<dyn Fn() -> AppResult<Box<dyn AudioSource + Send>> + Send + Sync>;
pub(crate) fn context_line(original: &str, translated: &str) -> String { format!("{original} => {translated}") }
/// 有界队列：满时丢弃最旧条目，`push` 返回被丢弃的条目数。
pub struct SegmentQueue { inner: Mutex<VecDeque<Vec<f32>>>, capacity: usize }
impl SegmentQueue {
    pub fn new(capacity: usize) -> Self { Self { inner: Mutex::new(VecDeque::new()), capacity: capacity.max(1) } }
    pub fn push(&self, segment: Vec<f32>) -> u64 {
        let mut inner = self.inner.lock().unwrap();
        let mut dropped = 0;
        while inner.len() >= self.capacity { inner.pop_front(); dropped += 1; }
        inner.push_back(segment);
        dropped
    }
    pub fn pop(&self) -> Option<Vec<f32>> { self.inner.lock().unwrap().pop_front() }
    pub fn clear(&self) { self.inner.lock().unwrap().clear(); }
}
#[derive(Clone)]
struct CaptureControl {
    session_id: i64, stop: Arc<AtomicBool>, paused: Arc<AtomicBool>, queue: Arc<SegmentQueue>, notify: Arc<Notify>,
    closed: Arc<AtomicBool>, dropped: Arc<AtomicU64>, auto_reconnect: bool,
}
impl CaptureControl {
    fn record_dropped(&self, count: u64, sink: &EventSink) {
        if count == 0 { return; }
        let total = self.dropped.fetch_add(count, Ordering::Relaxed) + count;
        (sink)(PipelineEvent::Dropped { session_id: self.session_id, dropped: total });
    }
}
struct RunningHandle {
    session_id: i64, finalized: Arc<AtomicBool>, capture_thread: Option<ThreadJoinHandle<()>>,
    consumer: TaskJoinHandle<()>, control: CaptureControl, source_factory: SourceProvider,
}
struct Pipeline {
    cfg: Arc<WorkerConfig>, options: LiveSessionOptions, running: Mutex<Option<RunningHandle>>,
    audio: Arc<AudioSettings>, asr_key: String, keep_audio: bool,
}
fn segmenter_config(audio: &AudioSettings) -> SegmenterConfig {
    SegmenterConfig { sample_rate: TARGET_SAMPLE_RATE, silence_ms: audio.silence_ms, min_speech_ms: audio.min_speech_ms, max_segment_ms: audio.max_segment_ms, threshold: audio.threshold }
}
impl Pipeline {
    fn start(&self, source: Box<dyn AudioSource + Send>, source_factory: SourceProvider, auto_reconnect: bool, effective: LiveSessionConfig) -> AppResult<PipelineState> {
        let session_id = self.cfg.session_id;
        let listening = PipelineState { running: true, session_id: Some(session_id), phase: PipelinePhase::Listening, effective: Some(effective), ..PipelineState::idle() };
        let previous = std::mem::replace(&mut *self.cfg.state.lock().unwrap(), listening.clone());
        (self.cfg.sink)(PipelineEvent::State(listening.clone()));
        let streaming = self.cfg.streaming.clone();
        let queue_entries = if streaming.is_some() { STREAM_QUEUE_CHUNKS } else { SEGMENT_QUEUE_CAPACITY };
        let control = CaptureControl {
            session_id, stop: Arc::new(AtomicBool::new(false)), paused: Arc::new(AtomicBool::new(false)), queue: Arc::new(SegmentQueue::new(queue_entries)),
            notify: Arc::new(Notify::new()), closed: Arc::new(AtomicBool::new(false)), dropped: Arc::new(AtomicU64::new(0)), auto_reconnect,
        };
        let capture_thread = self.spawn_capture(source, source_factory.clone(), control.clone(), streaming.is_some()).inspect_err(|_| {
            *self.cfg.state.lock().unwrap() = previous.clone();
            (self.cfg.sink)(PipelineEvent::State(previous));
        })?;
        let finalized = Arc::new(AtomicBool::new(false));
        let ctx = WorkerContext { cfg: self.cfg.clone(), cancel: control.stop.clone(), paused: control.paused.clone(), session_id, phase: Arc::new(worker::PhaseState::default()) };
        let consumer = match streaming {
            Some(recognizer) => {
                let mut stream_config = StreamConfig::from(self.audio.as_ref());
                stream_config.language = (self.cfg.source_lang != "auto").then(|| self.cfg.source_lang.clone());
                tokio::spawn(consume_streaming(control.clone(), finalized.clone(), ctx, recognizer, stream_config))
            }
            None => tokio::spawn(consume_segments(control.clone(), finalized.clone(), ctx)),
        };
        *self.running.lock().unwrap() = Some(RunningHandle { session_id, finalized, capture_thread: Some(capture_thread), consumer, control, source_factory });
        Ok(listening)
    }
    fn spawn_capture(&self, source: Box<dyn AudioSource + Send>, source_factory: SourceProvider, control: CaptureControl, streaming: bool) -> AppResult<ThreadJoinHandle<()>> {
        let cfg = self.cfg.clone();
        std::thread::Builder::new().name("shio-capture".into()).spawn(move || capture_loop(source, source_factory, cfg, control, streaming)).map_err(|err| AppError::Io(format!("无法启动采集线程：{err}")))
    }
    pub async fn pause(&self) -> AppResult<PipelineState> {
        let (session_id, capture_thread) = {
            let mut running = self.running.lock().unwrap();
            let Some(handle) = running.as_mut() else { return Ok(self.state()); };
            if handle.control.paused.load(Ordering::SeqCst) { return Ok(self.state()); }
            handle.control.paused.store(true, Ordering::SeqCst);
            (handle.session_id, handle.capture_thread.take())
        };
        join_capture(capture_thread).await;
        if let Some(handle) = self.running.lock().unwrap().as_ref() { handle.control.queue.clear(); }
        let next = {
            let mut current = self.cfg.state.lock().unwrap();
            if current.running && current.session_id == Some(session_id) {
                current.phase = PipelinePhase::Paused;
                Some(current.clone())
            } else { None }
        };
        let Some(state) = next else { return Ok(self.state()); };
        (self.cfg.sink)(PipelineEvent::State(state.clone()));
        Ok(state)
    }
    pub async fn resume(&self) -> AppResult<PipelineState> {
        let mut running = self.running.lock().unwrap();
        let Some(handle) = running.as_mut() else { return Ok(self.state()); };
        if !handle.control.paused.load(Ordering::SeqCst) || !self.cfg.state.lock().unwrap().running { return Ok(self.state()); }
        let mut source = (handle.source_factory)()?;
        attach_raw_recorder(&self.cfg, &mut source);
        handle.control.paused.store(false, Ordering::SeqCst);
        let capture_thread = match self.spawn_capture(source, handle.source_factory.clone(), handle.control.clone(), self.cfg.streaming.is_some()) {
            Ok(thread) => thread,
            Err(err) => { handle.control.paused.store(true, Ordering::SeqCst); return Err(err); }
        };
        handle.capture_thread = Some(capture_thread);
        drop(running);
        update_phase(&self.cfg, PipelinePhase::Listening);
        Ok(self.state())
    }
    pub async fn stop(&self) -> AppResult<PipelineState> {
        let Some(mut handle) = self.running.lock().unwrap().take() else { return Ok(self.state()); };
        {
            let _gate = self.cfg.commit_gate.lock().unwrap();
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
    pub fn state(&self) -> PipelineState { self.cfg.state.lock().unwrap().clone() }
    fn apply_persistence_ceiling(&self, enabled: bool) -> Option<PipelineState> {
        if enabled { return None; }
        let _gate = self.cfg.commit_gate.lock().unwrap();
        let mut current = self.cfg.state.lock().unwrap();
        if !current.running || !self.cfg.persist.swap(false, Ordering::SeqCst) { return None; }
        if let Some(writer) = &self.cfg.audio_writer { writer.finalize(); }
        close_history_session(&self.cfg);
        let effective = current.effective.as_mut().expect("running session has effective settings");
        effective.save_history = false;
        effective.keep_audio = false;
        Some(current.clone())
    }

    fn apply_live_settings(&self, settings: &Settings, translation_settings: &TranslationSettings, translation: Option<LiveTranslation>) -> Option<PipelineState> {
        let mut current = self.cfg.state.lock().unwrap();
        if !current.running { return None; }
        if self.cfg.streaming.is_none() {
            *self.cfg.shared.segmenter.write().unwrap() = segmenter_config(&settings.audio);
        } else {
            self.cfg.shared.segmenter.write().unwrap().threshold = settings.audio.threshold;
        }
        self.cfg.shared.auto_segment.store(settings.audio.auto_segment, Ordering::SeqCst);
        let persists = self.cfg.persist.load(Ordering::SeqCst);
        let pending_audio = (capture_settings_changed(&self.audio, &settings.audio, self.cfg.streaming.is_some())
            || (persists && (self.keep_audio != settings.history.keep_audio
                || (self.keep_audio && self.audio.record_original_quality != settings.audio.record_original_quality)))).then_some(true);
        let pending_asr = (self.asr_key != asr_fingerprint(settings) || self.cfg.source_lang != settings.translation.source_language).then_some(true);
        let mut changed = (current.pending_audio, current.pending_asr) != (pending_audio, pending_asr);
        current.pending_audio = pending_audio;
        current.pending_asr = pending_asr;
        if let Some(translation) = translation {
            let effective = current.effective.as_mut().expect("running session has effective settings");
            let mut next = effective.clone();
            describe_translation(&mut next, translation_settings);
            *self.cfg.shared.translation.write().unwrap() = Arc::new(translation);
            changed |= next != *effective;
            *effective = next;
        }
        changed.then(|| current.clone())
    }
}
fn capture_settings_changed(active: &AudioSettings, saved: &AudioSettings, streaming: bool) -> bool {
    active.source != saved.source || active.auto_reconnect != saved.auto_reconnect || active.noise_suppression != saved.noise_suppression
        || active.auto_gain != saved.auto_gain
        || (streaming && (active.silence_ms, active.min_speech_ms, active.max_segment_ms, active.auto_segment) != (saved.silence_ms, saved.min_speech_ms, saved.max_segment_ms, saved.auto_segment))
        || match active.source {
            AudioSourceKind::Loopback | AudioSourceKind::Microphone => active.device_id != saved.device_id,
            AudioSourceKind::Mix => active.device_id != saved.device_id || active.mic_device_id != saved.mic_device_id
                || active.mic_gain != saved.mic_gain || active.echo_cancel != saved.echo_cancel,
            AudioSourceKind::Process => active.process_names != saved.process_names || active.exclude_processes != saved.exclude_processes,
        }
}
fn update_phase(cfg: &WorkerConfig, phase: PipelinePhase) {
    let next = {
        let mut current = cfg.state.lock().unwrap();
        if !current.running || current.session_id != Some(cfg.session_id) || current.phase == phase { return; }
        current.phase = phase;
        current.clone()
    };
    (cfg.sink)(PipelineEvent::State(next));
}
pub(crate) fn asr_language(source_lang: &str) -> Option<String> {
    match source_lang { "auto" => None, other => iso639_1(other).map(str::to_string) }
}
/// 重连得到的新采集源需要重新挂上原始采样录音器（原始质量录音）。
fn attach_raw_recorder(cfg: &WorkerConfig, source: &mut Box<dyn AudioSource + Send>) {
    if cfg.raw_recording && cfg.persist.load(Ordering::SeqCst) {
        if let Some(writer) = &cfg.audio_writer { source.set_raw_recorder(writer.clone()); }
    }
}
async fn join_capture(thread: Option<ThreadJoinHandle<()>>) {
    if let Some(thread) = thread { let _ = tokio::task::spawn_blocking(move || drop(thread.join())).await; }
}
fn ordered_state_sink(sink: EventSink, state: Arc<Mutex<PipelineState>>) -> EventSink {
    let publishing = Mutex::new(());
    Arc::new(move |event| {
        if let PipelineEvent::State(snapshot) = &event {
            let _publication = publishing.lock().unwrap();
            // Phase and hot settings can advance on different threads. Do not
            // let a late publisher overwrite a newer snapshot in the UI.
            let is_current = *state.lock().unwrap() == *snapshot;
            if is_current { sink(event); }
        } else {
            sink(event);
        }
    })
}
fn reconnect_backoff(attempt: u32) -> Duration {
    Duration::from_millis((RECONNECT_BASE_MS << attempt.saturating_sub(1).min(3)).min(RECONNECT_MAX_MS))
}
fn capture_loop(mut source: Box<dyn AudioSource + Send>, source_factory: SourceProvider, cfg: Arc<WorkerConfig>, control: CaptureControl, streaming: bool) {
    let halted = || control.stop.load(Ordering::SeqCst) || control.paused.load(Ordering::SeqCst);
    let mut current_config = cfg.shared.segmenter.read().unwrap().clone();
    let mut segmenter = (!streaming).then(|| Segmenter::new(current_config.clone()));
    let mut enhancer = AudioEnhancer::new(TARGET_SAMPLE_RATE, cfg.noise_suppression, cfg.auto_gain);
    let (mut last_level, mut reconnect_attempts) = (None::<Instant>, 0u32);
    loop {
        if halted() { source.stop(); break; }
        let failure = match source.next_chunk() {
            Ok(Some(chunk)) => {
                reconnect_attempts = 0;
                if chunk.is_empty() { continue; }
                if streaming {
                    if last_level.is_none_or(|t| t.elapsed() >= Duration::from_millis(100)) { last_level = Some(Instant::now()); (cfg.sink)(PipelineEvent::Level(rms(&chunk))); }
                    let mut enhanced = chunk;
                    enhancer.process(&mut enhanced);
                    control.record_dropped(control.queue.push(enhanced), &cfg.sink);
                    control.notify.notify_one();
                } else {
                    let latest = cfg.shared.segmenter.read().unwrap().clone();
                    if latest != current_config { current_config = latest; segmenter = Some(Segmenter::new(current_config.clone())); }
                    if let Some(segmenter) = segmenter.as_mut() {
                        for segment in segmenter.push(&chunk) {
                            let mut enhanced = segment;
                            enhancer.process(&mut enhanced);
                            control.record_dropped(control.queue.push(enhanced), &cfg.sink);
                            control.notify.notify_one();
                        }
                        if last_level.is_none_or(|t| t.elapsed() >= Duration::from_millis(100)) { last_level = Some(Instant::now()); (cfg.sink)(PipelineEvent::Level(segmenter.last_rms())); }
                    }
                }
                continue;
            }
            Ok(None) => None,
            Err(err) => Some(err.to_string()),
        };
        if halted() { source.stop(); break; }
        if !control.auto_reconnect {
            if let Some(message) = failure { (cfg.sink)(PipelineEvent::Error { phase: "音频".into(), message }); }
            break;
        }
        source.stop();
        let mut last_error = failure.unwrap_or_else(|| "音频源已断开".to_string());
        let mut reopened: Option<Box<dyn AudioSource + Send>> = None;
        while reconnect_attempts < RECONNECT_MAX_ATTEMPTS && !halted() {
            reconnect_attempts += 1;
            update_phase(&cfg, PipelinePhase::Reconnecting);
            let wake = Instant::now() + reconnect_backoff(reconnect_attempts);
            while Instant::now() < wake && !halted() { std::thread::sleep(Duration::from_millis(50).min(wake.saturating_duration_since(Instant::now()))); }
            if halted() { break; }
            match (source_factory)() {
                Ok(mut next) => { attach_raw_recorder(&cfg, &mut next); reopened = Some(next); break; }
                Err(err) => last_error = err.to_string(),
            }
        }
        match reopened {
            Some(next) => { source = next; if !control.paused.load(Ordering::SeqCst) { update_phase(&cfg, PipelinePhase::Listening); } }
            None => {
                if !halted() { (cfg.sink)(PipelineEvent::Error { phase: "音频".into(), message: format!("音频采集中断，重连 {RECONNECT_MAX_ATTEMPTS} 次后仍未恢复：{last_error}") }); }
                break;
            }
        }
    }
    if !control.paused.load(Ordering::SeqCst) { control.closed.store(true, Ordering::SeqCst); control.notify.notify_one(); }
}
async fn finish_translator(task: &mut TaskJoinHandle<()>) {
    if tokio::time::timeout(Duration::from_secs(1), &mut *task).await.is_err() {
        task.abort();
        let _ = (&mut *task).await;
    }
}
async fn translate_worker(ctx: WorkerContext, mut rx: mpsc::Receiver<RecognizedSegment>) {
    let mut state = TranslateSessionState::default();
    while let Some(segment) = rx.recv().await {
        if ctx.is_cancelled() { break; }
        worker::translate_and_persist(segment, &ctx, &mut state).await;
    }
}
/// 翻译任务与收尾：两个消费循环共用同一套启动/发送/排空/结束流程。
struct TranslatorWorker { tx: Option<mpsc::Sender<RecognizedSegment>>, task: TaskJoinHandle<()> }
impl TranslatorWorker {
    fn spawn(ctx: &WorkerContext) -> Self {
        let (tx, rx) = mpsc::channel(SEGMENT_QUEUE_CAPACITY);
        Self { tx: Some(tx), task: tokio::spawn(translate_worker(ctx.clone(), rx)) }
    }
    async fn send(&self, segment: RecognizedSegment) -> bool {
        match &self.tx { Some(tx) => tx.send(segment).await.is_ok(), None => false }
    }
    async fn drain(mut self, ctx: &WorkerContext, finalized: &AtomicBool) {
        self.tx = None;
        finish_translator(&mut self.task).await;
        finalize_session(&ctx.cfg, ctx.session_id, finalized);
    }
}
async fn consume_segments(control: CaptureControl, finalized: Arc<AtomicBool>, ctx: WorkerContext) {
    let worker = TranslatorWorker::spawn(&ctx);
    let mut session = AsrSessionState::default();
    let mut interim_id: u64 = 0;
    loop {
        if ctx.is_cancelled() { break; }
        if let Some(samples) = control.queue.pop() {
            for segment in worker::recognize_segment(samples, &ctx, &mut interim_id, &mut session).await {
                if !worker.send(segment).await { break; }
            }
            continue;
        }
        if control.closed.load(Ordering::SeqCst) { break; }
        control.notify.notified().await;
    }
    worker.drain(&ctx, &finalized).await;
}
fn streaming_detected_language(ctx: &WorkerContext, stream: &(dyn crate::providers::StreamingStream + Send)) -> Option<String> {
    if ctx.cfg.source_lang == "auto" { stream.detected_language() } else { Some(ctx.cfg.source_lang.clone()) }
}
fn throttle_ready_at() -> Instant { Instant::now().checked_sub(PARTIAL_THROTTLE).unwrap_or_else(Instant::now) }
fn should_hold_fragment(segment: &RecognizedSegment, max_segment_ms: u32) -> bool {
    segment.duration_ms < max_segment_ms && !segment_text::ends_sentence_punctuation(&segment.text)
}
fn merge_recognized_segments(mut first: RecognizedSegment, next: RecognizedSegment) -> RecognizedSegment {
    // 记录最后一段的 interimId：最终字幕事件据此一次收起所有已合并的待翻译占位。
    first.interim_id = next.interim_id;
    first.samples.extend(next.samples);
    first.text = segment_text::join_text(&first.text, &next.text);
    first.duration_ms = first.duration_ms.saturating_add(next.duration_ms);
    first.asr_ms = first.asr_ms.saturating_add(next.asr_ms);
    first.endpoint_wait_ms = first.endpoint_wait_ms.saturating_add(next.endpoint_wait_ms);
    first.detected_lang = first.detected_lang.or(next.detected_lang);
    first
}
/// 流式 partial 的推测翻译：防抖 ~350ms 后异步翻译，不阻塞识别循环；`generation` 变化（新 partial / 端点 / 取消）
/// 时丢弃过期结果，失败静默忽略，且不记录用量（最终字幕段走正式翻译与用量记录）。
#[allow(clippy::too_many_arguments)]
fn spawn_speculative_translation(ctx: &WorkerContext, generation: Arc<AtomicU64>, token: u64, text: String, interim_id: u64, ts_ms: i64, detected_lang: Option<String>, duration_ms: u32) {
    let translation = ctx.cfg.shared.translation.read().unwrap().clone();
    if !translation.speculative || translation.provider.is_none() { return; }
    let ctx = ctx.clone();
    tokio::spawn(async move {
        let stale = || ctx.is_cancelled() || generation.load(Ordering::SeqCst) != token
            || !Arc::ptr_eq(&translation, &ctx.cfg.shared.translation.read().unwrap());
        tokio::time::sleep(Duration::from_millis(SPECULATIVE_DEBOUNCE_MS)).await;
        if stale() { return; }
        let Some(provider) = &translation.provider else { return; };
        let request = TranslateRequest { text: text.clone(), source: ctx.cfg.source_lang.clone(), target: translation.target.clone(), context: Vec::new() };
        let Ok(output) = provider.translate(request).await else { return; };
        if stale() { return; }
        (ctx.cfg.sink)(PipelineEvent::Interim(InterimSubtitle {
            session_id: ctx.session_id, interim_id, ts_ms, original: text, detected_lang, duration_ms, translated: Some(output.text), target_lang: Some(translation.target.clone()),
        }));
    });
}
async fn consume_streaming(control: CaptureControl, finalized: Arc<AtomicBool>, ctx: WorkerContext, recognizer: Arc<dyn StreamingRecognizer>, stream_config: StreamConfig) {
    let worker = TranslatorWorker::spawn(&ctx);
    let mut stream = match recognizer.create_stream_with_config(&stream_config) {
        Ok(stream) => stream,
        Err(err) => { ctx.emit_error("识别", err.to_string()); worker.drain(&ctx, &finalized).await; return; }
    };
    let merge_max_ms = stream_config.max_segment_ms.saturating_add(FRAGMENT_MERGE_SLACK_MS);
    let mut held: Option<(RecognizedSegment, Instant)> = None;
    let (mut asr_state, mut pending) = (AsrSessionState::default(), Vec::<f32>::new());
    let mut interim_id = 0u64;
    let mut last_speech_at: Option<Instant> = None;
    let (mut last_spec_text, mut last_partial_at) = (String::new(), throttle_ready_at());
    let spec_generation = Arc::new(AtomicU64::new(0));
    'outer: loop {
        if ctx.is_cancelled() { break; }
        if let Some(chunk) = control.queue.pop() {
            pending.extend_from_slice(&chunk);
            while pending.len() >= STREAM_FEED_SAMPLES {
                let feed: Vec<f32> = pending.drain(..STREAM_FEED_SAMPLES).collect();
                let _guard = ctx.phase_guard(PhaseKind::Asr);
                if let Err(err) = stream.accept_samples(&feed) {
                    ctx.emit_error("识别", err.to_string());
                    let _ = stream.reset();
                    pending.clear(); last_spec_text.clear();
                    spec_generation.fetch_add(1, Ordering::SeqCst);
                    last_partial_at = throttle_ready_at();
                    last_speech_at = None;
                    break;
                }
                let threshold = ctx.cfg.shared.segmenter.read().unwrap().threshold;
                if rms(&feed) >= threshold { last_speech_at = Some(Instant::now()); }
                // 未自报端点等待的识别流：在增量解码前取样，避免把本次 partial 解码耗时计入延迟统计。
                let rms_endpoint_wait_ms = last_speech_at.map(|t| t.elapsed().as_millis().min(u32::MAX as u128) as u32).unwrap_or(0);
                match stream.partial() {
                    Ok(text) if !text.is_empty() && text != last_spec_text => {
                        last_spec_text = text.clone();
                        let token = spec_generation.fetch_add(1, Ordering::SeqCst) + 1;
                        let duration_ms = stream.segment_duration_ms();
                        let ts_ms = chrono::Utc::now().timestamp_millis() - i64::from(duration_ms);
                        let detected_lang = streaming_detected_language(&ctx, &*stream);
                        if ctx.cfg.shared.translation.read().unwrap().speculative {
                            spawn_speculative_translation(&ctx, spec_generation.clone(), token, text.clone(), interim_id + 1, ts_ms, detected_lang.clone(), duration_ms);
                        }
                        if last_partial_at.elapsed() >= PARTIAL_THROTTLE {
                            last_partial_at = Instant::now();
                            (ctx.cfg.sink)(PipelineEvent::Interim(InterimSubtitle {
                                session_id: ctx.session_id, interim_id: interim_id + 1, ts_ms, original: text,
                                detected_lang, duration_ms, translated: None, target_lang: None,
                            }));
                        }
                    }
                    Ok(_) => {}
                    Err(err) => ctx.emit_error("识别", err.to_string()),
                }
                if stream.is_endpoint() {
                    let started = Instant::now();
                    // 端点到达：作废所有在途推测翻译，避免过期 partial 译文在最终段之后出现。
                    spec_generation.fetch_add(1, Ordering::SeqCst);
                    last_spec_text.clear();
                    last_speech_at = None;
                    // 语言必须在收束（reset）前读取：reset 会清空流内的识别结果。
                    let detected_lang = streaming_detected_language(&ctx, &*stream);
                    // 端点等待：识别流自报尾随静音时长；否则取最后一个语音块到端点的等待。
                    let endpoint_wait_ms = stream.endpoint_wait_ms().unwrap_or(rms_endpoint_wait_ms);
                    let finished = match stream.finish_segment() { Ok(finished) => finished, Err(err) => { ctx.emit_error("识别", err.to_string()); FinishedSegment::default() } };
                    let finish_ms = started.elapsed().as_millis().min(u32::MAX as u128) as u32;
                    // 段音频由识别流切分并返回，时长与时间戳据此计算，避免与流内分段不同步。
                    let samples = finished.samples;
                    let duration_ms = (samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32;
                    let ts_ms = chrono::Utc::now().timestamp_millis() - i64::from(duration_ms);
                    // 流式识别的识别耗时 = 流式增量解码计算耗时（不含等待端点）。
                    let asr_ms = stream.take_decode_ms().max(finish_ms).max(1);
                    last_partial_at = throttle_ready_at();
                    let Some(text) = filter::filter_transcript(&finished.text, asr_state.last_accepted.as_deref()) else { continue; };
                    interim_id += 1;
                    asr_state.last_accepted = Some(text.clone());
                    {
                        let _gate = ctx.cfg.commit_gate.lock().unwrap();
                        if ctx.is_cancelled() { break 'outer; }
                        (ctx.cfg.sink)(PipelineEvent::Interim(InterimSubtitle {
                            session_id: ctx.session_id, interim_id, ts_ms, original: text.clone(), detected_lang: detected_lang.clone(), duration_ms, translated: None, target_lang: None,
                        }));
                    }
                    if ctx.is_cancelled() { break 'outer; }
                    let segment = RecognizedSegment { interim_id, ts_ms, text, detected_lang, duration_ms, samples, started, asr_ms, endpoint_wait_ms };
                    let mut outgoing = None;
                    if stream_config.auto_segment {
                        match held.take() {
                            Some((pending, _)) if pending.duration_ms.saturating_add(segment.duration_ms) <= merge_max_ms => {
                                let merged = merge_recognized_segments(pending, segment);
                                if segment_text::ends_sentence_punctuation(&merged.text) || merged.duration_ms >= merge_max_ms { outgoing = Some(merged); }
                                else { held = Some((merged, Instant::now())); }
                            }
                            Some((pending, _)) => {
                                if !worker.send(pending).await { break 'outer; }
                                if should_hold_fragment(&segment, stream_config.max_segment_ms) { held = Some((segment, Instant::now())); }
                                else { outgoing = Some(segment); }
                            }
                            None => {
                                if should_hold_fragment(&segment, stream_config.max_segment_ms) { held = Some((segment, Instant::now())); }
                                else { outgoing = Some(segment); }
                            }
                        }
                    } else { outgoing = Some(segment); }
                    if let Some(segment) = outgoing { if !worker.send(segment).await { break 'outer; } }
                }
            }
            if let Some((pending, since)) = held.as_ref() {
                let current_ms = stream.segment_duration_ms();
                let expired = current_ms == 0 && since.elapsed() >= FRAGMENT_HOLD;
                let too_long = current_ms > 0 && pending.duration_ms.saturating_add(current_ms) > merge_max_ms;
                if expired || too_long {
                    if let Some((segment, _)) = held.take() { if !worker.send(segment).await { break 'outer; } }
                }
            }
            continue;
        }
        if control.closed.load(Ordering::SeqCst) { break; }
        control.notify.notified().await;
    }
    if let Some((segment, _)) = held.take() { let _ = worker.send(segment).await; }
    worker.drain(&ctx, &finalized).await;
}
fn close_history_session(cfg: &WorkerConfig) {
    if let Err(err) = cfg.history.end_session(cfg.session_id) {
        if !matches!(err, AppError::NotFound(_)) { (cfg.sink)(PipelineEvent::Error { phase: "存储".into(), message: err.to_string() }); }
    }
}
fn finalize_session(cfg: &WorkerConfig, session_id: i64, finalized: &AtomicBool) {
    if finalized.swap(true, Ordering::SeqCst) { return; }
    let ended = {
        let _gate = cfg.commit_gate.lock().unwrap();
        if let Some(writer) = &cfg.audio_writer { writer.finalize(); }
        if cfg.persist.load(Ordering::SeqCst) { close_history_session(cfg); }
        let mut current = cfg.state.lock().unwrap();
        if current.session_id != Some(session_id) { return; }
        current.running = false;
        current.phase = PipelinePhase::Idle;
        current.pending_audio = None;
        current.pending_asr = None;
        current.clone()
    };
    (cfg.sink)(PipelineEvent::State(ended));
}
pub type AsrFactory = Arc<dyn Fn(&AsrSettings, &ProxySettings) -> AppResult<Arc<dyn AsrProvider>> + Send + Sync>;
pub type TranslateFactory = Arc<dyn Fn(&TranslationSettings, &ProxySettings, &Arc<TranslationCache>) -> AppResult<Arc<dyn TranslateProvider>> + Send + Sync>;
pub struct ProviderFactory { pub asr: AsrFactory, pub translate: TranslateFactory }
impl ProviderFactory {
    pub fn production() -> Self { Self { asr: Arc::new(providers::build_asr_provider), translate: Arc::new(providers::build_translate_provider) } }
}
pub type SourceFactory = Arc<dyn Fn(&AudioSettings) -> AppResult<Box<dyn AudioSource + Send>> + Send + Sync>;
fn hash_text(text: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}
/// ASR 构建指纹：提供商类型、模型路径 + 文件大小/修改时间、Sherpa 目录/线程数、OpenAI 地址/模型/Key 哈希、Whisper GPU 开关（Vulkan）与代理。
fn asr_fingerprint(settings: &Settings) -> String {
    let proxy = format!("{:?}|{}", settings.proxy.mode, settings.proxy.url);
    match settings.asr.provider {
        AsrProviderKind::WhisperLocal => {
            let path = providers::expand_tilde(&settings.asr.local.model_path);
            let (size, mtime) = std::fs::metadata(&path).ok().map(|meta| {
                let mtime = meta.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map(|duration| duration.as_nanos()).unwrap_or(0);
                (meta.len(), mtime)
            }).unwrap_or((0, 0));
            format!("whisper_local|{}|{size}|{mtime}|{}|{}", settings.asr.local.model_path, settings.asr.local.use_gpu, settings.asr.local.num_threads)
        }
        AsrProviderKind::OpenAi => format!("openai|{}|{}|{}|{proxy}", settings.asr.openai.base_url, settings.asr.openai.model, hash_text(&settings.asr.openai.api_key)),
        AsrProviderKind::Sherpa => format!("sherpa|{}|{}|{}|{}|{}|{}", settings.asr.sherpa.model_dir, settings.asr.sherpa.num_threads, settings.audio.silence_ms, settings.audio.min_speech_ms, settings.audio.max_segment_ms, settings.audio.auto_segment),
        AsrProviderKind::TinyAsr => format!("tinyasr|{}|{}|{}|{}|{}|{}", settings.asr.tinyasr.model_dir, settings.asr.tinyasr.num_threads, settings.audio.silence_ms, settings.audio.min_speech_ms, settings.audio.max_segment_ms, settings.audio.auto_segment),
    }
}
/// 翻译器构建指纹：翻译设置与代理的 JSON 哈希（包含服务商/凭据/目标语言变化）。
fn translator_fingerprint(translation: &TranslationSettings, proxy: &ProxySettings) -> String {
    let payload = serde_json::to_string(&(translation, proxy)).unwrap_or_default();
    hash_text(&payload)
}
#[allow(type_alias_bounds)]
type ProviderCache<T: ?Sized> = Arc<Mutex<Option<(String, Arc<T>)>>>;
/// 按指纹复用缓存中的提供者：设置未变直接返回，变化时重建并写回。
fn cached_from<T: ?Sized>(slot: &ProviderCache<T>, key: String, build: impl FnOnce() -> AppResult<Arc<T>>) -> AppResult<Arc<T>> {
    let mut guard = slot.lock().unwrap();
    if let Some((cached_key, provider)) = guard.as_ref() {
        if *cached_key == key { return Ok(provider.clone()); }
    }
    let provider = build()?;
    *guard = Some((key, provider.clone()));
    Ok(provider)
}
fn live_translation_settings<'a>(stored: &'a TranslationSettings, options: &LiveSessionOptions) -> Cow<'a, TranslationSettings> {
    if options.translation_enabled.is_none() && options.target_language.is_none() { return Cow::Borrowed(stored); }
    let mut translation = stored.clone();
    if let Some(enabled) = options.translation_enabled { translation.enabled = enabled; }
    if let Some(target) = &options.target_language { translation.target_language.clone_from(target); }
    Cow::Owned(translation)
}
fn describe_translation(effective: &mut LiveSessionConfig, settings: &TranslationSettings) {
    effective.target_language.clone_from(&settings.target_language);
    effective.translation_provider = settings.enabled.then_some(settings.provider);
}
fn retryable_live_row(segment: &SubtitleSegment) -> bool {
    !segment.edited && !segment.translation_skipped && segment.translated.is_none() && !segment.original.trim().is_empty()
}

pub struct PipelineService {
    history: Arc<SqliteHistoryStore>, sink: EventSink, providers: ProviderFactory, sources: SourceFactory, state: Arc<Mutex<PipelineState>>,
    pipeline: Mutex<Option<Arc<Pipeline>>>, translation_cache: Arc<TranslationCache>,
    lifecycle: tokio::sync::Mutex<()>, history_enabled: Mutex<bool>, next_private_session: AtomicI64,
    asr_cache: ProviderCache<dyn AsrProvider>, translator_cache: ProviderCache<dyn TranslateProvider>, retranslate_cancel: Mutex<HashMap<i64, Arc<AtomicBool>>>,
    /// 会话音频目录；`None` 时使用 `paths::audio_dir()`（测试可注入临时目录）。
    audio_dir: Option<std::path::PathBuf>,
}
struct RetranslateGuard<'a> { slot: &'a Mutex<HashMap<i64, Arc<AtomicBool>>>, session_id: i64 }
impl Drop for RetranslateGuard<'_> {
    fn drop(&mut self) { self.slot.lock().unwrap().remove(&self.session_id); }
}
impl PipelineService {
    pub fn new(history: Arc<SqliteHistoryStore>, sink: EventSink, providers: ProviderFactory, sources: SourceFactory, translation_cache: Arc<TranslationCache>) -> Self {
        let state = Arc::new(Mutex::new(PipelineState::idle()));
        let sink = ordered_state_sink(sink, state.clone());
        Self {
            history, sink, providers, sources, state, pipeline: Mutex::new(None), translation_cache,
            lifecycle: tokio::sync::Mutex::new(()), history_enabled: Mutex::new(true), next_private_session: AtomicI64::new(-1),
            asr_cache: Arc::new(Mutex::new(None)), translator_cache: Arc::new(Mutex::new(None)), retranslate_cancel: Mutex::new(HashMap::new()), audio_dir: None,
        }
    }
    /// 指定会话音频目录（默认 `paths::audio_dir()`）。
    #[cfg(test)]
    pub fn with_audio_dir(mut self, dir: std::path::PathBuf) -> Self { self.audio_dir = Some(dir); self }
    pub fn state(&self) -> PipelineState { self.state.lock().unwrap().clone() }
    fn cached_asr(&self, settings: &Settings) -> AppResult<Arc<dyn AsrProvider>> {
        self.asr_for(settings, asr_fingerprint(settings))
    }
    fn asr_for(&self, settings: &Settings, key: String) -> AppResult<Arc<dyn AsrProvider>> {
        cached_from(&self.asr_cache, key, || (self.providers.asr)(&settings.asr, &settings.proxy))
    }
    fn cached_translator(&self, settings: &Settings) -> AppResult<Arc<dyn TranslateProvider>> {
        self.translator_for(&settings.translation, &settings.proxy)
    }
    fn translator_for(&self, settings: &TranslationSettings, proxy: &ProxySettings) -> AppResult<Arc<dyn TranslateProvider>> {
        cached_from(&self.translator_cache, translator_fingerprint(settings, proxy), || (self.providers.translate)(settings, proxy, &self.translation_cache))
    }
    fn live_translation(&self, settings: &TranslationSettings, proxy: &ProxySettings) -> AppResult<LiveTranslation> {
        let provider = settings.enabled.then(|| self.translator_for(settings, proxy)).transpose()?;
        let secondary = settings.bidirectional.then(|| settings.secondary_target_language.clone());
        Ok(LiveTranslation { provider, target: settings.target_language.clone(), secondary, speculative: settings.enabled && settings.speculative_translation })
    }
    pub async fn start(&self, settings: &Settings, resume: bool, options: Option<LiveSessionOptions>) -> AppResult<PipelineState> {
        let _lifecycle = self.lifecycle.lock().await;
        if self.state.lock().unwrap().running { return Err(AppError::Validation("已有翻译会话正在运行".into())); }
        let options = options.unwrap_or_default();
        if let Some(target) = &options.target_language {
            if !is_valid_target_language(target) { return Err(AppError::Validation(format!("不支持的目标语言：{target}"))); }
        }
        let translation = live_translation_settings(&settings.translation, &options);
        let asr_key = asr_fingerprint(settings);
        let asr = self.asr_for(settings, asr_key.clone())?;
        {
            let asr = asr.clone();
            tokio::task::spawn_blocking(move || asr.prepare()).await.map_err(|err| AppError::Io(format!("识别模型预加载任务异常终止：{err}")))??;
        }
        let streaming = asr.streaming();
        let live_translation = self.live_translation(&translation, &settings.proxy)?;
        let mut source = (self.sources)(&settings.audio)?;
        // A history preference may have changed while ASR was preparing. Once
        // revoked for a running session, saving cannot be re-enabled mid-run.
        let history_enabled = self.history_enabled.lock().unwrap();
        let persist = *history_enabled && settings.history.enabled && options.save_history.unwrap_or(true);
        let session_id = if !persist { self.next_private_session.fetch_sub(1, Ordering::Relaxed) } else {
            let created = if resume {
                match self.history.last_open_session() {
                    Ok(Some(summary)) => Ok(summary.id),
                    Ok(None) => self.history.create_session(&translation.source_language, &translation.target_language),
                    Err(err) => Err(err),
                }
            } else {
                self.history.end_stale_sessions().and_then(|_| self.history.create_session(&translation.source_language, &translation.target_language))
            };
            match created { Ok(id) => id, Err(err) => { source.stop(); return Err(err); } }
        };
        let mut raw_recording = false;
        let audio_writer = if persist && settings.history.keep_audio {
            let original_quality = settings.audio.record_original_quality && source.supports_raw_recording();
            if settings.audio.record_original_quality && !source.supports_raw_recording() {
                log::info!("当前音频来源不支持原始质量录音，将保存 16 kHz 录音");
            }
            let sample_rate = if original_quality { source.native_sample_rate().max(1) } else { TARGET_SAMPLE_RATE };
            let audio_dir = self.audio_dir.clone().unwrap_or_else(crate::paths::audio_dir);
            match SessionAudioWriter::create_in(&audio_dir, session_id, sample_rate) {
                Ok(writer) => {
                    let writer = Arc::new(writer);
                    if original_quality { source.set_raw_recorder(writer.clone()); raw_recording = true; }
                    Some(writer)
                }
                Err(err) => { log::warn!("创建会话音频文件失败：{err}"); None }
            }
        } else { None };
        let mut effective = LiveSessionConfig {
            asr_provider: settings.asr.provider, translation_provider: None,
            target_language: String::new(), save_history: persist, keep_audio: audio_writer.is_some(),
        };
        describe_translation(&mut effective, &translation);
        let shared = Arc::new(SharedConfig {
            segmenter: RwLock::new(segmenter_config(&settings.audio)),
            auto_segment: AtomicBool::new(settings.audio.auto_segment),
            translation: RwLock::new(Arc::new(live_translation)),
        });
        let cfg = Arc::new(WorkerConfig {
            asr, streaming, history: self.history.clone(), sink: self.sink.clone(), state: self.state.clone(), shared,
            source_lang: translation.source_language.clone(), persist: AtomicBool::new(persist), commit_gate: Mutex::new(()),
            session_id, audio_writer, raw_recording, noise_suppression: settings.audio.noise_suppression, auto_gain: settings.audio.auto_gain,
        });
        let audio = Arc::new(settings.audio.clone());
        let pipeline = Arc::new(Pipeline { cfg: cfg.clone(), options, running: Mutex::new(None), audio: audio.clone(), asr_key, keep_audio: settings.history.keep_audio });
        let sources = self.sources.clone();
        let source_factory: SourceProvider = Arc::new(move || (sources)(&audio));
        let started = pipeline.start(source, source_factory, settings.audio.auto_reconnect, effective).inspect_err(|_| {
            if persist { close_history_session(&cfg); }
            if let Some(writer) = &cfg.audio_writer { writer.finalize(); }
        })?;
        *self.pipeline.lock().unwrap() = Some(pipeline);
        drop(history_enabled);
        Ok(started)
    }
    pub async fn pause(&self) -> AppResult<PipelineState> {
        let _lifecycle = self.lifecycle.lock().await;
        let pipeline = self.pipeline.lock().unwrap().clone();
        if let Some(pipeline) = pipeline { pipeline.pause().await?; }
        Ok(self.state())
    }
    pub async fn resume(&self) -> AppResult<PipelineState> {
        let _lifecycle = self.lifecycle.lock().await;
        let pipeline = self.pipeline.lock().unwrap().clone();
        if let Some(pipeline) = pipeline { pipeline.resume().await?; }
        Ok(self.state())
    }
    pub async fn stop(&self) -> AppResult<PipelineState> {
        let _lifecycle = self.lifecycle.lock().await;
        let pipeline = self.pipeline.lock().unwrap().clone();
        if let Some(pipeline) = pipeline { pipeline.stop().await?; }
        Ok(self.state())
    }
    pub fn apply_settings(&self, settings: &Settings) -> AppResult<()> {
        let mut history_enabled = self.history_enabled.lock().unwrap();
        *history_enabled = settings.history.enabled;
        let Some(pipeline) = self.pipeline.lock().unwrap().clone() else { return Ok(()); };
        let privacy_update = pipeline.apply_persistence_ceiling(*history_enabled);
        let (live_update, result) = if pipeline.state().running {
            let settings_translation = live_translation_settings(&settings.translation, &pipeline.options);
            match self.live_translation(&settings_translation, &settings.proxy) {
                Ok(translation) => (pipeline.apply_live_settings(settings, &settings_translation, Some(translation)), Ok(())),
                Err(err) => (pipeline.apply_live_settings(settings, &settings_translation, None), Err(err)),
            }
        } else { (None, Ok(())) };
        drop(history_enabled);
        if let Some(state) = live_update.or(privacy_update) { (self.sink)(PipelineEvent::State(state)); }
        result
    }
    /// Retry using the running or most recently ended session's provider and plan.
    pub async fn retry_live_segments(&self, session_id: i64, segment_ids: Option<Vec<i64>>, segments: Option<Vec<SubtitleSegment>>) -> AppResult<Vec<SubtitleSegment>> {
        let pipeline = self.pipeline.lock().unwrap().as_ref().filter(|run| run.cfg.session_id == session_id).cloned()
            .ok_or_else(|| AppError::NotFound(format!("实时会话不存在：{session_id}")))?;
        let translation = pipeline.cfg.shared.translation.read().unwrap().clone();
        let provider = translation.provider.as_ref().ok_or_else(|| AppError::Validation("该会话未开启翻译".into()))?;
        let persist = pipeline.cfg.persist.load(Ordering::SeqCst);
        let mut candidates = if persist {
            if !*self.history_enabled.lock().unwrap() { return Err(AppError::Validation("已关闭历史记录，无法将重试结果写入历史".into())); }
            if segments.is_some() { return Err(AppError::Validation("保存的会话只能按字幕编号重试".into())); }
            match segment_ids {
                None => self.history.failed_segments(session_id)?,
                Some(ids) => {
                    let mut seen = std::collections::HashSet::new();
                    ids.into_iter().filter(|id| seen.insert(*id)).map(|id| self.history.segment(id)).collect::<AppResult<_>>()?
                }
            }
        } else {
            const MAX_RETAINED_LIVE_ROWS: usize = 1000;
            let rows = segments.ok_or_else(|| AppError::Validation("请提供保留在内存中的字幕".into()))?;
            let mut seen = std::collections::HashSet::new();
            if segment_ids.is_some() || rows.len() > MAX_RETAINED_LIVE_ROWS || rows.iter().any(|row| {
                row.session_id != session_id || !seen.insert(row.id) || !retryable_live_row(row)
            }) {
                return Err(AppError::Validation("内存字幕不属于该会话或不可重试".into()));
            }
            rows
        };
        if persist { candidates.retain(|row| row.session_id == session_id && retryable_live_row(row)); }
        let plan = translation.plan();
        let mut updated = Vec::new();
        for mut row in candidates {
            if persist && (!*self.history_enabled.lock().unwrap() || !pipeline.cfg.persist.load(Ordering::SeqCst)) { break; }
            let context: Vec<String> = if persist {
                self.history.previous_segments(session_id, row.id, 2)?.iter()
                    .filter_map(|item| item.translated.as_deref().map(|text| context_line(&item.original, text))).collect()
            } else { Vec::new() };
            let outcome = worker::execute_translation(provider, &row.original, &pipeline.cfg.source_lang, row.detected_lang.as_deref(), &plan, &context).await;
            let mapped = worker::map_outcome(outcome, row.translated_secondary.take(), true,
                |err| log::warn!("重试直播字幕次要目标失败：{err}"));
            let text = match mapped.primary {
                Ok(text) if !text.trim().is_empty() => text,
                Ok(_) => continue,
                Err(err) => { log::warn!("重试直播字幕失败：{err}"); continue; }
            };
            row.translated = Some(text);
            row.translated_secondary = mapped.secondary;
            row.target_lang = Some(plan.primary.clone());
            row.translate_ms = mapped.translate_ms;
            if persist {
                let history_enabled = self.history_enabled.lock().unwrap();
                let _gate = pipeline.cfg.commit_gate.lock().unwrap();
                if !*history_enabled || !pipeline.cfg.persist.load(Ordering::SeqCst) { break; }
                if !self.history.update_failed_live_translation(&row)? { continue; }
            }
            updated.push(row);
        }
        Ok(updated)
    }
    /// 重译请求的公共准备：上下文、翻译计划、执行与结果映射。
    async fn retranslate_translation(&self, session_id: i64, segment: &SubtitleSegment, settings: &Settings, translator: &Arc<dyn TranslateProvider>) -> AppResult<(worker::MappedOutcome, String)> {
        let prior = self.history.previous_segments(session_id, segment.id, 2)?;
        let context: Vec<String> = prior.iter().filter_map(|item| item.translated.as_deref().map(|translated| context_line(&item.original, translated))).collect();
        let plan = worker::plan_translation(&settings.translation.target_language, settings.translation.bidirectional.then_some(settings.translation.secondary_target_language.as_str()));
        let outcome = worker::execute_translation(translator, &segment.original, &settings.translation.source_language, segment.detected_lang.as_deref(), &plan, &context).await;
        let mapped = worker::map_outcome(outcome, segment.translated_secondary.clone(), !settings.translation.bidirectional,
            |err| log::warn!("重译第 {} 段次要目标失败：{err}", segment.id));
        Ok((mapped, plan.primary))
    }
    /// 按当前设置重译单段：次目标、额外目标与实时管线一致。
    pub async fn retranslate_segment(&self, segment_id: i64, settings: &Settings) -> AppResult<SubtitleSegment> {
        if !settings.translation.enabled { return Err(AppError::Validation("翻译功能已关闭，无法重译".into())); }
        let mut segment = self.history.segment(segment_id)?;
        let translator = self.cached_translator(settings)?;
        let (mapped, primary_target) = self.retranslate_translation(segment.session_id, &segment, settings, &translator).await?;
        let primary = mapped.primary?;
        self.history.update_segment_translation_full(segment_id, Some(&primary), mapped.secondary.as_deref())?;
        segment.translated = Some(primary);
        segment.translated_secondary = mapped.secondary;
        segment.translation_skipped = false;
        segment.target_lang = Some(primary_target);
        Ok(segment)
    }
    /// 批量重译：跳过手工编辑段（除非 `force`），段间检查取消标记；返回成功更新的段数。
    pub async fn retranslate_segments(&self, session_id: i64, segment_ids: Option<Vec<i64>>, only_failed: bool, force: bool, settings: &Settings) -> AppResult<u32> {
        if !settings.translation.enabled { return Err(AppError::Validation("翻译功能已关闭，无法重译".into())); }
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
        let candidates: Vec<SubtitleSegment> = segments.into_iter().filter(|segment| force || !segment.edited).filter(|segment| !only_failed || segment.translated.is_none() || segment.translation_skipped).collect();
        let total = candidates.len() as u32;
        let translator = self.cached_translator(settings)?;
        (self.sink)(PipelineEvent::RetranslateProgress { session_id, done: 0, total });
        let mut updated = 0u32;
        for (index, segment) in candidates.iter().enumerate() {
            let done = index as u32 + 1;
            if cancel.load(Ordering::SeqCst) { break; }
            if segment.original.trim().is_empty() {
                (self.sink)(PipelineEvent::RetranslateProgress { session_id, done, total });
                continue;
            }
            let (mapped, _) = self.retranslate_translation(session_id, segment, settings, &translator).await?;
            match mapped.primary {
                Ok(primary) => match self.history.update_segment_translation_full(segment.id, Some(&primary), mapped.secondary.as_deref()) {
                    Ok(()) => updated += 1,
                    Err(err) => log::warn!("重译第 {} 段写库失败：{err}", segment.id),
                },
                Err(err) => log::warn!("重译第 {} 段失败：{err}", segment.id),
            }
            (self.sink)(PipelineEvent::RetranslateProgress { session_id, done, total });
        }
        Ok(updated)
    }
    /// 取消正在进行的批量重译；没有进行中的重译时返回 false。
    pub fn cancel_retranslate(&self, session_id: i64) -> bool {
        match self.retranslate_cancel.lock().unwrap().get(&session_id) { Some(flag) => { flag.store(true, Ordering::SeqCst); true } None => false }
    }
    pub async fn retranslate_session(&self, session_id: i64, only_failed: bool, settings: &Settings) -> AppResult<u32> { self.retranslate_segments(session_id, None, only_failed, false, settings).await }
    pub async fn test_asr(&self, settings: &Settings) -> AppResult<AsrOutput> {
        let asr = self.cached_asr(settings)?;
        let (samples, rate) = decode_wav_mono(providers::TEST_SPEECH_WAV)?;
        let samples = if rate == TARGET_SAMPLE_RATE { samples } else { resample(&samples, rate, TARGET_SAMPLE_RATE) };
        asr.transcribe(asr_input(settings, &samples, None)).await
    }
    /// 音频采集测试：采样至多约 3 秒，统计电平与人声时长；有声音时调用识别服务。
    pub async fn test_audio_capture(&self, settings: &Settings) -> AppResult<AudioCaptureTestResult> {
        let mut source = (self.sources)(&settings.audio)?;
        let threshold = settings.audio.threshold;
        let samples = tokio::task::spawn_blocking(move || -> AppResult<Vec<f32>> {
            let started = Instant::now();
            let mut samples: Vec<f32> = Vec::new();
            // 采集端每次回调的块大小因平台而异（约 10ms–100ms），按样本数与墙钟双上限收敛。
            for _ in 0..600 {
                if samples.len() >= CAPTURE_TEST_SAMPLES || started.elapsed() >= Duration::from_secs(5) { break; }
                match source.next_chunk() {
                    Ok(Some(chunk)) => samples.extend_from_slice(&chunk), Ok(None) => break, Err(err) => { source.stop(); return Err(err); }
                }
            }
            source.stop();
            Ok(samples)
        }).await.map_err(|err| AppError::Io(format!("音频采集测试任务异常终止：{err}")))??;
        let overall_rms = rms(&samples);
        let peak = samples.iter().fold(0.0f32, |acc, &sample| acc.max(sample.abs()));
        let voiced_ms = samples.chunks_exact(TARGET_SAMPLE_RATE as usize / 100).filter(|window| rms(window) >= threshold).count() as u32 * 10;
        let duration_ms = (samples.len() as u64 * 1000 / TARGET_SAMPLE_RATE as u64).min(u32::MAX as u64) as u32;
        let base = AudioCaptureTestResult { text: String::new(), detected_language: None, rms: overall_rms, peak, threshold, voiced_ms, duration_ms };
        if samples.is_empty() || peak < 1e-5 { return Ok(base); }
        let mut enhanced = samples;
        AudioEnhancer::new(TARGET_SAMPLE_RATE, settings.audio.noise_suppression, settings.audio.auto_gain).process(&mut enhanced);
        let output = self.cached_asr(settings)?.transcribe(asr_input(settings, &enhanced, None)).await?;
        Ok(AudioCaptureTestResult { text: output.text.trim().to_string(), detected_language: output.detected_language, ..base })
    }
    async fn translate_text(&self, settings: &Settings, text: String, context: Vec<String>) -> AppResult<TranslateOutput> {
        let request = TranslateRequest { text, source: settings.translation.source_language.clone(), target: settings.translation.target_language.clone(), context };
        self.cached_translator(settings)?.translate(request).await
    }
    pub async fn test_translation(&self, settings: &Settings, text: &str) -> AppResult<TranslateOutput> { self.translate_text(settings, text.to_string(), Vec::new()).await }
    /// 离线媒体导入：解码 → 分段 → 识别 → 翻译 → 写入指定会话（会话由命令层预先创建并命名）。
    /// 取消时保留已识别段并结束会话；解码失败或无任何识别结果返回编码错误。
    pub async fn import_media(&self, task_id: String, session_id: i64, path: std::path::PathBuf, settings: Settings, cancel: Arc<AtomicBool>, progress: Arc<dyn Fn(crate::domain::stats::MediaProgressPayload) + Send + Sync>) -> AppResult<i64> {
        let emit = |stage: &str, done: u32, total: u32, finished: bool| {
            progress(crate::domain::stats::MediaProgressPayload { task_id: task_id.clone(), stage: stage.to_string(), done, total, finished });
        };
        emit("decode", 0, 1, false);
        let decoded = match tokio::task::spawn_blocking(move || crate::media_import::decode_media(&path)).await {
            Ok(result) => result,
            Err(err) => Err(AppError::Io(format!("媒体解码任务异常终止：{err}"))),
        };
        let decoded = match decoded {
            Ok(decoded) => decoded,
            Err(err) => { let _ = self.history.delete_session(session_id); emit("error", 0, 0, true); return Err(err); }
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
            Err(err) => { let _ = self.history.delete_session(session_id); emit("error", 0, total, true); return Err(err); }
        };
        let translator = if !settings.translation.enabled { None } else {
            match self.cached_translator(&settings) {
                Ok(translator) => Some(translator),
                Err(err) => { let _ = self.history.delete_session(session_id); emit("error", 0, total, true); return Err(err); }
            }
        };
        let mut last_accepted: Option<String> = None;
        let mut context_pairs: VecDeque<(String, Option<String>)> = VecDeque::new();
        let mut inserted = 0u32;
        let mut last_error: Option<AppError> = None;
        for (index, segment) in segments.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) { break; }
            emit("recognize", index as u32, total, false);
            let segment_started = Instant::now();
            let wav = crate::audio::pcm::encode_wav_mono(&segment.samples, TARGET_SAMPLE_RATE);
            let prompt = asr_prompt(&settings, last_accepted.as_deref());
            let asr_started = Instant::now();
            let output = match asr.transcribe(AsrInput { wav, language: asr_language(&settings.translation.source_language), prompt }).await {
                Ok(output) => output,
                Err(err) => { log::warn!("媒体导入第 {} 段识别失败：{err}", index + 1); last_error = Some(err); continue; }
            };
            let asr_ms = (asr_started.elapsed().as_millis().min(u32::MAX as u128) as u32).max(1);
            let text = output.text.trim().to_string();
            if text.is_empty() { continue; }
            if text.chars().count() >= 4 { last_accepted = Some(text.clone()); }
            let pieces = if settings.audio.auto_segment {
                segment_text::split_text_pieces(&text, segment.samples.len())
            } else {
                vec![segment_text::TextPiece { text: text.clone(), start_sample: 0, end_sample: segment.samples.len() }]
            };
            let sample_len = segment.samples.len().max(1);
            for piece in pieces {
                let piece_text = if piece.text.is_empty() { text.clone() } else { piece.text };
                let start_sample = piece.start_sample.min(segment.samples.len());
                let end_sample = piece.end_sample.min(segment.samples.len()).max(start_sample);
                let piece_samples = &segment.samples[start_sample..end_sample];
                let piece_duration_ms = ((piece_samples.len() as u64 * 1000) / u64::from(TARGET_SAMPLE_RATE)).max(1) as u32;
                let piece_start_ms = segment.start_ms + (start_sample as u64 * 1000 / u64::from(TARGET_SAMPLE_RATE)) as i64;
                let piece_asr_ms = ((u64::from(asr_ms) * piece_samples.len() as u64 / sample_len as u64).max(1)).min(u64::from(u32::MAX)) as u32;
                let context: Vec<String> = context_pairs.iter().filter_map(|(original, translated)| translated.as_deref().map(|translated| context_line(original, translated))).collect();
                let (mut translated, mut translated_secondary, mut target_lang, mut translate_ms) = (None, None, None, 0u32);
                let translation_skipped = translator.is_none();
                if let Some(translator) = &translator {
                    let plan = worker::plan_translation(&settings.translation.target_language, settings.translation.bidirectional.then_some(settings.translation.secondary_target_language.as_str()));
                    let outcome = worker::execute_translation(translator, &piece_text, &settings.translation.source_language, output.detected_language.as_deref(), &plan, &context).await;
                    let mapped = worker::map_outcome(outcome, None, false,
                        |err| log::warn!("媒体导入第 {} 段次要目标翻译失败：{err}", index + 1));
                    translate_ms = mapped.translate_ms;
                    target_lang = Some(plan.primary.clone());
                    match mapped.primary {
                        Ok(primary) => translated = Some(primary),
                        Err(err) => { log::warn!("媒体导入第 {} 段翻译失败：{err}", index + 1); last_error = Some(err); }
                    }
                    translated_secondary = mapped.secondary;
                }
                let latency_ms = segment_started.elapsed().as_millis().min(u32::MAX as u128) as u32;
                let new_segment = crate::domain::subtitle::NewSegment {
                    ts_ms: piece_start_ms, original: &piece_text, translated: translated.as_deref(), translated_secondary: translated_secondary.as_deref(),
                    detected_lang: output.detected_language.as_deref(), target_lang: target_lang.as_deref(), duration_ms: piece_duration_ms, latency_ms,
                    edited: false, translation_skipped: translation_skipped || (translator.is_some() && translated.is_none()), asr_ms: piece_asr_ms, translate_ms,
                };
                match self.history.add_segment(session_id, new_segment) {
                    Ok(_) => inserted += 1,
                    Err(err) => { log::warn!("媒体导入第 {} 段写库失败：{err}", index + 1); last_error = Some(err); }
                }
                if context_pairs.len() == 2 { context_pairs.pop_front(); }
                context_pairs.push_back((piece_text, translated));
            }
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
/// 构造识别输入：按设置生成简体提示与语言代码。
fn asr_prompt(settings: &Settings, previous: Option<&str>) -> Option<String> {
    // 仅明确源语言为简体中文时附加中文提示；auto 不附加，避免英文音频被提示词带偏成中文。
    let simplified = settings.translation.source_language == "zh-CN";
    worker::compose_asr_prompt(simplified, previous)
}
fn asr_input(settings: &Settings, samples: &[f32], previous: Option<&str>) -> AsrInput {
    AsrInput { wav: encode_wav_16k_mono(samples), language: asr_language(&settings.translation.source_language), prompt: asr_prompt(settings, previous) }
}

#[cfg(test)]
mod tests {
    use super::*; use crate::domain::subtitle::NewSegment; use async_trait::async_trait; use std::sync::atomic::AtomicUsize;
    fn tone(ms: u32) -> Vec<f32> { (0..(16 * ms)).map(|i| ((i as f32) * 0.17).sin() * 0.3).collect() }
    fn silence(ms: u32) -> Vec<f32> { vec![0.0; (16 * ms) as usize] }
    fn speech_chunks() -> Vec<Vec<f32>> { vec![silence(100), tone(300), silence(400)] }
    fn test_settings() -> Settings { let mut s = Settings::default(); s.audio.auto_reconnect = false; s.audio.silence_ms = 150; s.audio.min_speech_ms = 100; s.audio.max_segment_ms = 6000; s.history.enabled = true; s.history.keep_audio = false; s.translation.enabled = true; s }
    struct FakeSource { chunks: VecDeque<Vec<f32>>, stopped: Arc<AtomicBool> }
    impl AudioSource for FakeSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> { if self.stopped.load(Ordering::SeqCst) { return Ok(None); } Ok(self.chunks.pop_front()) }
        fn stop(&mut self) { self.stopped.store(true, Ordering::SeqCst); }
    }
    struct FakeAsr { text: String, detected: Option<String>, inputs: Mutex<Vec<AsrInput>>, prepared: AtomicUsize }
    impl FakeAsr { fn new(text: &str, detected: Option<&str>) -> Arc<Self> { Arc::new(Self { text: text.into(), detected: detected.map(str::to_string), inputs: Mutex::new(Vec::new()), prepared: AtomicUsize::new(0) }) } }
    #[async_trait] impl AsrProvider for FakeAsr {
        fn name(&self) -> &'static str { "fake_asr" }
        fn prepare(&self) -> AppResult<()> { self.prepared.fetch_add(1, Ordering::SeqCst); Ok(()) }
        async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> { self.inputs.lock().unwrap().push(input); Ok(AsrOutput { text: self.text.clone(), detected_language: self.detected.clone() }) }
    }
    #[derive(Default)]
    struct FakeTranslator { calls: Mutex<Vec<TranslateRequest>>, fail: bool, delay_ms: u64 }
    impl FakeTranslator {
        fn failing() -> Arc<Self> { Arc::new(Self { fail: true, ..Default::default() }) }
        fn slow(delay_ms: u64) -> Arc<Self> { Arc::new(Self { delay_ms, ..Default::default() }) } fn targets(&self) -> Vec<String> { self.calls.lock().unwrap().iter().map(|req| req.target.clone()).collect() }
    }
    #[async_trait] impl TranslateProvider for FakeTranslator {
        fn name(&self) -> &'static str { "fake_translate" }
        async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
            self.calls.lock().unwrap().push(req.clone()); if self.delay_ms > 0 { tokio::time::sleep(Duration::from_millis(self.delay_ms)).await; }
            if self.fail { return Err(AppError::Provider { provider: "fake_translate".into(), message: "translate failed".into(), retryable: false }); }
            Ok(TranslateOutput { text: format!("{}:{}", req.target, req.text), detected_source: Some("en".into()), provider: Some("fake_translate".into()), tokens_in: None, tokens_out: None })
        }
    }
    #[derive(Clone)] struct FakeStreamingAsr { script: Vec<(usize, &'static str)>, endpoint_at: usize, final_text: &'static str, decode_ms: u32, accept_delay_ms: u64 }
    struct FakeStream { cfg: FakeStreamingAsr, accepted: usize, samples: Vec<f32>, decode_ms: u32 }
    impl StreamingRecognizer for FakeStreamingAsr { fn create_stream(&self) -> AppResult<Box<dyn crate::providers::StreamingStream + Send>> { Ok(Box::new(FakeStream { cfg: self.clone(), accepted: 0, samples: Vec::new(), decode_ms: self.decode_ms })) } }
    impl crate::providers::StreamingStream for FakeStream {
        fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> { if self.cfg.accept_delay_ms > 0 { std::thread::sleep(Duration::from_millis(self.cfg.accept_delay_ms)); } self.accepted += samples.len(); self.samples.extend_from_slice(samples); Ok(()) } fn is_endpoint(&self) -> bool { self.accepted >= self.cfg.endpoint_at }
        fn partial(&mut self) -> AppResult<String> { Ok(self.cfg.script.iter().rev().find(|(t, _)| self.accepted >= *t).map(|(_, text)| text.to_string()).unwrap_or_default()) }
        fn finish_segment(&mut self) -> AppResult<FinishedSegment> { self.accepted = 0; Ok(FinishedSegment { text: self.cfg.final_text.to_string(), samples: std::mem::take(&mut self.samples) }) } fn reset(&mut self) -> AppResult<()> { self.accepted = 0; self.samples.clear(); Ok(()) }
        fn take_decode_ms(&mut self) -> u32 { std::mem::take(&mut self.decode_ms) }
        fn segment_duration_ms(&self) -> u32 { (self.samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32 }
    }
    #[async_trait] impl AsrProvider for FakeStreamingAsr {
        fn name(&self) -> &'static str { "fake_streaming" }
        async fn transcribe(&self, _: AsrInput) -> AppResult<AsrOutput> { Ok(AsrOutput { text: self.final_text.into(), detected_language: Some("en".into()) }) }
        fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> { Some(Arc::new(self.clone())) }
    }
    struct GatedSource { chunks: VecDeque<Vec<f32>>, sent: usize, events: Arc<Mutex<Vec<PipelineEvent>>> }
    impl AudioSource for GatedSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
            if self.sent == 3 { let deadline = Instant::now() + Duration::from_secs(5); while Instant::now() < deadline && !self.events.lock().unwrap().iter().any(|e| matches!(e, PipelineEvent::Interim(i) if i.translated.is_some())) { std::thread::sleep(Duration::from_millis(5)); } }
            self.sent += 1; Ok(self.chunks.pop_front())
        }
        fn stop(&mut self) {}
    }
    struct Harness { _dir: tempfile::TempDir, audio_dir: std::path::PathBuf, history: Arc<SqliteHistoryStore>, service: Arc<PipelineService>, events: Arc<Mutex<Vec<PipelineEvent>>>, builds: (Arc<AtomicUsize>, Arc<AtomicUsize>) }
    fn harness_full(asr: Arc<dyn AsrProvider>, translator: Arc<FakeTranslator>, sources: SourceFactory, events: Arc<Mutex<Vec<PipelineEvent>>>) -> Harness {
        let dir = tempfile::tempdir().unwrap(); let audio_dir = dir.path().join("audio");
        let history = Arc::new(SqliteHistoryStore::open(&dir.path().join("shio.db"), None).unwrap());
        let sink: EventSink = { let events = events.clone(); Arc::new(move |e| events.lock().unwrap().push(e)) };
        let builds = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let providers = ProviderFactory {
            asr: { let (b, a) = (builds.0.clone(), asr); Arc::new(move |_, _| { b.fetch_add(1, Ordering::SeqCst); Ok(a.clone()) }) },
            translate: { let (b, t) = (builds.1.clone(), translator); Arc::new(move |_, _, _| { b.fetch_add(1, Ordering::SeqCst); Ok(t.clone() as Arc<dyn TranslateProvider>) }) },
        };
        let service = Arc::new(PipelineService::new(history.clone(), sink, providers, sources, Arc::new(TranslationCache::new(16))).with_audio_dir(audio_dir.clone()));
        Harness { _dir: dir, audio_dir, history, service, events, builds }
    }
    fn harness_with(asr: Arc<dyn AsrProvider>, translator: Arc<FakeTranslator>, chunks: Vec<Vec<f32>>) -> Harness {
        let sources: SourceFactory = Arc::new(move |_| Ok(Box::new(FakeSource { chunks: chunks.clone().into(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>));
        harness_full(asr, translator, sources, Arc::new(Mutex::new(Vec::new())))
    }
    async fn wait_idle(service: &PipelineService) -> PipelineState { for _ in 0..400 { let state = service.state(); if !state.running { return state; } tokio::time::sleep(Duration::from_millis(10)).await; } panic!("管线未在超时内回到空闲状态：{:?}", service.state()); }
    async fn run_once(h: &Harness, settings: &Settings) { h.service.start(settings, false, None).await.unwrap(); wait_idle(&h.service).await; h.service.stop().await.unwrap(); }
    fn add_seg(h: &Harness, session: i64, ts_ms: i64, original: &str, translated: Option<&str>, skipped: bool) -> i64 { h.history.add_segment(session, NewSegment { ts_ms, original, translated, translated_secondary: None, detected_lang: Some("en"), target_lang: Some("zh-CN"), duration_ms: 500, latency_ms: 10, edited: false, translation_skipped: skipped, asr_ms: 0, translate_ms: 0 }).unwrap() }
    fn subtitles(events: &Arc<Mutex<Vec<PipelineEvent>>>) -> Vec<SubtitleSegment> { events.lock().unwrap().iter().filter_map(|e| match e { PipelineEvent::Subtitle { segment, .. } => Some(segment.clone()), _ => None }).collect() }
    fn any_event(events: &Arc<Mutex<Vec<PipelineEvent>>>, f: impl Fn(&PipelineEvent) -> bool) -> bool { events.lock().unwrap().iter().any(f) }
    fn session_id_of(h: &Harness) -> i64 { h.history.list_sessions().unwrap()[0].id }

    #[test] fn helpers_queue_plan_and_prompt() {
        let queue = SegmentQueue::new(2);
        assert_eq!((queue.push(vec![1.0]), queue.push(vec![2.0]), queue.push(vec![3.0])), (0, 0, 1));
        assert_eq!((queue.pop(), queue.pop(), queue.pop()), (Some(vec![2.0]), Some(vec![3.0]), None)); queue.push(vec![4.0]); queue.clear(); assert_eq!(queue.pop(), None);
        assert_eq!((context_line("hello", "你好"), asr_language("auto"), asr_language("en"), asr_language("zh-CN")), ("hello => 你好".to_string(), None, Some("en".into()), Some("zh".into())));
        assert_eq!((reconnect_backoff(1), reconnect_backoff(4), reconnect_backoff(10)), (Duration::from_millis(500), Duration::from_millis(3000), Duration::from_millis(3000)));
        let plan = worker::plan_translation("zh-CN", Some("ja"));
        assert_eq!((plan.primary.as_str(), plan.secondary.as_deref(), worker::plan_translation("zh-CN", Some("zh-cn")).secondary), ("zh-CN", Some("ja"), None));
        let prompt = worker::compose_asr_prompt(true, Some("上一句")).unwrap(); assert!(prompt.starts_with("以下是普通话的句子。上一句"));
        assert_eq!(worker::compose_asr_prompt(false, None), None);
        assert_eq!(worker::compose_asr_prompt(true, Some(&"a".repeat(700))).unwrap().chars().count(), 170);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn pipeline_end_to_end_events_concurrency_and_warm_cache() {
        let asr = FakeAsr::new(" hello world ", Some("en")); let translator = Arc::new(FakeTranslator::default()); let h = harness_with(asr.clone(), translator.clone(), speech_chunks()); let settings = test_settings();
        let started = h.service.start(&settings, false, None).await.unwrap(); assert!(started.running && started.session_id == Some(1)); assert_eq!(asr.prepared.load(Ordering::SeqCst), 1);
        assert!(matches!(h.service.start(&settings, false, None).await.unwrap_err(), AppError::Validation(m) if m.contains("已有翻译会话")));
        assert!(!wait_idle(&h.service).await.running); h.service.stop().await.unwrap(); assert!(!h.service.stop().await.unwrap().running);
        let sessions = h.history.list_sessions().unwrap(); assert_eq!(sessions.len(), 1); assert!(sessions[0].ended_at.is_some()); let seg = h.history.session_segments(sessions[0].id).unwrap().remove(0);
        assert_eq!((seg.original.as_str(), seg.translated.as_deref(), seg.target_lang.as_deref(), seg.detected_lang.as_deref()), ("hello world", Some("zh-CN:hello world"), Some("zh-CN"), Some("en"))); assert!(seg.duration_ms > 0 && seg.asr_ms > 0 && !seg.translation_skipped);
        assert!(any_event(&h.events, |e| matches!(e, PipelineEvent::Subtitle { segment, .. } if segment.original == "hello world" && segment.translated.as_deref() == Some("zh-CN:hello world"))));
        assert!(any_event(&h.events, |e| matches!(e, PipelineEvent::State(s) if s.running && s.phase == PipelinePhase::Listening)) && any_event(&h.events, |e| matches!(e, PipelineEvent::State(s) if !s.running)) && any_event(&h.events, |e| matches!(e, PipelineEvent::Interim(i) if i.original == "hello world")));
        assert_eq!(translator.targets(), vec!["zh-CN".to_string()]); { let inputs = asr.inputs.lock().unwrap(); assert_eq!(inputs.len(), 1); assert_eq!(inputs[0].language, None); assert!(!inputs[0].wav.is_empty()); }
        assert_eq!(h.service.test_translation(&settings, "hi").await.unwrap().text, "zh-CN:hi"); assert_eq!(h.service.test_asr(&settings).await.unwrap().text, " hello world "); h.service.apply_settings(&settings).unwrap(); assert!(!h.service.state().running);
        assert_eq!((h.builds.0.load(Ordering::SeqCst), h.builds.1.load(Ordering::SeqCst)), (1, 1)); run_once(&h, &settings).await; assert_eq!((h.builds.0.load(Ordering::SeqCst), h.builds.1.load(Ordering::SeqCst)), (1, 1));
        let mut changed = settings.clone(); changed.translation.target_language = "ja".into(); run_once(&h, &changed).await; assert_eq!((h.builds.0.load(Ordering::SeqCst), h.builds.1.load(Ordering::SeqCst)), (1, 2));
        changed.asr.local.model_path = "C:/models/another.bin".into(); run_once(&h, &changed).await; assert_eq!((h.builds.0.load(Ordering::SeqCst), h.builds.1.load(Ordering::SeqCst)), (2, 2));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn auto_segment_splits_non_streaming_text_at_punctuation() {
        let translator = Arc::new(FakeTranslator::default());
        let h = harness_with(FakeAsr::new("Hello, world. How are you?", Some("en")), translator.clone(), speech_chunks());
        let settings = test_settings();
        run_once(&h, &settings).await;
        let segments = subtitles(&h.events);
        assert_eq!(segments.iter().map(|s| s.original.as_str()).collect::<Vec<_>>(), vec!["Hello, world.", "How are you?"]);
        assert!(segments.iter().all(|s| s.duration_ms > 0 && s.asr_ms > 0 && s.translated.is_some()));
        assert!(segments[0].ts_ms <= segments[1].ts_ms);
        assert_eq!(translator.targets().len(), 2);
        // 关闭自动分段时整段作为一个字幕
        let mut off = settings.clone(); off.audio.auto_segment = false;
        let h2 = harness_with(FakeAsr::new("Hello, world. How are you?", Some("en")), Arc::new(FakeTranslator::default()), speech_chunks());
        run_once(&h2, &off).await;
        let whole = subtitles(&h2.events);
        assert_eq!(whole.len(), 1);
        assert_eq!(whole[0].original, "Hello, world. How are you?");
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn streaming_auto_segment_merges_clause_fragments() {
        struct FragmentStream { texts: VecDeque<&'static str>, accepted: usize, samples: Vec<f32> }
        struct FragmentAsr;
        impl StreamingRecognizer for FragmentAsr {
            fn create_stream(&self) -> AppResult<Box<dyn crate::providers::StreamingStream + Send>> {
                Ok(Box::new(FragmentStream { texts: ["Verification,", "Both runtime and formal", "are great tools."].into(), accepted: 0, samples: Vec::new() }))
            }
        }
        impl crate::providers::StreamingStream for FragmentStream {
            fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> { self.accepted += samples.len(); self.samples.extend_from_slice(samples); Ok(()) }
            fn partial(&mut self) -> AppResult<String> { Ok(String::new()) }
            fn is_endpoint(&self) -> bool { self.accepted >= 3_200 }
            fn finish_segment(&mut self) -> AppResult<FinishedSegment> {
                self.accepted = 0;
                Ok(FinishedSegment { text: self.texts.pop_front().unwrap_or("").to_string(), samples: std::mem::take(&mut self.samples) })
            }
            fn reset(&mut self) -> AppResult<()> { self.accepted = 0; self.samples.clear(); Ok(()) }
            fn detected_language(&self) -> Option<String> { Some("en".into()) }
            fn segment_duration_ms(&self) -> u32 { (self.samples.len() * 1000 / TARGET_SAMPLE_RATE as usize) as u32 }
        }
        #[async_trait] impl AsrProvider for FragmentAsr {
            fn name(&self) -> &'static str { "fragment_asr" }
            async fn transcribe(&self, _: AsrInput) -> AppResult<AsrOutput> { Ok(AsrOutput { text: String::new(), detected_language: Some("en".into()) }) }
            fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> { Some(Arc::new(FragmentAsr)) }
        }
        let translator = Arc::new(FakeTranslator::default());
        let h = harness_with(Arc::new(FragmentAsr), translator.clone(), vec![tone(100); 6]);
        let mut settings = test_settings(); settings.audio.auto_segment = true; settings.audio.noise_suppression = false; settings.audio.auto_gain = false;
        run_once(&h, &settings).await;
        let segments = subtitles(&h.events);
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].original, "Verification, Both runtime and formal are great tools.");
        let interim_ids: Vec<u64> = h.events.lock().unwrap().iter().filter_map(|e| match e { PipelineEvent::Interim(i) => Some(i.interim_id), _ => None }).collect();
        assert_eq!(interim_ids, vec![1, 2, 3]);
        assert!(any_event(&h.events, |e| matches!(e, PipelineEvent::Subtitle { interim_id, .. } if *interim_id == 3)));
        let calls = translator.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].text, "Verification, Both runtime and formal are great tools.");
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn import_media_auto_segment_splits_text_and_keeps_timeline() {
        let dir = tempfile::tempdir().unwrap(); let wav_path = dir.path().join("talk.wav"); let mut writer = hound::WavWriter::create(&wav_path, hound::WavSpec { channels: 1, sample_rate: 16_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int }).unwrap();
        let samples: Vec<f32> = [silence(100), tone(400), silence(500)].concat(); for sample in &samples { writer.write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).unwrap(); } writer.finalize().unwrap();
        let h = harness_with(FakeAsr::new("Hello, world. How are you?", Some("en")), Arc::new(FakeTranslator::default()), Vec::new());
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let inserted = h.service.import_media("task-auto".into(), session, wav_path, test_settings(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert_eq!(inserted, 2);
        let segments = h.history.session_segments(session).unwrap();
        assert_eq!(segments.iter().map(|s| s.original.as_str()).collect::<Vec<_>>(), vec!["Hello, world.", "How are you?"]);
        assert!(segments[0].ts_ms < segments[1].ts_ms);
        assert!(segments.iter().all(|s| s.duration_ms > 0 && s.asr_ms > 0 && s.translated.is_some()));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn privacy_mode_writes_nothing_to_history() {
        let translator = Arc::new(FakeTranslator::default()); let h = harness_with(FakeAsr::new("hello world", Some("en")), translator.clone(), speech_chunks()); let mut settings = test_settings(); settings.history.enabled = false;
        assert_eq!(h.service.start(&settings, false, None).await.unwrap().session_id, Some(-1)); assert!(!wait_idle(&h.service).await.running); h.service.stop().await.unwrap(); assert!(h.history.list_sessions().unwrap().is_empty());
        let s = subtitles(&h.events).into_iter().next().expect("隐私模式仍应发送字幕事件"); assert_eq!((s.session_id, s.translated.as_deref()), (-1, Some("zh-CN:hello world"))); assert!(s.id < 0);
        assert_eq!(translator.targets().len(), 1);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn live_overrides_keep_global_privacy_and_survive_resume() {
        use crate::domain::settings::TranslationProviderKind::DeepL;
        use crate::domain::subtitle::LiveSessionOptions;
        let sources: SourceFactory = Arc::new(|_| Ok(Box::new(SlowSource { stop: Arc::new(AtomicBool::new(false)) })));
        let h = harness_full(FakeAsr::new("unused", None), Arc::new(FakeTranslator::default()), sources, Arc::new(Mutex::new(Vec::new())));
        let mut settings = test_settings();
        settings.history.enabled = false;
        settings.history.keep_audio = true;
        settings.asr.provider = AsrProviderKind::Sherpa;
        settings.translation.provider = DeepL;
        settings.translation.llm.api_key = "secret-source-value".into();
        let options: LiveSessionOptions = serde_json::from_value(serde_json::json!({"translationEnabled":true,"targetLanguage":"ja","saveHistory":true})).unwrap();
        let started = h.service.start(&settings, false, Some(options)).await.unwrap();
        let id = started.session_id.unwrap();
        let effective = started.effective.unwrap();
        assert!(id < 0);
        assert_eq!(effective.asr_provider, AsrProviderKind::Sherpa);
        assert_eq!(effective.translation_provider, Some(DeepL));
        assert_eq!(effective.target_language, "ja");
        assert!(!effective.save_history && !effective.keep_audio);
        assert_eq!(settings.translation.target_language, "zh-CN");
        assert!(!settings.history.enabled);
        assert!(h.service.pause().await.unwrap().effective.is_some());

        settings.history.enabled = true;
        settings.asr.provider = AsrProviderKind::OpenAi;
        settings.audio.source = AudioSourceKind::Microphone;
        settings.translation.enabled = false;
        settings.translation.target_language = "fr".into();
        h.service.apply_settings(&settings).unwrap();
        let resumed = h.service.resume().await.unwrap();
        assert_eq!(resumed.effective.as_ref(), Some(&effective));
        assert_eq!((resumed.pending_audio, resumed.pending_asr), (Some(true), Some(true)));
        let ended = h.service.stop().await.unwrap();
        assert_eq!((ended.pending_audio, ended.pending_asr), (None, None));
        assert_eq!(ended.session_id, Some(id));
        assert_eq!(ended.effective.as_ref(), Some(&effective));
        assert_eq!(h.service.state(), ended);
        assert!(any_event(&h.events, |event| matches!(event, PipelineEvent::State(state) if state == &ended)));
        assert!(!serde_json::to_string(&ended).unwrap().contains("secret-source-value"));
        assert!(h.history.list_sessions().unwrap().is_empty());
        assert!(!h.audio_dir.exists());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn live_persistence_revocation_never_resumes_saving_in_the_same_run() {
        struct GatedSpeech {
            ready: Arc<AtomicBool>,
            chunks: VecDeque<Vec<f32>>,
        }
        impl AudioSource for GatedSpeech {
            fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
                if self.ready.load(Ordering::SeqCst) { return Ok(self.chunks.pop_front()); }
                std::thread::sleep(Duration::from_millis(2));
                Ok(Some(Vec::new()))
            }
            fn stop(&mut self) {}
        }
        let ready = Arc::new(AtomicBool::new(false));
        let latch = ready.clone();
        let sources: SourceFactory = Arc::new(move |_| Ok(Box::new(GatedSpeech { ready: latch.clone(), chunks: speech_chunks().into() })));
        let translator = Arc::new(FakeTranslator::default());
        let h = harness_full(FakeAsr::new("private utterance", Some("en")), translator, sources, Arc::new(Mutex::new(Vec::new())));
        let mut settings = test_settings();
        settings.history.keep_audio = true;
        let started = h.service.start(&settings, false, None).await.unwrap();
        let session = started.session_id.unwrap();
        settings.history.enabled = false;
        h.service.apply_settings(&settings).unwrap();
        settings.history.enabled = true;
        h.service.apply_settings(&settings).unwrap();
        ready.store(true, Ordering::SeqCst);
        assert!(session > 0 && started.effective.unwrap().keep_audio);
        let ended = wait_idle(&h.service).await;
        let effective = ended.effective.unwrap();
        assert!(!effective.save_history && !effective.keep_audio);
        assert_eq!(ended.session_id, Some(session));
        let row = subtitles(&h.events).pop().unwrap();
        assert_eq!((row.session_id, row.translated.as_deref()), (session, Some("zh-CN:private utterance")));
        assert!(row.id < 0 && h.history.session_segments(session).unwrap().is_empty());
        let audio = hound::WavReader::open(h.audio_dir.join(format!("session-{session}.wav"))).unwrap();
        assert_eq!(audio.duration(), 0);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn live_original_only_does_not_build_or_call_translation_providers() {
        let translator = Arc::new(FakeTranslator::default());
        let h = harness_with(FakeAsr::new("hello world", Some("en")), translator.clone(), speech_chunks());
        let settings = test_settings();
        let options = LiveSessionOptions { translation_enabled: Some(false), ..Default::default() };
        let started = h.service.start(&settings, false, Some(options)).await.unwrap();
        let effective = started.effective.unwrap();
        assert!(effective.translation_provider.is_none());
        wait_idle(&h.service).await;
        let row = subtitles(&h.events).pop().unwrap();
        assert_eq!(row.original, "hello world");
        assert!(row.translation_skipped && row.translated.is_none());
        assert_eq!(h.builds.1.load(Ordering::SeqCst), 0);
        assert!(translator.calls.lock().unwrap().is_empty());
        assert!(settings.translation.enabled);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn live_retry_updates_only_failed_rows_using_session_target() {
        let h = harness_with(FakeAsr::new("unused", None), Arc::new(FakeTranslator::default()), Vec::new());
        let settings = test_settings();
        let options = LiveSessionOptions { target_language: Some("ja".into()), ..Default::default() };
        let started = h.service.start(&settings, false, Some(options.clone())).await.unwrap();
        let id = started.session_id.unwrap();
        wait_idle(&h.service).await;
        let failed = add_seg(&h, id, 1000, "try again", None, false);
        let successful = add_seg(&h, id, 2000, "keep success", Some("existing text"), false);
        let skipped = add_seg(&h, id, 3000, "original only", None, true);
        let rows = h.service.retry_live_segments(id, None, None).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].id, rows[0].translated.as_deref()), (failed, Some("ja:try again")));
        assert_eq!(h.history.segment(failed).unwrap().target_lang.as_deref(), Some("ja"));
        assert_eq!(h.history.segment(successful).unwrap().translated.as_deref(), Some("existing text"));
        assert!(h.history.segment(skipped).unwrap().translated.is_none());

        let private = h.service.start(&settings, false, Some(LiveSessionOptions { save_history: Some(false), ..options })).await.unwrap();
        let private_id = private.session_id.unwrap();
        wait_idle(&h.service).await;
        let mut row = rows.into_iter().next().unwrap();
        row.id = -1;
        row.translated = None;
        assert!(h.service.retry_live_segments(private_id, None, Some(vec![row.clone()])).await.is_err());
        row.session_id = private_id;
        let updated = h.service.retry_live_segments(private_id, None, Some(vec![row])).await.unwrap();
        assert_eq!(updated[0].translated.as_deref(), Some("ja:try again"));
        assert_eq!(h.history.list_sessions().unwrap().len(), 1);
        assert!(!h.audio_dir.exists());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn bidirectional_same_language() {
        let mut settings = test_settings(); settings.translation.bidirectional = true; settings.translation.secondary_target_language = "ja".into(); let translator = Arc::new(FakeTranslator::default());
        let h = harness_with(FakeAsr::new("hello world", Some("en")), translator.clone(), speech_chunks()); run_once(&h, &settings).await; let seg = h.history.session_segments(session_id_of(&h)).unwrap().remove(0);
        assert_eq!((seg.translated.as_deref(), seg.translated_secondary.as_deref()), (Some("zh-CN:hello world"), Some("ja:hello world"))); let mut targets = translator.targets(); targets.sort(); assert_eq!(targets, vec!["ja".to_string(), "zh-CN".to_string()]);
        let translator = Arc::new(FakeTranslator::default()); let h = harness_with(FakeAsr::new("hello world", Some("ja")), translator.clone(), speech_chunks()); run_once(&h, &settings).await;
        assert_eq!(h.history.session_segments(session_id_of(&h)).unwrap()[0].translated_secondary.as_deref(), Some("hello world")); assert_eq!(translator.targets(), vec!["zh-CN".to_string()]);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn failed_translation_records_error() {
        let h = harness_with(FakeAsr::new("hello world", Some("en")), FakeTranslator::failing(), speech_chunks()); run_once(&h, &test_settings()).await; let session = session_id_of(&h);
        assert_eq!(h.history.session_segments(session).unwrap()[0].translated, None); assert_eq!(h.history.failed_segments(session).unwrap().len(), 1);
        assert!(any_event(&h.events, |e| matches!(e, PipelineEvent::Error { phase, message } if phase == "翻译" && message.contains("translate failed"))));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn retranslate_only_failed_context_force_and_targets() {
        let translator = Arc::new(FakeTranslator::default()); let h = harness_with(FakeAsr::new("unused", None), translator.clone(), Vec::new()); let session = h.history.create_session("en", "zh-CN").unwrap();
        let failed = add_seg(&h, session, 1_000, "hello", None, false); let done = add_seg(&h, session, 2_000, "world", Some("世界"), false); let edited = add_seg(&h, session, 3_000, "edited", Some("手工译文"), false);
        h.history.update_segment(edited, None, Some(Some("手工译文")), None).unwrap(); let settings = test_settings();
        assert_eq!(h.service.retranslate_session(session, true, &settings).await.unwrap(), 1); assert_eq!((h.history.segment(failed).unwrap().translated.as_deref(), h.history.segment(done).unwrap().translated.as_deref()), (Some("zh-CN:hello"), Some("世界")));
        assert!(any_event(&h.events, |e| matches!(e, PipelineEvent::RetranslateProgress { session_id, done: 0, total: 1 } if *session_id == session)) && any_event(&h.events, |e| matches!(e, PipelineEvent::RetranslateProgress { session_id, done: 1, total: 1 } if *session_id == session)));
        assert_eq!(h.service.retranslate_session(session, false, &settings).await.unwrap(), 2); assert_eq!(h.history.segment(edited).unwrap().translated.as_deref(), Some("手工译文")); let last = translator.calls.lock().unwrap().last().unwrap().clone();
        assert_eq!((last.text.as_str(), last.context.clone()), ("world", vec!["hello => zh-CN:hello".to_string()])); assert_eq!(h.service.retranslate_segments(session, None, false, true, &settings).await.unwrap(), 3); assert_eq!(h.history.segment(edited).unwrap().translated.as_deref(), Some("zh-CN:edited"));
        let session = h.history.create_session("en", "zh-CN").unwrap(); let segment_id = add_seg(&h, session, 1_000, "hello world", None, true);
        let mut settings = test_settings(); settings.translation.bidirectional = true; settings.translation.secondary_target_language = "ja".into();
        let before = translator.calls.lock().unwrap().len(); let updated = h.service.retranslate_segment(segment_id, &settings).await.unwrap();
        assert_eq!((updated.translated.as_deref(), updated.target_lang.as_deref(), updated.translated_secondary.clone(), updated.translation_skipped), (Some("zh-CN:hello world"), Some("zh-CN"), Some("ja:hello world".to_string()), false));
        let mut targets: Vec<String> = translator.calls.lock().unwrap()[before..].iter().map(|r| r.target.clone()).collect(); targets.sort(); assert_eq!(targets, vec!["ja".to_string(), "zh-CN".to_string()]);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn translation_disabled_and_cancel_retranslate() {
        let translator = Arc::new(FakeTranslator::default()); let h = harness_with(FakeAsr::new("hello world", Some("en")), translator.clone(), speech_chunks()); let mut settings = test_settings(); settings.translation.enabled = false; run_once(&h, &settings).await;
        let session = session_id_of(&h); let seg = h.history.session_segments(session).unwrap()[0].clone(); assert!(seg.translation_skipped && seg.translated.is_none() && seg.target_lang.is_none() && translator.calls.lock().unwrap().is_empty());
        assert!(any_event(&h.events, |e| matches!(e, PipelineEvent::Subtitle { segment, .. } if segment.translation_skipped && segment.translated.is_none())) && !any_event(&h.events, |e| matches!(e, PipelineEvent::Error { phase, .. } if phase == "翻译")));
        assert!(matches!(h.service.retranslate_session(session, false, &settings).await.unwrap_err(), AppError::Validation(m) if m.contains("翻译功能已关闭")));
        settings.translation.enabled = true; assert_eq!(h.service.retranslate_session(session, false, &settings).await.unwrap(), 1); let seg = h.history.segment(seg.id).unwrap(); assert_eq!((seg.translated.as_deref(), seg.translation_skipped), (Some("zh-CN:hello world"), false));
        assert_eq!(translator.calls.lock().unwrap().len(), 1);
        let h = harness_with(FakeAsr::new("unused", None), FakeTranslator::slow(80), Vec::new()); let session = h.history.create_session("en", "zh-CN").unwrap(); for i in 0..6 { add_seg(&h, session, (i + 1) * 1_000, "hello", Some("旧"), false); }
        assert!(!h.service.cancel_retranslate(session)); let service = h.service.clone(); let handle = tokio::spawn(async move { let updated = service.retranslate_segments(session, None, false, false, &test_settings()).await.unwrap(); (updated, service.cancel_retranslate(session)) });
        tokio::time::sleep(Duration::from_millis(30)).await; assert!(h.service.cancel_retranslate(session)); let (updated, still_active) = handle.await.unwrap(); assert!(updated < 6 && !still_active);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn streaming_decode_ms_and_endpoint_wait_latency() {
        let asr: Arc<dyn AsrProvider> = Arc::new(FakeStreamingAsr { script: vec![], endpoint_at: 6_400, final_text: "hello world", decode_ms: 42, accept_delay_ms: 50 });
        let chunks = vec![tone(100), silence(100), silence(100), silence(100)];
        let h = harness_with(asr, Arc::new(FakeTranslator::default()), chunks);
        let mut settings = test_settings(); settings.audio.noise_suppression = false; settings.audio.auto_gain = false;
        run_once(&h, &settings).await;
        let seg = h.history.session_segments(session_id_of(&h)).unwrap().remove(0);
        assert_eq!(seg.asr_ms, 42);
        assert!(seg.duration_ms > seg.asr_ms);
        assert!(seg.latency_ms >= 100, "latency {} 应包含尾随静音到端点的等待", seg.latency_ms);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn streaming_passes_audio_segment_config_to_recognizer() {
        struct ConfigCapture { seen: Arc<Mutex<Option<StreamConfig>>> }
        struct ConfigStream { accepted: usize }
        impl crate::providers::StreamingStream for ConfigStream {
            fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> { self.accepted += samples.len(); Ok(()) }
            fn partial(&mut self) -> AppResult<String> { Ok(String::new()) }
            fn is_endpoint(&self) -> bool { self.accepted >= 3_200 }
            fn finish_segment(&mut self) -> AppResult<FinishedSegment> { self.accepted = 0; Ok(FinishedSegment { text: "hello world".into(), samples: vec![0.0; 3_200] }) }
            fn reset(&mut self) -> AppResult<()> { self.accepted = 0; Ok(()) }
            fn detected_language(&self) -> Option<String> { Some("en".into()) }
        }
        impl StreamingRecognizer for ConfigCapture {
            fn create_stream(&self) -> AppResult<Box<dyn crate::providers::StreamingStream + Send>> { panic!("管线应通过带分段配置的入口创建流") }
            fn create_stream_with_config(&self, config: &StreamConfig) -> AppResult<Box<dyn crate::providers::StreamingStream + Send>> {
                *self.seen.lock().unwrap() = Some(config.clone());
                Ok(Box::new(ConfigStream { accepted: 0 }))
            }
        }
        #[async_trait] impl AsrProvider for ConfigCapture {
            fn name(&self) -> &'static str { "config_capture" }
            async fn transcribe(&self, _: AsrInput) -> AppResult<AsrOutput> { Ok(AsrOutput { text: "hello world".into(), detected_language: Some("en".into()) }) }
            fn streaming(&self) -> Option<Arc<dyn StreamingRecognizer>> { Some(Arc::new(ConfigCapture { seen: self.seen.clone() })) }
        }
        let seen = Arc::new(Mutex::new(None));
        let h = harness_with(Arc::new(ConfigCapture { seen: seen.clone() }), Arc::new(FakeTranslator::default()), vec![tone(100); 3]);
        let mut settings = test_settings();
        settings.audio.silence_ms = 700; settings.audio.max_segment_ms = 4_000; settings.audio.auto_segment = false; settings.audio.threshold = 0.02;
        run_once(&h, &settings).await;
        assert_eq!(*seen.lock().unwrap(), Some(StreamConfig { silence_ms: 700, min_speech_ms: settings.audio.min_speech_ms, max_segment_ms: 4_000, auto_segment: false, threshold: 0.02, language: None }));
        let seg = h.history.session_segments(session_id_of(&h)).unwrap().remove(0);
        assert_eq!((seg.original.as_str(), seg.detected_lang.as_deref()), ("hello world", Some("en")));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn prepare_failure_aborts_before_source_and_session() {
        struct FailingPrepareAsr;
        #[async_trait] impl AsrProvider for FailingPrepareAsr {
            fn name(&self) -> &'static str { "failing_prepare" }
            fn prepare(&self) -> AppResult<()> { Err(AppError::Provider { provider: "failing_prepare".into(), message: "prepare failed".into(), retryable: false }) }
            async fn transcribe(&self, _: AsrInput) -> AppResult<AsrOutput> { Err(AppError::Provider { provider: "failing_prepare".into(), message: "unreachable".into(), retryable: false }) }
        }
        let source_calls = Arc::new(AtomicUsize::new(0));
        let calls = source_calls.clone();
        let sources: SourceFactory = Arc::new(move |_| { calls.fetch_add(1, Ordering::SeqCst); Ok(Box::new(FakeSource { chunks: VecDeque::new(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>) });
        let h = harness_full(Arc::new(FailingPrepareAsr), Arc::new(FakeTranslator::default()), sources, Arc::new(Mutex::new(Vec::new())));
        let err = h.service.start(&test_settings(), false, None).await.unwrap_err();
        assert!(matches!(err, AppError::Provider { message, .. } if message.contains("prepare failed")));
        assert_eq!(source_calls.load(Ordering::SeqCst), 0);
        assert!(h.history.list_sessions().unwrap().is_empty());
        assert!(!h.service.state().running);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn speculative_translation_and_stale_discard() {
        let translator = Arc::new(FakeTranslator::default()); let asr: Arc<dyn AsrProvider> = Arc::new(FakeStreamingAsr { script: vec![(1600, "hel"), (3200, "hello"), (4800, "hello world")], endpoint_at: 12_800, final_text: "hello world", decode_ms: 0, accept_delay_ms: 0 });
        let events = Arc::new(Mutex::new(Vec::new())); let events_for_source = events.clone(); let sources: SourceFactory = Arc::new(move |_| Ok(Box::new(GatedSource { chunks: vec![tone(100); 8].into(), sent: 0, events: events_for_source.clone() }) as Box<dyn AudioSource + Send>));
        let h = harness_full(asr, translator.clone(), sources, events); let mut settings = test_settings(); settings.translation.speculative_translation = true; run_once(&h, &settings).await;
        let partial = h.events.lock().unwrap().iter().find_map(|e| match e { PipelineEvent::Interim(i) if i.translated.is_some() => Some(i.clone()), _ => None }).expect("应发出带推测译文的 interim 事件"); let final_seg = subtitles(&h.events).into_iter().next().expect("最终字幕段");
        assert_eq!((partial.original.as_str(), partial.translated.as_deref(), partial.target_lang.as_deref(), partial.interim_id), ("hello world", Some("zh-CN:hello world"), Some("zh-CN"), final_seg.id as u64)); assert_eq!((final_seg.original.as_str(), final_seg.translated.as_deref()), ("hello world", Some("zh-CN:hello world")));
        assert!(any_event(&h.events, |e| matches!(e, PipelineEvent::Subtitle { interim_id, .. } if *interim_id == partial.interim_id)));
        assert_eq!(translator.calls.lock().unwrap().len(), 2);
        let translator = Arc::new(FakeTranslator::default()); let asr: Arc<dyn AsrProvider> = Arc::new(FakeStreamingAsr { script: vec![(1600, "hel"), (3200, "hello"), (4800, "hello world")], endpoint_at: 4_800, final_text: "hello world", decode_ms: 0, accept_delay_ms: 0 }); let h = harness_with(asr, translator.clone(), vec![tone(100); 3]);
        h.service.start(&settings, false, None).await.unwrap(); wait_idle(&h.service).await; tokio::time::sleep(Duration::from_millis(500)).await; h.service.stop().await.unwrap();
        assert!(!any_event(&h.events, |e| matches!(e, PipelineEvent::Interim(i) if i.translated.is_some()))); assert_eq!(translator.calls.lock().unwrap().len(), 1);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn original_quality_recording_and_writer() {
        use crate::audio::RawAudioSink;
        struct RawFakeSource { chunks: VecDeque<Vec<f32>>, raw: Option<Arc<dyn RawAudioSink>>, raw_samples: Arc<AtomicUsize> }
        impl AudioSource for RawFakeSource {
            fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> { let Some(chunk) = self.chunks.pop_front() else { return Ok(None) }; if let Some(raw) = &self.raw { raw.write_native(&chunk); self.raw_samples.fetch_add(chunk.len(), Ordering::SeqCst); } Ok(Some(chunk)) }
            fn stop(&mut self) {} fn native_sample_rate(&self) -> u32 { 48_000 } fn supports_raw_recording(&self) -> bool { true } fn set_raw_recorder(&mut self, recorder: Arc<dyn RawAudioSink>) { self.raw = Some(recorder); }
        }
        let raw_samples = Arc::new(AtomicUsize::new(0)); let chunks = speech_chunks(); let expected_raw: usize = chunks.iter().map(Vec::len).sum(); let raw_for_source = raw_samples.clone();
        let sources: SourceFactory = Arc::new(move |_| Ok(Box::new(RawFakeSource { chunks: chunks.clone().into(), raw: None, raw_samples: raw_for_source.clone() }) as Box<dyn AudioSource + Send>));
        let h = harness_full(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), sources, Arc::new(Mutex::new(Vec::new()))); let mut settings = test_settings(); settings.history.keep_audio = true; settings.audio.record_original_quality = true; run_once(&h, &settings).await;
        assert_eq!(raw_samples.load(Ordering::SeqCst), expected_raw); let reader = hound::WavReader::open(h.audio_dir.join(format!("session-{}.wav", session_id_of(&h)))).unwrap(); assert_eq!((reader.spec().sample_rate, reader.spec().channels, reader.len() as usize), (48_000, 1, expected_raw));
        let dir = tempfile::tempdir().unwrap(); let path = dir.path().join("native.wav"); let writer = SessionAudioWriter::create_at(&path, 48_000).unwrap(); writer.append(&[0.25; 480]); writer.finalize(); let reader = hound::WavReader::open(&path).unwrap(); assert_eq!((reader.spec().sample_rate, reader.spec().channels, reader.len()), (48_000, 1, 480));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn capture_reconnects_after_source_failure() {
        struct ChunksThenSilence { chunks: VecDeque<Vec<f32>>, stop: Arc<AtomicBool> }
        impl AudioSource for ChunksThenSilence {
            fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
                if self.stop.load(Ordering::SeqCst) { return Ok(None); }
                if let Some(chunk) = self.chunks.pop_front() { return Ok(Some(chunk)); }
                std::thread::sleep(Duration::from_millis(5)); Ok(Some(silence(10)))
            }
            fn stop(&mut self) { self.stop.store(true, Ordering::SeqCst); }
        }
        let calls = Arc::new(AtomicUsize::new(0));
        let factory_calls = calls.clone();
        let sources: SourceFactory = Arc::new(move |_| {
            if factory_calls.fetch_add(1, Ordering::SeqCst) == 0 {
                Ok(Box::new(ErrorSource { first: true }) as Box<dyn AudioSource + Send>)
            } else {
                Ok(Box::new(ChunksThenSilence { chunks: speech_chunks().into(), stop: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>)
            }
        });
        let h = harness_full(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), sources, Arc::new(Mutex::new(Vec::new())));
        let mut settings = test_settings(); settings.audio.auto_reconnect = true;
        h.service.start(&settings, false, None).await.unwrap();
        let service = h.service.clone();
        let events = h.events.clone();
        let stopper = tokio::spawn(async move {
            for _ in 0..400 {
                if events.lock().unwrap().iter().any(|event| matches!(event, PipelineEvent::Subtitle { .. })) { break; }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let _ = service.stop().await;
        });
        stopper.await.unwrap();
        assert!(any_event(&h.events, |event| matches!(event, PipelineEvent::State(state) if state.phase == PipelinePhase::Reconnecting)));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        let segments = subtitles(&h.events);
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].original, "hello world");
    }
    #[test] fn capture_settings_changed_tracks_restart_requirements() {
        use crate::domain::settings::AudioSettings;
        let base = AudioSettings::default();
        let mut threshold = base.clone(); threshold.threshold = 0.05;
        assert!(!capture_settings_changed(&base, &threshold, true) && !capture_settings_changed(&base, &threshold, false));
        let mut silence = base.clone(); silence.silence_ms = 700;
        assert!(capture_settings_changed(&base, &silence, true) && !capture_settings_changed(&base, &silence, false));
        let mut min_speech = base.clone(); min_speech.min_speech_ms = 900;
        assert!(capture_settings_changed(&base, &min_speech, true) && !capture_settings_changed(&base, &min_speech, false));
        let mut enhanced = base.clone(); enhanced.noise_suppression = !base.noise_suppression;
        assert!(capture_settings_changed(&base, &enhanced, true) && capture_settings_changed(&base, &enhanced, false));
        let mut auto = base.clone(); auto.auto_segment = !base.auto_segment;
        assert!(capture_settings_changed(&base, &auto, true) && !capture_settings_changed(&base, &auto, false));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn streaming_threshold_applies_live_without_pending_restart() {
        let asr: Arc<dyn AsrProvider> = Arc::new(FakeStreamingAsr { script: vec![], endpoint_at: usize::MAX, final_text: "", decode_ms: 0, accept_delay_ms: 0 });
        let sources: SourceFactory = Arc::new(|_| Ok(Box::new(SlowSource { stop: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>));
        let h = harness_full(asr, Arc::new(FakeTranslator::default()), sources, Arc::new(Mutex::new(Vec::new())));
        let settings = test_settings();
        h.service.start(&settings, false, None).await.unwrap();
        let mut changed = settings.clone(); changed.audio.threshold = 0.05;
        h.service.apply_settings(&changed).unwrap();
        assert_eq!(h.service.state().pending_audio, None);
        changed.audio.silence_ms = 700;
        h.service.apply_settings(&changed).unwrap();
        assert_eq!(h.service.state().pending_audio, Some(true));
        h.service.stop().await.unwrap();
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn import_media_success_and_corrupt_cleanup() {
        let dir = tempfile::tempdir().unwrap(); let wav_path = dir.path().join("talk.wav"); let mut writer = hound::WavWriter::create(&wav_path, hound::WavSpec { channels: 1, sample_rate: 16_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int }).unwrap();
        let samples: Vec<f32> = [silence(100), tone(400), silence(500), tone(300), silence(400)].concat(); for sample in &samples { writer.write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).unwrap(); } writer.finalize().unwrap();
        let h = harness_with(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), Vec::new()); let settings = test_settings(); let session = h.history.create_session("auto", "zh-CN").unwrap();
        let progress: Arc<Mutex<Vec<crate::domain::stats::MediaProgressPayload>>> = Arc::new(Mutex::new(Vec::new())); let sink = progress.clone();
        let inserted = h.service.import_media("task-1".into(), session, wav_path, settings, Arc::new(AtomicBool::new(false)), Arc::new(move |p| sink.lock().unwrap().push(p))).await.unwrap(); let segments = h.history.session_segments(session).unwrap();
        assert!(inserted >= 1 && segments[0].asr_ms > 0 && h.history.list_sessions().unwrap().into_iter().find(|s| s.id == session).unwrap().ended_at.is_some()); assert_eq!((segments[0].original.as_str(), segments[0].translated.as_deref()), ("hello world", Some("zh-CN:hello world")));
        { let events = progress.lock().unwrap(); assert!(events.iter().any(|e| e.stage == "decode") && events.iter().any(|e| e.stage == "done" && e.finished)); }
        let broken = dir.path().join("broken.mp3"); std::fs::write(&broken, b"not audio").unwrap(); let h = harness_with(FakeAsr::new("unused", Some("en")), Arc::new(FakeTranslator::default()), Vec::new()); let session = h.history.create_session("auto", "zh-CN").unwrap();
        let err = h.service.import_media("task-2".into(), session, broken, test_settings(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap_err(); assert_eq!(err.code(), "media.decode_failed"); assert!(h.history.list_sessions().unwrap().iter().all(|s| s.id != session));
    }

    struct SlowSource { stop: Arc<AtomicBool> }
    impl AudioSource for SlowSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> { if self.stop.load(Ordering::SeqCst) { return Ok(None); } std::thread::sleep(Duration::from_millis(2)); Ok(Some(silence(10))) }
        fn stop(&mut self) { self.stop.store(true, Ordering::SeqCst); }
    }
    struct ErrorSource { first: bool }
    impl AudioSource for ErrorSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> { if self.first { self.first = false; Ok(Some(tone(100))) } else { Err(AppError::Audio("capture failed".into())) } }
        fn stop(&mut self) {}
    }
    fn failing_factories(h: &mut Harness) {
        let (asr, tr) = (h.builds.0.clone(), h.builds.1.clone());
        h.service = Arc::new(PipelineService::new(h.history.clone(), Arc::new(|_| {}), ProviderFactory {
            asr: Arc::new(move |_, _| { asr.fetch_add(1, Ordering::SeqCst); Err(AppError::Provider { provider: "asr".into(), message: "asr unavailable".into(), retryable: false }) }),
            translate: Arc::new(move |_, _, _| { tr.fetch_add(1, Ordering::SeqCst); Err(AppError::Provider { provider: "translate".into(), message: "translate unavailable".into(), retryable: false }) }),
        }, Arc::new(|_| Ok(Box::new(FakeSource { chunks: VecDeque::new(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>)), Arc::new(TranslationCache::new(4))).with_audio_dir(h.audio_dir.clone()));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn service_errors_resume_and_audio_dir_failure() {
        let events = Arc::new(Mutex::new(Vec::new()));
        let mut h = harness_full(FakeAsr::new("unused", None), Arc::new(FakeTranslator::default()), Arc::new(|_| Err(AppError::Audio("no source".into()))), events.clone());
        let settings = test_settings();
        assert!(matches!(h.service.start(&settings, false, None).await.unwrap_err(), AppError::Audio(_)));
        assert_eq!(h.service.test_asr(&settings).await.unwrap().text, "unused");
        assert_eq!(h.service.test_translation(&settings, "hi").await.unwrap().text, "zh-CN:hi");
        assert!(h.service.pause().await.unwrap().phase == PipelinePhase::Idle);
        assert!(h.service.resume().await.unwrap().phase == PipelinePhase::Idle);
        assert!(!h.service.state().running);
        h.service.apply_settings(&settings).unwrap();
        failing_factories(&mut h);
        assert!(h.service.test_asr(&settings).await.is_err());
        assert!(h.service.test_translation(&settings, "hi").await.is_err());
        assert!(h.service.start(&settings, false, None).await.is_err());
        // resume 恢复已有未结束会话
        let h = harness_with(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), speech_chunks());
        let open = h.history.create_session("en", "zh-CN").unwrap();
        let started = h.service.start(&test_settings(), true, None).await.unwrap();
        assert_eq!(started.session_id, Some(open));
        wait_idle(&h.service).await; h.service.stop().await.unwrap();
        // 音频目录不可创建时仍能启动
        let mut h = harness_with(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), speech_chunks());
        let bad_dir = h._dir.path().join("not-a-dir"); std::fs::write(&bad_dir, b"x").unwrap();
        let service = PipelineService::new(h.history.clone(), Arc::new(|_| {}), ProviderFactory { asr: { let a = FakeAsr::new("hello world", Some("en")); Arc::new(move |_, _| Ok(a.clone())) }, translate: { let t = Arc::new(FakeTranslator::default()); Arc::new(move |_, _, _| Ok(t.clone() as Arc<dyn TranslateProvider>)) } }, Arc::new(|_| Ok(Box::new(FakeSource { chunks: speech_chunks().into(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>)), Arc::new(TranslationCache::new(4))).with_audio_dir(bad_dir);
        let mut settings = test_settings(); settings.history.keep_audio = true;
        service.start(&settings, false, None).await.unwrap(); wait_idle(&service).await; service.stop().await.unwrap();
        h.service = Arc::new(service);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn pause_resume_apply_settings_and_resume_failure() {
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_for_source = calls.clone();
        let sources: SourceFactory = Arc::new(move |_| {
            if calls_for_source.fetch_add(1, Ordering::SeqCst) > 0 { return Err(AppError::Audio("reopen failed".into())); }
            Ok(Box::new(SlowSource { stop: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>)
        });
        let h = harness_full(FakeAsr::new("unused", None), Arc::new(FakeTranslator::default()), sources, Arc::new(Mutex::new(Vec::new())));
        let settings = test_settings();
        h.service.start(&settings, false, None).await.unwrap();
        assert_eq!(h.service.state().phase, PipelinePhase::Listening);
        let paused = h.service.pause().await.unwrap();
        assert_eq!(paused.phase, PipelinePhase::Paused);
        assert_eq!(h.service.pause().await.unwrap().phase, PipelinePhase::Paused);
        let mut changed = settings.clone(); changed.translation.target_language = "ja".into();
        h.service.apply_settings(&changed).unwrap();
        let failed = h.service.resume().await;
        assert!(matches!(failed, Err(AppError::Audio(_))));
        assert_eq!(h.service.state().phase, PipelinePhase::Paused);
        assert!(h.service.resume().await.is_err());
        h.service.stop().await.unwrap();
        assert!(!h.service.state().running);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn audio_capture_test_variants() {
        let silent: SourceFactory = Arc::new(|_| Ok(Box::new(FakeSource { chunks: vec![silence(200)].into(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>));
        let h = harness_full(FakeAsr::new("should not run", None), Arc::new(FakeTranslator::default()), silent, Arc::new(Mutex::new(Vec::new())));
        let result = h.service.test_audio_capture(&test_settings()).await.unwrap();
        assert_eq!((result.text.as_str(), result.detected_language.clone(), result.voiced_ms), ("", None, 0));
        assert!(result.duration_ms > 0 && result.peak < 1e-5);
        let loud: SourceFactory = Arc::new(|_| Ok(Box::new(FakeSource { chunks: vec![tone(200)].into(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>));
        let h = harness_full(FakeAsr::new(" 你好 ", Some("zh")), Arc::new(FakeTranslator::default()), loud, Arc::new(Mutex::new(Vec::new())));
        let result = h.service.test_audio_capture(&test_settings()).await.unwrap();
        assert_eq!((result.text.as_str(), result.detected_language.as_deref(), result.peak > 0.0, result.voiced_ms > 0), ("你好", Some("zh"), true, true));
        let empty: SourceFactory = Arc::new(|_| Ok(Box::new(FakeSource { chunks: VecDeque::new(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>));
        let h = harness_full(FakeAsr::new("x", None), Arc::new(FakeTranslator::default()), empty, Arc::new(Mutex::new(Vec::new())));
        let result = h.service.test_audio_capture(&test_settings()).await.unwrap();
        assert_eq!((result.duration_ms, result.text.as_str()), (0, ""));
        let error: SourceFactory = Arc::new(|_| Ok(Box::new(ErrorSource { first: true }) as Box<dyn AudioSource + Send>));
        let h = harness_full(FakeAsr::new("x", None), Arc::new(FakeTranslator::default()), error, Arc::new(Mutex::new(Vec::new())));
        assert!(matches!(h.service.test_audio_capture(&test_settings()).await.unwrap_err(), AppError::Audio(_)));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn retranslate_edge_cases_and_empty_originals() {
        let translator = Arc::new(FakeTranslator::default());
        let h = harness_with(FakeAsr::new("unused", None), translator.clone(), Vec::new());
        let session = h.history.create_session("en", "zh-CN").unwrap();
        let other = h.history.create_session("en", "zh-CN").unwrap();
        let other_seg = add_seg(&h, other, 1_000, "other", None, false);
        let empty_original = h.history.add_segment(session, NewSegment { ts_ms: 1_000, original: "   ", translated: None, translated_secondary: None, detected_lang: None, target_lang: None, duration_ms: 100, latency_ms: 0, edited: false, translation_skipped: false, asr_ms: 0, translate_ms: 0 }).unwrap();
        let normal = add_seg(&h, session, 2_000, "hello", None, false);
        let mut settings = test_settings();
        assert!(matches!(h.service.retranslate_segment(9999, &settings).await.unwrap_err(), AppError::NotFound(_)));
        settings.translation.enabled = false;
        assert!(matches!(h.service.retranslate_segment(normal, &settings).await.unwrap_err(), AppError::Validation(_)));
        assert!(matches!(h.service.retranslate_segments(session, Some(vec![normal]), false, false, &settings).await.unwrap_err(), AppError::Validation(_)));
        settings.translation.enabled = true;
        let updated = h.service.retranslate_segments(session, Some(vec![other_seg, 9999, empty_original, normal]), false, false, &settings).await.unwrap();
        assert_eq!(updated, 1);
        assert_eq!(h.history.segment(normal).unwrap().translated.as_deref(), Some("zh-CN:hello"));
        assert!(h.history.segment(empty_original).unwrap().translated.is_none());
        assert!(h.history.segment(other_seg).unwrap().translated.is_none());
        assert!(any_event(&h.events, |e| matches!(e, PipelineEvent::RetranslateProgress { total: 2, .. })));
        // 翻译失败时记录日志并返回 0
        let failing = harness_with(FakeAsr::new("unused", None), FakeTranslator::failing(), Vec::new());
        let session = failing.history.create_session("en", "zh-CN").unwrap();
        let seg = add_seg(&failing, session, 1_000, "hello", None, false);
        assert_eq!(failing.service.retranslate_segments(session, Some(vec![seg]), false, false, &test_settings()).await.unwrap(), 0);
        assert!(matches!(failing.service.retranslate_segment(seg, &test_settings()).await.unwrap_err(), AppError::Provider { .. }));
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)] async fn import_media_failure_paths_and_cancellation() {
        let dir = tempfile::tempdir().unwrap();
        let write_wav = |name: &str, samples: &[f32]| {
            let path = dir.path().join(name);
            let mut writer = hound::WavWriter::create(&path, hound::WavSpec { channels: 1, sample_rate: 16_000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int }).unwrap();
            for sample in samples { writer.write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).unwrap(); }
            writer.finalize().unwrap(); path
        };
        let speech = write_wav("speech.wav", &[silence(100), tone(400), silence(500), tone(300), silence(400)].concat());
        let settings = test_settings();
        // 静音回退为等长切分：仍能识别
        let silent = write_wav("silent.wav", &silence(1200));
        let h = harness_with(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), Vec::new());
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let inserted = h.service.import_media("t1".into(), session, silent, settings.clone(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert_eq!(inserted, 1);
        // 翻译关闭：保留 translation_skipped
        let h = harness_with(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), Vec::new());
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let mut disabled = settings.clone(); disabled.translation.enabled = false;
        let inserted = h.service.import_media("t2".into(), session, speech.clone(), disabled, Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert!(inserted >= 1);
        assert!(h.history.session_segments(session).unwrap().iter().all(|s| s.translation_skipped && s.translated.is_none()));
        // 翻译失败：写入未翻译段
        let h = harness_with(FakeAsr::new("hello world", Some("en")), FakeTranslator::failing(), Vec::new());
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let inserted = h.service.import_media("t3".into(), session, speech.clone(), settings.clone(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap();
        assert!(inserted >= 1);
        assert!(h.history.session_segments(session).unwrap().iter().all(|s| s.translated.is_none() && s.translation_skipped));
        // 识别失败：返回错误并删除会话
        struct FailingAsr;
        #[async_trait] impl AsrProvider for FailingAsr { fn name(&self) -> &'static str { "failing" } async fn transcribe(&self, _: AsrInput) -> AppResult<AsrOutput> { Err(AppError::Provider { provider: "failing".into(), message: "asr failed".into(), retryable: false }) } }
        let h = harness_with(Arc::new(FailingAsr), Arc::new(FakeTranslator::default()), Vec::new());
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let err = h.service.import_media("t4".into(), session, speech.clone(), settings.clone(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap_err();
        assert_eq!(err.code(), "provider");
        assert!(h.history.list_sessions().unwrap().iter().all(|s| s.id != session));
        // 空识别文本
        let h = harness_with(FakeAsr::new("   ", Some("en")), Arc::new(FakeTranslator::default()), Vec::new());
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let err = h.service.import_media("t5".into(), session, speech.clone(), settings.clone(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap_err();
        assert_eq!(err.code(), "media.decode_failed");
        // 取消：回调在 translate 阶段置位取消标记，保留已识别段
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_in_cb = cancel.clone();
        let h = harness_with(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), Vec::new());
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let inserted = h.service.import_media("t6".into(), session, speech.clone(), settings.clone(), cancel.clone(), Arc::new(move |p| { if p.stage == "translate" { cancel_in_cb.store(true, Ordering::SeqCst); } })).await.unwrap();
        assert!(inserted >= 1);
        assert!(!h.history.session_segments(session).unwrap().is_empty());
        // 写库失败（会话不存在）
        let h = harness_with(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), Vec::new());
        let err = h.service.import_media("t7".into(), 9999, speech.clone(), settings.clone(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap_err();
        assert!(matches!(err, AppError::Storage(_)));
        // 提供方构建失败
        let events = Arc::new(Mutex::new(Vec::new()));
        let mut h = harness_full(FakeAsr::new("hello world", Some("en")), Arc::new(FakeTranslator::default()), Arc::new(|_| Ok(Box::new(FakeSource { chunks: VecDeque::new(), stopped: Arc::new(AtomicBool::new(false)) }) as Box<dyn AudioSource + Send>)), events);
        failing_factories(&mut h);
        let session = h.history.create_session("auto", "zh-CN").unwrap();
        let err = h.service.import_media("t8".into(), session, speech.clone(), settings.clone(), Arc::new(AtomicBool::new(false)), Arc::new(|_| {})).await.unwrap_err();
        assert_eq!(err.code(), "provider");
    }
}
