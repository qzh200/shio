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

use self::worker::{WorkerContext, WorkerSessionState};

#[derive(Clone, Debug, PartialEq)]
pub enum PipelineEvent {
    Subtitle(SubtitleSegment),
    Interim(InterimSubtitle),
    State(PipelineState),
    Level(f32),
    Error { phase: String, message: String },
}

pub type EventSink = Arc<dyn Fn(PipelineEvent) + Send + Sync>;

/// 可重复创建音频源的工厂：首次启动与从暂停恢复时都会调用。
pub type SourceProvider = Arc<dyn Fn() -> AppResult<Box<dyn AudioSource + Send>> + Send + Sync>;

/// 上下文行格式：`原文 => 译文`，供 LLM 翻译与单段重译共享。
pub(crate) fn context_line(original: &str, translated: &str) -> String {
    format!("{original} => {translated}")
}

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
    session_id: i64,
    /// 会话收尾（end_session + 置空闲状态）的一次性标记。
    finalized: Arc<AtomicBool>,
    /// 提交门：串行化 worker 的提交阶段与 `stop` 的取消置位，避免停止时泄漏分段/事件。
    commit_gate: Arc<Mutex<()>>,
    capture_thread: Option<ThreadJoinHandle<()>>,
    consumer: TaskJoinHandle<()>,
    stop_flag: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    queue: Arc<SegmentQueue>,
    notify: Arc<Notify>,
    closed: Arc<AtomicBool>,
    source_factory: SourceProvider,
}

pub struct Pipeline {
    asr: Arc<dyn AsrProvider>,
    translator: Arc<dyn TranslateProvider>,
    history: Arc<dyn HistoryStore>,
    sink: EventSink,
    segmenter_config: SegmenterConfig,
    source_lang: String,
    target_lang: String,
    asr_prompt: Option<String>,
    state: Arc<Mutex<PipelineState>>,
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
            asr_prompt,
            state,
            running: Mutex::new(None),
        }
    }

    pub fn start(
        &self,
        session_id: i64,
        source: Box<dyn AudioSource + Send>,
        source_factory: SourceProvider,
    ) -> AppResult<()> {
        if self.state.lock().unwrap().running {
            return Err(AppError::Validation("已有翻译会话正在运行".into()));
        }
        let listening = session_state(session_id, PipelinePhase::Listening);
        *self.state.lock().unwrap() = listening.clone();
        (self.sink)(PipelineEvent::State(listening));

        let stop_flag = Arc::new(AtomicBool::new(false));
        let paused = Arc::new(AtomicBool::new(false));
        let queue = Arc::new(SegmentQueue::new(4));
        let notify = Arc::new(Notify::new());
        let closed = Arc::new(AtomicBool::new(false));
        let commit_gate = Arc::new(Mutex::new(()));

        let capture_thread = self
            .spawn_capture(
                source,
                stop_flag.clone(),
                paused.clone(),
                queue.clone(),
                notify.clone(),
                closed.clone(),
            )
            .inspect_err(|_| {
                let idle = PipelineState::idle();
                *self.state.lock().unwrap() = idle.clone();
                (self.sink)(PipelineEvent::State(idle));
            })?;

        let finalized = Arc::new(AtomicBool::new(false));
        let ctx = WorkerContext {
            asr: self.asr.clone(),
            translator: self.translator.clone(),
            history: self.history.clone(),
            sink: self.sink.clone(),
            state: self.state.clone(),
            cancel: stop_flag.clone(),
            paused: paused.clone(),
            commit_gate: commit_gate.clone(),
            session_id,
            source_lang: self.source_lang.clone(),
            target_lang: self.target_lang.clone(),
            asr_prompt: self.asr_prompt.clone(),
        };
        let consumer = tokio::spawn(consume_segments(
            queue.clone(),
            notify.clone(),
            closed.clone(),
            finalized.clone(),
            ctx,
        ));

        *self.running.lock().unwrap() = Some(RunningHandle {
            session_id,
            finalized,
            commit_gate,
            capture_thread: Some(capture_thread),
            consumer,
            stop_flag,
            paused,
            queue,
            notify,
            closed,
            source_factory,
        });
        Ok(())
    }

    fn spawn_capture(
        &self,
        source: Box<dyn AudioSource + Send>,
        stop_flag: Arc<AtomicBool>,
        paused: Arc<AtomicBool>,
        queue: Arc<SegmentQueue>,
        notify: Arc<Notify>,
        closed: Arc<AtomicBool>,
    ) -> AppResult<ThreadJoinHandle<()>> {
        let sink = self.sink.clone();
        let config = self.segmenter_config.clone();
        std::thread::Builder::new()
            .name("shio-capture".into())
            .spawn(move || {
                capture_loop(
                    source, config, stop_flag, paused, queue, notify, closed, sink,
                )
            })
            .map_err(|err| AppError::Io(format!("无法启动采集线程：{err}")))
    }

    /// 暂停：停止并回收采集线程、清空待处理队列，但保持会话与消费任务存活。
    pub async fn pause(&self) -> AppResult<PipelineState> {
        let (session_id, capture_thread) = {
            let mut running = self.running.lock().unwrap();
            let Some(handle) = running.as_mut() else {
                return Ok(self.state());
            };
            if handle.paused.load(Ordering::SeqCst) {
                return Ok(self.state());
            }
            handle.paused.store(true, Ordering::SeqCst);
            (handle.session_id, handle.capture_thread.take())
        };
        if let Some(thread) = capture_thread {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = thread.join();
            })
            .await;
        }
        {
            let running = self.running.lock().unwrap();
            if let Some(handle) = running.as_ref() {
                handle.queue.clear();
            }
        }
        let next = {
            let mut current = self.state.lock().unwrap();
            if current.running && current.session_id == Some(session_id) {
                let paused = session_state(session_id, PipelinePhase::Paused);
                *current = paused.clone();
                Some(paused)
            } else {
                None
            }
        };
        match next {
            Some(state) => {
                (self.sink)(PipelineEvent::State(state.clone()));
                Ok(state)
            }
            None => Ok(self.state()),
        }
    }

    /// 继续：用启动时保存的音源工厂新建采集线程，恢复同一会话的监听。
    pub async fn resume(&self) -> AppResult<PipelineState> {
        let mut running = self.running.lock().unwrap();
        let Some(handle) = running.as_mut() else {
            return Ok(self.state());
        };
        if !handle.paused.load(Ordering::SeqCst) || !self.state.lock().unwrap().running {
            return Ok(self.state());
        }
        let source = match (handle.source_factory)() {
            Ok(source) => source,
            Err(err) => return Err(err),
        };
        handle.paused.store(false, Ordering::SeqCst);
        let capture_thread = match self.spawn_capture(
            source,
            handle.stop_flag.clone(),
            handle.paused.clone(),
            handle.queue.clone(),
            handle.notify.clone(),
            handle.closed.clone(),
        ) {
            Ok(thread) => thread,
            Err(err) => {
                handle.paused.store(true, Ordering::SeqCst);
                return Err(err);
            }
        };
        handle.capture_thread = Some(capture_thread);
        let listening = session_state(handle.session_id, PipelinePhase::Listening);
        *self.state.lock().unwrap() = listening.clone();
        drop(running);
        (self.sink)(PipelineEvent::State(listening.clone()));
        Ok(listening)
    }

    pub async fn stop(&self) -> AppResult<PipelineState> {
        let handle = self.running.lock().unwrap().take();
        let Some(handle) = handle else {
            return Ok(self.state());
        };
        let RunningHandle {
            session_id,
            finalized,
            commit_gate,
            capture_thread,
            mut consumer,
            stop_flag,
            paused: _,
            queue,
            notify,
            closed,
            source_factory: _,
        } = handle;
        // 在与 worker 提交阶段相同的互斥门下置位取消标记：
        // 正在提交的分段要么完整落库并发出字幕，要么在看到取消后完全不提交。
        {
            let _gate = commit_gate.lock().unwrap();
            stop_flag.store(true, Ordering::SeqCst);
        }
        if let Some(capture_thread) = capture_thread {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = capture_thread.join();
            })
            .await;
        }
        queue.clear();
        closed.store(true, Ordering::SeqCst);
        notify.notify_one();
        // 等待消费任务自行退出；超时则中止，绝不把任务留在后台继续写库/发事件。
        if tokio::time::timeout(Duration::from_secs(2), &mut consumer)
            .await
            .is_err()
        {
            consumer.abort();
            let _ = consumer.await;
        }
        finalize_session(
            &self.history,
            &self.sink,
            &self.state,
            session_id,
            &finalized,
        );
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

