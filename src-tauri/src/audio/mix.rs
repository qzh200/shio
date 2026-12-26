//! 系统回环 + 麦克风混音采集源：两路各自采集并推入有界通道，按 20ms tick 时间对齐相加。
use crate::audio::pcm::TARGET_SAMPLE_RATE;
use crate::audio::{open_source, AudioSource};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;
use crate::runtime_stats::RuntimeStats;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, TryRecvError};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
const TICK_SAMPLES: usize = TARGET_SAMPLE_RATE as usize * 20 / 1000;
const CHANNEL_CAPACITY: usize = 16;
const WAIT_LIMIT: Duration = Duration::from_millis(500);
struct CaptureChannel {
    rx: Receiver<Vec<f32>>,
    alive: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}
impl CaptureChannel {
    fn spawn(name: &'static str, kind: AudioSourceKind, device_id: Option<String>, stop: Arc<AtomicBool>) -> AppResult<Self> {
        let mut source = open_source(kind, device_id.as_deref())?;
        let (tx, rx) = sync_channel::<Vec<f32>>(CHANNEL_CAPACITY);
        let alive = Arc::new(AtomicBool::new(true));
        let thread_alive = alive.clone();
        let thread = std::thread::Builder::new()
            .name(name.into())
            .spawn(move || {
                loop {
                    if stop.load(Ordering::SeqCst) {
                        source.stop();
                        break;
                    }
                    match source.next_chunk() {
                        Ok(Some(chunk)) => {
                            if chunk.is_empty() {
                                continue;
                            }
                            // 接收端来不及消费时丢弃当前块，通道保持有界。
                            let _ = tx.try_send(chunk);
                        }
                        Ok(None) => break,
                        Err(err) => {
                            log::warn!("{name} 采集失败：{err}");
                            break;
                        }
                    }
                }
                thread_alive.store(false, Ordering::SeqCst);
            })
            .map_err(|err| AppError::Audio(format!("无法启动混音采集线程：{err}")))?;
        Ok(Self { rx, alive, thread: Some(thread) })
    }
    fn drain_into(&self, buf: &mut VecDeque<f32>) -> bool {
        let mut got = false;
        loop {
            match self.rx.try_recv() {
                Ok(chunk) => {
                    buf.extend(chunk);
                    got = true;
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.alive.store(false, Ordering::SeqCst);
                    break;
                }
            }
        }
        got
    }
    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }
    fn join(&mut self) {
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
pub struct MixedSource {
    loopback: CaptureChannel,
    mic: CaptureChannel,
    stop: Arc<AtomicBool>,
    mic_gain: f32,
    runtime: Arc<RuntimeStats>,
    stopped: bool,
    loop_buf: VecDeque<f32>,
    mic_buf: VecDeque<f32>,
}
impl MixedSource {
    pub fn open(
        loopback_device_id: Option<&str>,
        mic_device_id: Option<&str>,
        mic_gain: f32,
        runtime: Arc<RuntimeStats>,
    ) -> AppResult<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let mut loopback = CaptureChannel::spawn("shio-mix-loopback", AudioSourceKind::Loopback, loopback_device_id.map(str::to_string), stop.clone())?;
        let mic = match CaptureChannel::spawn("shio-mix-mic", AudioSourceKind::Microphone, mic_device_id.map(str::to_string), stop.clone()) {
            Ok(mic) => mic,
            Err(err) => {
                stop.store(true, Ordering::SeqCst);
                loopback.join();
                return Err(err);
            }
        };
        Ok(Self {
            loopback,
            mic,
            stop,
            mic_gain: mic_gain.clamp(0.0, 2.0),
            runtime,
            stopped: false,
            loop_buf: VecDeque::new(),
            mic_buf: VecDeque::new(),
        })
    }
}
impl AudioSource for MixedSource {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
        if self.stopped {
            return Ok(None);
        }
        self.loopback.drain_into(&mut self.loop_buf);
        self.mic.drain_into(&mut self.mic_buf);
        // 两路都存活时等双方各有一块数据再出 tick，避免起始延迟导致内容错位；任一路退出后只用存活的一路。
        let deadline = Instant::now() + WAIT_LIMIT;
        loop {
            let wait_loop = self.loopback.is_alive() && self.loop_buf.is_empty();
            let wait_mic = self.mic.is_alive() && self.mic_buf.is_empty();
            if !wait_loop && !wait_mic {
                break;
            }
            if !self.loopback.is_alive() && !self.mic.is_alive() {
                return Ok(None);
            }
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(2).min(deadline.saturating_duration_since(now)));
            self.loopback.drain_into(&mut self.loop_buf);
            self.mic.drain_into(&mut self.mic_buf);
        }
        if self.loop_buf.is_empty() && self.mic_buf.is_empty() {
            if !self.loopback.is_alive() && !self.mic.is_alive() {
                return Ok(None);
            }
            return Ok(Some(vec![0.0; TICK_SAMPLES]));
        }
        let gain = if self.runtime.mic_muted.load(Ordering::SeqCst) { 0.0 } else { self.mic_gain };
        let mut out = vec![0.0f32; TICK_SAMPLES];
        let loop_n = self.loop_buf.len().min(TICK_SAMPLES);
        for (dst, src) in out.iter_mut().zip(self.loop_buf.drain(..loop_n)) {
            *dst += src;
        }
        let mic_n = self.mic_buf.len().min(TICK_SAMPLES);
        if gain != 0.0 {
            for (dst, src) in out.iter_mut().zip(self.mic_buf.drain(..mic_n)) {
                *dst += src * gain;
            }
        } else {
            self.mic_buf.drain(..mic_n);
        }
        for value in &mut out {
            *value = value.clamp(-1.0, 1.0);
        }
        Ok(Some(out))
    }
    fn stop(&mut self) {
        self.stopped = true;
        self.stop.store(true, Ordering::SeqCst);
        self.loopback.join();
        self.mic.join();
    }
}