#[allow(clippy::too_many_arguments)]
fn capture_loop(
    mut source: Box<dyn AudioSource + Send>,
    config: SegmenterConfig,
    stop_flag: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    queue: Arc<SegmentQueue>,
    notify: Arc<Notify>,
    closed: Arc<AtomicBool>,
    sink: EventSink,
) {
    let mut segmenter = Segmenter::new(config);
    let mut last_level: Option<Instant> = None;
    loop {
        if stop_flag.load(Ordering::SeqCst) || paused.load(Ordering::SeqCst) {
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
                if !paused.load(Ordering::SeqCst) && !stop_flag.load(Ordering::SeqCst) {
                    (sink)(PipelineEvent::Error {
                        phase: "音频".into(),
                        message: err.to_string(),
                    });
                }
                break;
            }
        }
    }
    // 暂停不结束会话：不置 closed，让消费任务保持等待；停止由 stop() 自行收尾。
    if !paused.load(Ordering::SeqCst) {
        closed.store(true, Ordering::SeqCst);
        notify.notify_one();
    }
}

async fn consume_segments(
    queue: Arc<SegmentQueue>,
    notify: Arc<Notify>,
    closed: Arc<AtomicBool>,
    finalized: Arc<AtomicBool>,
    ctx: WorkerContext,
) {
    let mut interim_id: u64 = 0;
    let mut session_state = WorkerSessionState::new();
    loop {
        if ctx.cancel.load(Ordering::SeqCst) {
            break;
        }
        if let Some(segment) = queue.pop() {
            interim_id += 1;
            worker::process_segment(segment, &ctx, interim_id, &mut session_state).await;
            continue;
        }
        if closed.load(Ordering::SeqCst) {
            break;
        }
        notify.notified().await;
    }
    finalize_session(
        &ctx.history,
        &ctx.sink,
        &ctx.state,
        ctx.session_id,
        &finalized,
    );
}

/// 结束会话、置空闲并发出空闲状态事件；由消费任务自然退出与 `stop` 共同调用，`finalized` 保证只执行一次。
fn finalize_session(
    history: &Arc<dyn HistoryStore>,
    sink: &EventSink,
    state: &Arc<Mutex<PipelineState>>,
    session_id: i64,
    finalized: &AtomicBool,
) {
    if finalized.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Err(err) = history.end_session(session_id) {
        if !matches!(err, AppError::NotFound(_)) {
            (sink)(PipelineEvent::Error {
                phase: "存储".into(),
                message: err.to_string(),
            });
        }
    }
    let idle = PipelineState::idle();
    *state.lock().unwrap() = idle.clone();
    (sink)(PipelineEvent::State(idle));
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

    /// 用当前保存的翻译设置（含术语表）与同会话前文上下文重新翻译一条已存字幕段。
    /// 服务商失败时不修改数据库；字幕段不存在返回 `NotFound`。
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
                    .map(|translated| context_line(&item.original, translated))
            })
            .collect();
        let translator = (self.providers.translate)(settings);
        let output = translator
            .translate(TranslateRequest {
                text: segment.original.clone(),
                source: settings.source_language.clone(),
                target: settings.target_language.clone(),
                context,
            })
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
        let language = if settings.translation.source_language == "auto" {
            None
        } else {
            iso639_1(&settings.translation.source_language).map(str::to_string)
        };
        let prompt = providers::asr_glossary_prompt(&settings.translation.glossary);
        asr.transcribe(AsrInput {
            wav,
            language,
            prompt,
        })
        .await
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
                context: Vec::new(),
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

    /// 按顺序返回预设识别文本的 ASR（耗尽后返回空串）。
    struct SequenceAsr {
        texts: Mutex<VecDeque<String>>,
    }

    impl SequenceAsr {
        fn new(texts: &[&str]) -> Self {
            Self {
                texts: Mutex::new(texts.iter().map(|t| t.to_string()).collect()),
            }
        }
    }

    #[async_trait]
    impl AsrProvider for SequenceAsr {
        fn name(&self) -> &'static str {
            "sequence_asr"
        }
        async fn transcribe(&self, _input: AsrInput) -> AppResult<AsrOutput> {
            let text = self.texts.lock().unwrap().pop_front().unwrap_or_default();
            Ok(AsrOutput {
                text,
                detected_language: Some("en".into()),
            })
        }
    }

    /// 记录收到的翻译请求并返回固定前缀译文；可配置失败。
    #[derive(Default)]
    struct RecordingTranslator {
        requests: Mutex<Vec<TranslateRequest>>,
        fail: bool,
    }

    #[async_trait]
    impl TranslateProvider for RecordingTranslator {
        fn name(&self) -> &'static str {
            "recording_translate"
        }
        async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
            self.requests.lock().unwrap().push(req.clone());
            if self.fail {
                return Err(AppError::Provider {
                    provider: "recording_translate".into(),
                    message: "translate failed".into(),
                });
            }
            Ok(TranslateOutput {
                text: format!("译:{}", req.text),
                detected_source: Some("en".into()),
            })
        }
    }

    /// 记录每次识别输入并返回固定文本的 ASR。
    struct CapturingAsr {
        inputs: Arc<Mutex<Vec<AsrInput>>>,
        reply: &'static str,
    }

    #[async_trait]
    impl AsrProvider for CapturingAsr {
        fn name(&self) -> &'static str {
            "capturing_asr"
        }
        async fn transcribe(&self, input: AsrInput) -> AppResult<AsrOutput> {
            self.inputs.lock().unwrap().push(input);
            Ok(AsrOutput {
                text: self.reply.into(),
                detected_language: Some("en".into()),
            })
        }
    }

    /// 先产出「语音 + 静音」一个分段，之后持续输出静音直到停止。
    struct OneSegmentSource {
        step: usize,
        stopped: Arc<AtomicBool>,
    }

    impl AudioSource for OneSegmentSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
            if self.stopped.load(Ordering::SeqCst) {
                return Ok(None);
            }
            self.step += 1;
            match self.step {
                1 => Ok(Some(speech_chunk(600))),
                2 => Ok(Some(silence_chunk(600))),
                _ => {
                    std::thread::sleep(Duration::from_millis(5));
                    Ok(Some(vec![0.0; 320]))
                }
            }
        }
        fn stop(&mut self) {
            self.stopped.store(true, Ordering::SeqCst);
        }
    }

    fn multi_segment_chunks(count: usize) -> VecDeque<Vec<f32>> {
        let mut chunks = VecDeque::new();
        for _ in 0..count {
            chunks.push_back(speech_chunk(600));
            chunks.push_back(silence_chunk(600));
        }
        chunks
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
        fn session_segments_page(
            &self,
            _session_id: i64,
            _limit: u32,
            _offset: u32,
        ) -> AppResult<Vec<SubtitleSegment>> {
            unimplemented!()
        }
        fn segment(&self, segment_id: i64) -> AppResult<SubtitleSegment> {
            let mem = self.inner.lock().unwrap();
            mem.segments
                .iter()
                .find(|segment| segment.id == segment_id)
                .cloned()
                .ok_or_else(|| AppError::NotFound(format!("字幕段不存在：{segment_id}")))
        }
        fn previous_segments(
            &self,
            session_id: i64,
            before_segment_id: i64,
            limit: u32,
        ) -> AppResult<Vec<SubtitleSegment>> {
            let mem = self.inner.lock().unwrap();
            let mut prior: Vec<SubtitleSegment> = mem
                .segments
                .iter()
                .filter(|segment| {
                    segment.session_id == session_id && segment.id < before_segment_id
                })
                .cloned()
                .collect();
            prior.sort_by_key(|segment| segment.id);
            let skip = prior.len().saturating_sub(limit as usize);
            Ok(prior.split_off(skip))
        }
        fn update_segment_translation(
            &self,
            segment_id: i64,
            translated: Option<&str>,
        ) -> AppResult<()> {
            let mut mem = self.inner.lock().unwrap();
            let segment = mem
                .segments
                .iter_mut()
                .find(|segment| segment.id == segment_id)
                .ok_or_else(|| AppError::NotFound(format!("字幕段不存在：{segment_id}")))?;
            segment.translated = translated.map(str::to_string);
            Ok(())
        }
        fn delete_session(&self, _session_id: i64) -> AppResult<()> {
            unimplemented!()
        }
        fn set_session_favorite(&self, _session_id: i64, _favorite: bool) -> AppResult<()> {
            unimplemented!()
        }
        fn delete_segment(&self, _segment_id: i64) -> AppResult<()> {
            unimplemented!()
        }
        fn clear_all(&self) -> AppResult<()> {
            unimplemented!()
        }
        fn session_markdown(&self, _session_id: i64) -> AppResult<String> {
            unimplemented!()
        }
        fn session_srt(&self, _session_id: i64) -> AppResult<String> {
            unimplemented!()
        }
        fn session_vtt(&self, _session_id: i64) -> AppResult<String> {
            unimplemented!()
        }
        fn rename_session(&self, _session_id: i64, _title: Option<&str>) -> AppResult<()> {
            unimplemented!()
        }
        fn search_sessions(
            &self,
            _query: &str,
        ) -> AppResult<Vec<crate::domain::subtitle::SessionSearchResult>> {
            unimplemented!()
        }
        fn end_stale_sessions(&self) -> AppResult<()> {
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

    fn source_pair(chunks: VecDeque<Vec<f32>>) -> (Box<dyn AudioSource + Send>, SourceProvider) {
        let factory_chunks = chunks.clone();
        let factory: SourceProvider = Arc::new(move || {
            Ok(Box::new(FakeSource {
                chunks: factory_chunks.clone(),
            }) as Box<dyn AudioSource + Send>)
        });
        (Box::new(FakeSource { chunks }), factory)
    }

    fn endless_pair() -> (Box<dyn AudioSource + Send>, SourceProvider) {
        let factory: SourceProvider = Arc::new(|| {
            Ok(Box::new(EndlessSource {
                stopped: Arc::new(AtomicBool::new(false)),
            }) as Box<dyn AudioSource + Send>)
        });
        let source = (factory)().expect("create endless source");
        (source, factory)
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
            None,
        );
        let (source, factory) = source_pair(speech_then_silence());
        pipeline.start(1, source, factory).unwrap();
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
            None,
        );
        let (source, factory) = source_pair(speech_then_silence());
        pipeline.start(1, source, factory).unwrap();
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
            None,
        );
        let (source, factory) = source_pair(speech_then_silence());
        pipeline.start(1, source, factory).unwrap();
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
            None,
        );
        let (source, factory) = endless_pair();
        pipeline.start(1, source, factory).unwrap();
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

    fn interim_events(events: &[PipelineEvent]) -> Vec<InterimSubtitle> {
        events
            .iter()
            .filter_map(|event| match event {
                PipelineEvent::Interim(interim) => Some(interim.clone()),
                _ => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn interim_is_emitted_before_final_subtitle() {
        let history = Arc::new(MemoryHistory::default());
        let (sink, events) = collecting_sink();
        let pipeline = Pipeline::new(
            Arc::new(FakeAsr { fail: false }),
            Arc::new(FakeTranslator { fail: false }),
            history.clone(),
            sink,
            default_segmenter_config(),
            "auto".into(),
            "zh-CN".into(),
            None,
        );
        let (source, factory) = source_pair(speech_then_silence());
        pipeline.start(1, source, factory).unwrap();
        wait_idle(&pipeline.shared_state()).await;

        let events = events.lock().unwrap();
        let interim_index = events
            .iter()
            .position(|event| matches!(event, PipelineEvent::Interim(_)))
            .expect("应发出临时字幕事件");
        let subtitle_index = events
            .iter()
            .position(|event| matches!(event, PipelineEvent::Subtitle(_)))
            .expect("应发出最终字幕事件");
        assert!(interim_index < subtitle_index);

        let interims = interim_events(&events);
        assert_eq!(interims.len(), 1);
        let interim = &interims[0];
        assert_eq!(interim.session_id, 1);
        assert_eq!(interim.interim_id, 1);
        assert_eq!(interim.original, "hello world");
        assert_eq!(interim.detected_lang.as_deref(), Some("en"));
        assert!(interim.ts_ms > 0);
        assert!(interim.duration_ms >= 500);
    }

    struct SlowAsr {
        entered: Arc<tokio::sync::Notify>,
        delay: Duration,
    }

    #[async_trait]
    impl AsrProvider for SlowAsr {
        fn name(&self) -> &'static str {
            "slow_asr"
        }
        async fn transcribe(&self, _input: AsrInput) -> AppResult<AsrOutput> {
            self.entered.notify_one();
            tokio::time::sleep(self.delay).await;
            Ok(AsrOutput {
                text: " late text ".into(),
                detected_language: Some("en".into()),
            })
        }
    }

    struct SlowTranslator {
        entered: Arc<tokio::sync::Notify>,
        delay: Duration,
    }

    #[async_trait]
    impl TranslateProvider for SlowTranslator {
        fn name(&self) -> &'static str {
            "slow_translate"
        }
        async fn translate(&self, req: TranslateRequest) -> AppResult<TranslateOutput> {
            self.entered.notify_one();
            tokio::time::sleep(self.delay).await;
            Ok(TranslateOutput {
                text: format!("译:{}", req.text),
                detected_source: Some("en".into()),
            })
        }
    }

    #[tokio::test]
    async fn stop_during_in_flight_asr_writes_nothing_and_allows_restart() {
        let entered = Arc::new(tokio::sync::Notify::new());
        let asr_entered = entered.clone();
        let providers = ProviderFactory {
            asr: Arc::new(move |_| {
                Arc::new(SlowAsr {
                    entered: asr_entered.clone(),
                    delay: Duration::from_millis(150),
                }) as Arc<dyn AsrProvider>
            }),
            translate: Arc::new(|_| {
                Arc::new(FakeTranslator { fail: false }) as Arc<dyn TranslateProvider>
            }),
        };
        let history = Arc::new(MemoryHistory::default());
        let (sink, events) = collecting_sink();
        let service = PipelineService::new(
            history.clone(),
            sink,
            providers,
            source_factory(speech_then_silence),
        );

        service.start(&Settings::default()).await.unwrap();
        entered.notified().await;
        let stopped = service.stop().await.unwrap();
        assert!(!stopped.running);
        assert_eq!(stopped.phase, PipelinePhase::Idle);

        {
            let mem = history.inner.lock().unwrap();
            assert!(mem.segments.is_empty(), "停止后不应再写入字幕段");
            assert_eq!(mem.end_calls, 1);
            assert!(mem.sessions[0].1);
        }
        {
            let events = events.lock().unwrap();
            assert!(!events
                .iter()
                .any(|event| matches!(event, PipelineEvent::Subtitle(_))));
            assert!(interim_events(&events).is_empty());
        }

        // 停止返回后立刻可以开始新会话。
        let restarted = service.start(&Settings::default()).await.unwrap();
        assert!(restarted.running);
        assert_eq!(restarted.session_id, Some(2));
        let stopped_again = service.stop().await.unwrap();
        assert_eq!(stopped_again.phase, PipelinePhase::Idle);
        assert_eq!(history.inner.lock().unwrap().end_calls, 2);
    }

    #[tokio::test]
    async fn stop_during_in_flight_translation_writes_nothing_and_allows_restart() {
        let entered = Arc::new(tokio::sync::Notify::new());
        let translate_entered = entered.clone();
        let providers = ProviderFactory {
            asr: Arc::new(|_| Arc::new(FakeAsr { fail: false }) as Arc<dyn AsrProvider>),
            translate: Arc::new(move |_| {
                Arc::new(SlowTranslator {
                    entered: translate_entered.clone(),
                    delay: Duration::from_millis(150),
                }) as Arc<dyn TranslateProvider>
            }),
        };
        let history = Arc::new(MemoryHistory::default());
        let (sink, events) = collecting_sink();
        let service = PipelineService::new(
            history.clone(),
            sink,
            providers,
            source_factory(speech_then_silence),
        );

        service.start(&Settings::default()).await.unwrap();
        entered.notified().await;
        let stopped = service.stop().await.unwrap();
        assert!(!stopped.running);
        assert_eq!(stopped.phase, PipelinePhase::Idle);

        {
            let mem = history.inner.lock().unwrap();
            assert!(mem.segments.is_empty(), "翻译中停止不应写入字幕段");
            assert_eq!(mem.end_calls, 1);
            assert!(mem.sessions[0].1);
        }
        {
            let events = events.lock().unwrap();
            assert!(!events
                .iter()
                .any(|event| matches!(event, PipelineEvent::Subtitle(_))));
        }

        let restarted = service.start(&Settings::default()).await.unwrap();
        assert!(restarted.running);
        assert_eq!(restarted.session_id, Some(2));
        let stopped_again = service.stop().await.unwrap();
        assert_eq!(stopped_again.phase, PipelinePhase::Idle);
        assert_eq!(history.inner.lock().unwrap().end_calls, 2);
    }

    /// 在 `add_segment` 内阻塞的历史库，用于模拟「提交进行中收到停止」。
    struct BlockingHistory {
        inner: MemoryHistory,
        entered: Arc<tokio::sync::Notify>,
        release: Arc<(Mutex<bool>, std::sync::Condvar)>,
    }

    impl HistoryStore for BlockingHistory {
        fn create_session(&self, source_lang: &str, target_lang: &str) -> AppResult<i64> {
            self.inner.create_session(source_lang, target_lang)
        }

        fn end_session(&self, session_id: i64) -> AppResult<()> {
            self.inner.end_session(session_id)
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
            self.entered.notify_one();
            let (lock, condvar) = &*self.release;
            let mut released = lock.lock().unwrap();
            while !*released {
                released = condvar.wait(released).unwrap();
            }
            drop(released);
            self.inner.add_segment(
                session_id,
                ts_ms,
                original,
                translated,
                detected_lang,
                duration_ms,
                latency_ms,
            )
        }

        fn list_sessions(&self) -> AppResult<Vec<SessionSummary>> {
            self.inner.list_sessions()
        }

        fn session_segments(&self, session_id: i64) -> AppResult<Vec<SubtitleSegment>> {
            self.inner.session_segments(session_id)
        }
        fn session_segments_page(
            &self,
            session_id: i64,
            limit: u32,
            offset: u32,
        ) -> AppResult<Vec<SubtitleSegment>> {
            self.inner.session_segments_page(session_id, limit, offset)
        }
        fn segment(&self, segment_id: i64) -> AppResult<SubtitleSegment> {
            self.inner.segment(segment_id)
        }
        fn previous_segments(
            &self,
            session_id: i64,
            before_segment_id: i64,
            limit: u32,
        ) -> AppResult<Vec<SubtitleSegment>> {
            self.inner
                .previous_segments(session_id, before_segment_id, limit)
        }
        fn update_segment_translation(
            &self,
            segment_id: i64,
            translated: Option<&str>,
        ) -> AppResult<()> {
            self.inner
                .update_segment_translation(segment_id, translated)
        }
        fn delete_session(&self, session_id: i64) -> AppResult<()> {
            self.inner.delete_session(session_id)
        }

        fn set_session_favorite(&self, session_id: i64, favorite: bool) -> AppResult<()> {
            self.inner.set_session_favorite(session_id, favorite)
        }

        fn delete_segment(&self, segment_id: i64) -> AppResult<()> {
            self.inner.delete_segment(segment_id)
        }

        fn clear_all(&self) -> AppResult<()> {
            self.inner.clear_all()
        }

        fn session_markdown(&self, session_id: i64) -> AppResult<String> {
            self.inner.session_markdown(session_id)
        }

        fn session_srt(&self, session_id: i64) -> AppResult<String> {
            self.inner.session_srt(session_id)
        }

        fn session_vtt(&self, session_id: i64) -> AppResult<String> {
            self.inner.session_vtt(session_id)
        }

        fn rename_session(&self, session_id: i64, title: Option<&str>) -> AppResult<()> {
            self.inner.rename_session(session_id, title)
        }

        fn search_sessions(
            &self,
            query: &str,
        ) -> AppResult<Vec<crate::domain::subtitle::SessionSearchResult>> {
            self.inner.search_sessions(query)
        }

        fn end_stale_sessions(&self) -> AppResult<()> {
            self.inner.end_stale_sessions()
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 3)]
    async fn stop_waits_for_in_flight_commit_and_keeps_segment_and_event_consistent() {
        let entered = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let history = Arc::new(BlockingHistory {
            inner: MemoryHistory::default(),
            entered: entered.clone(),
            release: release.clone(),
        });
        let (sink, events) = collecting_sink();
        let pipeline = Arc::new(Pipeline::new(
            Arc::new(FakeAsr { fail: false }),
            Arc::new(FakeTranslator { fail: false }),
            history.clone(),
            sink,
            default_segmenter_config(),
            "auto".into(),
            "zh-CN".into(),
            None,
        ));
        let (source, factory) = source_pair(speech_then_silence());
        pipeline.start(1, source, factory).unwrap();

        // 进入 add_segment 时 worker 正持有提交门。
        entered.notified().await;
        let stop_handle = {
            let pipeline = pipeline.clone();
            tokio::spawn(async move { pipeline.stop().await.unwrap() })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!stop_handle.is_finished(), "停止应等待提交门内的落库完成");

        let (lock, condvar) = &*release;
        *lock.lock().unwrap() = true;
        condvar.notify_all();

        let state = stop_handle.await.unwrap();
        assert_eq!(state.phase, PipelinePhase::Idle);
        assert!(!state.running);
        {
            let mem = history.inner.inner.lock().unwrap();
            assert_eq!(mem.segments.len(), 1, "提交中的分段应完整写入");
            assert_eq!(mem.end_calls, 1);
        }
        {
            let events = events.lock().unwrap();
            assert!(
                has_subtitle(&events, "hello world", Some("译:hello world")),
                "落库后必须同步发出对应字幕事件"
            );
        }
    }

    #[tokio::test]
    async fn service_pause_resume_keeps_session_alive_and_stop_finalizes_once() {
        let opens = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let factory_opens = opens.clone();
        let sources: SourceFactory = Arc::new(move |_, _| {
            factory_opens.fetch_add(1, Ordering::SeqCst);
            Ok(Box::new(EndlessSource {
                stopped: Arc::new(AtomicBool::new(false)),
            }) as Box<dyn AudioSource + Send>)
        });
        let history = Arc::new(MemoryHistory::default());
        let (sink, events) = collecting_sink();
        let service = PipelineService::new(history.clone(), sink, fake_providers(), sources);

        let started = service.start(&Settings::default()).await.unwrap();
        assert_eq!(started.phase, PipelinePhase::Listening);
        assert_eq!(started.session_id, Some(1));
        assert_eq!(opens.load(Ordering::SeqCst), 1);

        let paused = service.pause().await.unwrap();
        assert_eq!(paused.phase, PipelinePhase::Paused);
        assert!(paused.running);
        assert_eq!(paused.session_id, Some(1));
        assert_eq!(
            service.pause().await.unwrap().phase,
            PipelinePhase::Paused,
            "重复暂停应保持暂停态"
        );
        assert_eq!(opens.load(Ordering::SeqCst), 1, "暂停不应重新打开音源");
        {
            let mem = history.inner.lock().unwrap();
            assert_eq!(mem.end_calls, 0, "暂停不能结束会话");
            assert!(!mem.sessions[0].1);
        }

        let resumed = service.resume().await.unwrap();
        assert_eq!(resumed.phase, PipelinePhase::Listening);
        assert!(resumed.running);
        assert_eq!(resumed.session_id, Some(1));
        assert_eq!(opens.load(Ordering::SeqCst), 2, "继续应为同一会话新建采集");
        assert_eq!(
            service.resume().await.unwrap().phase,
            PipelinePhase::Listening,
            "运行中重复继续应无副作用"
        );

        let stopped = service.stop().await.unwrap();
        assert_eq!(stopped.phase, PipelinePhase::Idle);
        assert!(!stopped.running);
        {
            let mem = history.inner.lock().unwrap();
            assert_eq!(mem.end_calls, 1);
            assert!(mem.sessions[0].1);
        }
        let events = events.lock().unwrap();
        assert!(events.iter().any(
            |event| matches!(event, PipelineEvent::State(s) if s.phase == PipelinePhase::Paused)
        ));
    }

    #[tokio::test]
    async fn pause_and_resume_when_idle_are_noops() {
        let history = Arc::new(MemoryHistory::default());
        let (sink, _events) = collecting_sink();
        let service =
            PipelineService::new(history, sink, fake_providers(), endless_source_factory());
        assert_eq!(service.state(), PipelineState::idle());
        assert_eq!(service.pause().await.unwrap(), PipelineState::idle());
        assert_eq!(service.resume().await.unwrap(), PipelineState::idle());
    }

    #[tokio::test]
    async fn stop_while_paused_finalizes_session_once() {
        let history = Arc::new(MemoryHistory::default());
        let (sink, _events) = collecting_sink();
        let service = PipelineService::new(
            history.clone(),
            sink,
            fake_providers(),
            endless_source_factory(),
        );
        service.start(&Settings::default()).await.unwrap();
        let paused = service.pause().await.unwrap();
        assert_eq!(paused.phase, PipelinePhase::Paused);

        let stopped = service.stop().await.unwrap();
        assert_eq!(stopped.phase, PipelinePhase::Idle);
        assert!(!stopped.running);
        {
            let mem = history.inner.lock().unwrap();
            assert_eq!(mem.end_calls, 1);
            assert!(mem.sessions[0].1);
        }
        let stopped_again = service.stop().await.unwrap();
        assert_eq!(stopped_again.phase, PipelinePhase::Idle);
        assert_eq!(history.inner.lock().unwrap().end_calls, 1);
    }

    #[tokio::test]
    async fn worker_does_not_overwrite_paused_state_while_segment_in_flight() {
        let entered = Arc::new(tokio::sync::Notify::new());
        let asr_entered = entered.clone();
        let providers = ProviderFactory {
            asr: Arc::new(move |_| {
                Arc::new(SlowAsr {
                    entered: asr_entered.clone(),
                    delay: Duration::from_millis(120),
                }) as Arc<dyn AsrProvider>
            }),
            translate: Arc::new(|_| {
                Arc::new(FakeTranslator { fail: false }) as Arc<dyn TranslateProvider>
            }),
        };
        let sources: SourceFactory = Arc::new(|_, _| {
            Ok(Box::new(OneSegmentSource {
                step: 0,
                stopped: Arc::new(AtomicBool::new(false)),
            }) as Box<dyn AudioSource + Send>)
        });
        let history = Arc::new(MemoryHistory::default());
        let (sink, _events) = collecting_sink();
        let service = PipelineService::new(history.clone(), sink, providers, sources);

        service.start(&Settings::default()).await.unwrap();
        entered.notified().await;
        let paused = service.pause().await.unwrap();
        assert_eq!(paused.phase, PipelinePhase::Paused);

        // 等待在途识别与翻译完成：状态必须保持暂停，不被 worker 改回 listening。
        tokio::time::sleep(Duration::from_millis(300)).await;
        let state = service.state();
        assert_eq!(state.phase, PipelinePhase::Paused);
        assert!(state.running);
        assert_eq!(state.session_id, Some(1));
        {
            let mem = history.inner.lock().unwrap();
            assert_eq!(mem.end_calls, 0);
            assert_eq!(mem.segments.len(), 1, "在途分段应完整落库");
        }

        let stopped = service.stop().await.unwrap();
        assert_eq!(stopped.phase, PipelinePhase::Idle);
        assert_eq!(history.inner.lock().unwrap().end_calls, 1);
    }

    #[tokio::test]
    async fn worker_passes_last_two_completed_pairs_as_context() {
        let recorder = Arc::new(RecordingTranslator::default());
        let translate_recorder = recorder.clone();
        let providers = ProviderFactory {
            asr: Arc::new({
                let asr = Arc::new(SequenceAsr::new(&[
                    "first line",
                    "second line",
                    "third line",
                ]));
                move |_| asr.clone() as Arc<dyn AsrProvider>
            }),
            translate: Arc::new(move |_| translate_recorder.clone() as Arc<dyn TranslateProvider>),
        };
        let history = Arc::new(MemoryHistory::default());
        let (sink, _events) = collecting_sink();
        let service = PipelineService::new(
            history.clone(),
            sink,
            providers,
            source_factory(|| multi_segment_chunks(3)),
        );
        service.start(&Settings::default()).await.unwrap();
        wait_idle(&service.shared_state()).await;

        let requests = recorder.requests.lock().unwrap();
        assert_eq!(requests.len(), 3);
        assert!(requests[0].context.is_empty());
        assert_eq!(requests[1].context, vec!["first line => 译:first line"]);
        assert_eq!(
            requests[2].context,
            vec![
                "first line => 译:first line",
                "second line => 译:second line"
            ]
        );
        drop(requests);
        let mem = history.inner.lock().unwrap();
        assert_eq!(mem.segments.len(), 3);
        assert_eq!(mem.segments[2].translated.as_deref(), Some("译:third line"));
    }

    #[tokio::test]
    async fn worker_filters_boilerplate_and_duplicate_lines_before_translation() {
        let recorder = Arc::new(RecordingTranslator::default());
        let translate_recorder = recorder.clone();
        let providers = ProviderFactory {
            asr: Arc::new({
                let asr = Arc::new(SequenceAsr::new(&[
                    "Thank you.",
                    "hello world",
                    "HELLO WORLD",
                    "哈哈哈哈",
                ]));
                move |_| asr.clone() as Arc<dyn AsrProvider>
            }),
            translate: Arc::new(move |_| translate_recorder.clone() as Arc<dyn TranslateProvider>),
        };
        let history = Arc::new(MemoryHistory::default());
        let (sink, events) = collecting_sink();
        let service = PipelineService::new(
            history.clone(),
            sink,
            providers,
            source_factory(|| multi_segment_chunks(4)),
        );
        service.start(&Settings::default()).await.unwrap();
        wait_idle(&service.shared_state()).await;

        let requests = recorder.requests.lock().unwrap();
        assert_eq!(requests.len(), 1, "过滤后的文本才进入翻译");
        assert_eq!(requests[0].text, "hello world");
        drop(requests);
        let mem = history.inner.lock().unwrap();
        assert_eq!(mem.segments.len(), 1);
        assert_eq!(mem.segments[0].original, "hello world");
        drop(mem);
        let events = events.lock().unwrap();
        assert_eq!(interim_events(&events).len(), 1);
    }

    #[tokio::test]
    async fn retranslate_segment_uses_prior_context_updates_db_and_maps_errors() {
        let recorder = Arc::new(RecordingTranslator::default());
        let translate_recorder = recorder.clone();
        let providers = ProviderFactory {
            asr: Arc::new(|_| Arc::new(FakeAsr { fail: false }) as Arc<dyn AsrProvider>),
            translate: Arc::new(move |_| translate_recorder.clone() as Arc<dyn TranslateProvider>),
        };
        let history = Arc::new(MemoryHistory::default());
        let session = history.create_session("auto", "zh-CN").unwrap();
        let first = history
            .add_segment(session, 1_000, "first", Some("一"), Some("en"), 500, 10)
            .unwrap();
        let second = history
            .add_segment(session, 2_000, "second", Some("二"), Some("en"), 500, 10)
            .unwrap();
        let third = history
            .add_segment(session, 3_000, "third", None, Some("en"), 500, 10)
            .unwrap();
        assert!(first < second && second < third);
        let (sink, _events) = collecting_sink();
        let service = PipelineService::new(
            history.clone(),
            sink,
            providers,
            source_factory(speech_then_silence),
        );

        let updated = service
            .retranslate_segment(third, &TranslationSettings::default())
            .await
            .unwrap();
        assert_eq!(updated.id, third);
        assert_eq!(updated.translated.as_deref(), Some("译:third"));
        assert_eq!(
            history.segment(third).unwrap().translated.as_deref(),
            Some("译:third")
        );
        {
            let requests = recorder.requests.lock().unwrap();
            assert_eq!(requests.len(), 1);
            assert_eq!(requests[0].text, "third");
            assert_eq!(requests[0].context, vec!["first => 一", "second => 二"]);
        }

        // 缺失的字幕段返回 NotFound。
        let missing = service
            .retranslate_segment(9999, &TranslationSettings::default())
            .await;
        assert!(matches!(missing, Err(AppError::NotFound(_))));

        // 服务商失败时数据库保持不变。
        let fourth = history
            .add_segment(session, 4_000, "fourth", None, Some("en"), 500, 10)
            .unwrap();
        let failing = {
            let translate: TranslateFactory = Arc::new(|_| {
                Arc::new(RecordingTranslator {
                    fail: true,
                    ..Default::default()
                }) as Arc<dyn TranslateProvider>
            });
            ProviderFactory {
                asr: Arc::new(|_| Arc::new(FakeAsr { fail: false }) as Arc<dyn AsrProvider>),
                translate,
            }
        };
        let (sink, _events) = collecting_sink();
        let failing_service = PipelineService::new(
            history.clone(),
            sink,
            failing,
            source_factory(speech_then_silence),
        );
        let err = failing_service
            .retranslate_segment(fourth, &TranslationSettings::default())
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Provider { .. }));
        assert_eq!(history.segment(fourth).unwrap().translated, None);
    }

    #[tokio::test]
    async fn worker_sends_glossary_prompt_to_asr() {
        let inputs = Arc::new(Mutex::new(Vec::new()));
        let asr_inputs = inputs.clone();
        let providers = ProviderFactory {
            asr: Arc::new(move |_| {
                Arc::new(CapturingAsr {
                    inputs: asr_inputs.clone(),
                    reply: "bonjour",
                }) as Arc<dyn AsrProvider>
            }),
            translate: Arc::new(|_| {
                Arc::new(FakeTranslator { fail: false }) as Arc<dyn TranslateProvider>
            }),
        };
        let history = Arc::new(MemoryHistory::default());
        let (sink, _events) = collecting_sink();
        let service = PipelineService::new(
            history.clone(),
            sink,
            providers,
            source_factory(speech_then_silence),
        );
        let mut settings = Settings::default();
        settings.translation.glossary = "bonjour = 你好".into();
        service.start(&settings).await.unwrap();
        wait_idle(&service.shared_state()).await;

        let captured = inputs.lock().unwrap();
        assert_eq!(captured.len(), 1);
        assert_eq!(captured[0].prompt.as_deref(), Some("bonjour = 你好"));
        drop(captured);
        assert_eq!(history.inner.lock().unwrap().segments.len(), 1);
    }

    #[tokio::test]
    async fn test_asr_receives_glossary_prompt_and_does_not_filter_result() {
        let inputs = Arc::new(Mutex::new(Vec::new()));
        let asr_inputs = inputs.clone();
        let providers = ProviderFactory {
            asr: Arc::new(move |_| {
                Arc::new(CapturingAsr {
                    inputs: asr_inputs.clone(),
                    reply: " Thank you. ",
                }) as Arc<dyn AsrProvider>
            }),
            translate: Arc::new(|_| {
                Arc::new(FakeTranslator { fail: false }) as Arc<dyn TranslateProvider>
            }),
        };
        let history = Arc::new(MemoryHistory::default());
        let (sink, _events) = collecting_sink();
        let service = PipelineService::new(
            history,
            sink,
            providers,
            source_factory(speech_then_silence),
        );
        let mut settings = Settings::default();
        settings.translation.glossary = "  Shio = 汐 \n\n OpenAI = OpenAI ".into();
        let output = service.test_asr(&settings).await.unwrap();
        assert_eq!(output.text, " Thank you. ", "test_asr 不应经过幻觉过滤");
        let captured = inputs.lock().unwrap();
        assert_eq!(captured.len(), 1);
        assert_eq!(
            captured[0].prompt.as_deref(),
            Some("Shio = 汐\nOpenAI = OpenAI")
        );
    }
}
