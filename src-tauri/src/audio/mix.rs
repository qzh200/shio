//! 混音采集源：系统回环 + 麦克风（可选 NLMS 回声消除），以及多路采集源（多进程/多设备）混合。
//! 两路/多路各自采集并推入有界通道，按 20ms tick 时间对齐相加。
use crate::audio::pcm::TARGET_SAMPLE_RATE;
use crate::audio::{open_source, AudioSource};
use crate::domain::error::{AppError, AppResult};
use crate::domain::settings::AudioSourceKind;
use crate::runtime_stats::RuntimeStats;
use std::collections::VecDeque;
use std::sync::{atomic::{AtomicBool, Ordering}, mpsc::{sync_channel, Receiver, TryRecvError}, Arc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
const TICK_SAMPLES: usize = TARGET_SAMPLE_RATE as usize * 20 / 1000; const CHANNEL_CAPACITY: usize = 16;
const WAIT_LIMIT: Duration = Duration::from_millis(500); const ECHO_TAPS: usize = 256; const ECHO_STEP: f32 = 0.5;
/// 归一化最小均方（NLMS）自适应回声消除器：以回环（扬声器）采样为参考，估计麦克风里的回声并减去。
pub struct EchoCanceller { weights: Vec<f32>, reference: Vec<f32>, pos: usize, step: f32 }
impl EchoCanceller {
    pub fn new(taps: usize, step: f32) -> Self { let taps = taps.max(1); Self { weights: vec![0.0; taps], reference: vec![0.0; taps], pos: 0, step: step.clamp(0.01, 1.0) } }
    /// 处理一个 tick：`reference` 为回环采样，`mic` 为麦克风采样；返回去除回声后的麦克风残差（长度与 `mic` 相同）。
    pub fn process(&mut self, reference: &[f32], mic: &[f32]) -> Vec<f32> {
        let (taps, mut out) = (self.weights.len(), Vec::with_capacity(mic.len()));
        for (i, &m) in mic.iter().enumerate() {
            self.reference[self.pos] = reference.get(i).copied().unwrap_or(0.0);
            let (mut y, mut norm) = (0.0f32, 0.0f32);
            for k in 0..taps { let x = self.reference[(self.pos + taps - k) % taps]; y += self.weights[k] * x; norm += x * x; }
            let e = m - y; let gain = self.step * e / (norm + 1e-4);
            for k in 0..taps { self.weights[k] += gain * self.reference[(self.pos + taps - k) % taps]; }
            self.pos = (self.pos + 1) % taps; out.push(e);
        }
        out }
}
struct CaptureChannel { rx: Receiver<Vec<f32>>, alive: Arc<AtomicBool>, thread: Option<JoinHandle<()>> }
impl CaptureChannel {
    fn spawn(name: &str, kind: AudioSourceKind, device_id: Option<String>, stop: Arc<AtomicBool>) -> AppResult<Self> {
        let source = open_source(kind, device_id.as_deref())?;
        Self::spawn_source(name, source, stop)
    }
    fn spawn_source(name: &str, mut source: Box<dyn AudioSource + Send>, stop: Arc<AtomicBool>) -> AppResult<Self> {
        let (tx, rx) = sync_channel::<Vec<f32>>(CHANNEL_CAPACITY); let alive = Arc::new(AtomicBool::new(true)); let thread_alive = alive.clone(); let thread_name = name.to_string();
        let thread = std::thread::Builder::new().name(format!("shio-mix-{name}")).spawn(move || {
            loop {
                if stop.load(Ordering::SeqCst) { source.stop(); break; }
                match source.next_chunk() {
                    // 接收端来不及消费时丢弃当前块，通道保持有界。
                    Ok(Some(chunk)) => if !chunk.is_empty() { let _ = tx.try_send(chunk); },
                    Ok(None) => break,
                    Err(err) => { log::warn!("{thread_name} 采集失败：{err}"); break; }
                }
            }
            thread_alive.store(false, Ordering::SeqCst);
        }).map_err(|err| AppError::Audio(format!("无法启动混音采集线程：{err}")))?;
        Ok(Self { rx, alive, thread: Some(thread) })
    }
    fn drain_into(&self, buf: &mut VecDeque<f32>) -> bool {
        let mut got = false;
        loop {
            match self.rx.try_recv() {
                Ok(chunk) => { buf.extend(chunk); got = true; }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => { self.alive.store(false, Ordering::SeqCst); break; }
            }
        }
        got
    }
    fn is_alive(&self) -> bool { self.alive.load(Ordering::SeqCst) }
    fn join(&mut self) { if let Some(thread) = self.thread.take() { let _ = thread.join(); } }
}
fn take_tick(buf: &mut VecDeque<f32>) -> Vec<f32> { let count = buf.len().min(TICK_SAMPLES); buf.drain(..count).collect() }
pub struct MixedSource {
    loopback: CaptureChannel, mic: CaptureChannel, stop: Arc<AtomicBool>, mic_gain: f32, runtime: Arc<RuntimeStats>, echo: Option<EchoCanceller>,
    stopped: bool, loop_buf: VecDeque<f32>, mic_buf: VecDeque<f32>,
}
impl MixedSource {
    pub fn open(loopback_device_id: Option<&str>, mic_device_id: Option<&str>, mic_gain: f32, echo_cancel: bool, runtime: Arc<RuntimeStats>) -> AppResult<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let mut loopback = CaptureChannel::spawn("loopback", AudioSourceKind::Loopback, loopback_device_id.map(str::to_string), stop.clone())?;
        let mic = match CaptureChannel::spawn("mic", AudioSourceKind::Microphone, mic_device_id.map(str::to_string), stop.clone()) {
            Ok(mic) => mic,
            Err(err) => { stop.store(true, Ordering::SeqCst); loopback.join(); return Err(err); }
        };
        Ok(Self { loopback, mic, stop, mic_gain: mic_gain.clamp(0.0, 2.0), runtime, echo: echo_cancel.then(|| EchoCanceller::new(ECHO_TAPS, ECHO_STEP)), stopped: false, loop_buf: VecDeque::new(), mic_buf: VecDeque::new() })
    }
}
impl AudioSource for MixedSource {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
        if self.stopped { return Ok(None); }
        self.loopback.drain_into(&mut self.loop_buf); self.mic.drain_into(&mut self.mic_buf);
        // 两路都存活时等双方各有一块数据再出 tick，避免起始延迟导致内容错位；任一路退出后只用存活的一路。
        let deadline = Instant::now() + WAIT_LIMIT;
        loop {
            if !(self.loopback.is_alive() && self.loop_buf.is_empty()) && !(self.mic.is_alive() && self.mic_buf.is_empty()) { break; }
            if !self.loopback.is_alive() && !self.mic.is_alive() { return Ok(None); }
            let now = Instant::now(); if now >= deadline { break; }
            std::thread::sleep(Duration::from_millis(2).min(deadline.saturating_duration_since(now)));
            self.loopback.drain_into(&mut self.loop_buf); self.mic.drain_into(&mut self.mic_buf);
        }
        if self.loop_buf.is_empty() && self.mic_buf.is_empty() {
            return if !self.loopback.is_alive() && !self.mic.is_alive() { Ok(None) } else { Ok(Some(vec![0.0; TICK_SAMPLES])) };
        }
        let (loop_samples, mic_samples) = (take_tick(&mut self.loop_buf), take_tick(&mut self.mic_buf)); let mut out = vec![0.0f32; TICK_SAMPLES];
        for (dst, src) in out.iter_mut().zip(loop_samples.iter()) { *dst += *src; }
        let gain = if self.runtime.mic_muted.load(Ordering::SeqCst) { 0.0 } else { self.mic_gain };
        // 回声消除始终基于原始麦克风信号自适应（静音时也保持滤波器跟踪），再按增益叠加残差。
        let residual = match self.echo.as_mut() { Some(canceller) => canceller.process(&loop_samples, &mic_samples), None => mic_samples };
        if gain != 0.0 { for (dst, src) in out.iter_mut().zip(residual.iter()) { *dst += *src * gain; } }
        for value in &mut out { *value = value.clamp(-1.0, 1.0); } Ok(Some(out))
    }
    fn stop(&mut self) { self.stopped = true; self.stop.store(true, Ordering::SeqCst); self.loopback.join(); self.mic.join(); }
}
/// 多路采集源混合：每个源独立线程采集，按 20ms tick 对齐相加（用于同名多开的多个进程）。
pub struct MultiSource { channels: Vec<CaptureChannel>, stop: Arc<AtomicBool>, stopped: bool, bufs: Vec<VecDeque<f32>> }
impl MultiSource {
    pub fn open(sources: Vec<Box<dyn AudioSource + Send>>) -> AppResult<Self> {
        if sources.is_empty() { return Err(AppError::Audio("没有可混合的音频采集源".into())); }
        let stop = Arc::new(AtomicBool::new(false)); let mut channels: Vec<CaptureChannel> = Vec::with_capacity(sources.len());
        for (index, source) in sources.into_iter().enumerate() {
            match CaptureChannel::spawn_source(&format!("source-{index}"), source, stop.clone()) {
                Ok(channel) => channels.push(channel),
                Err(err) => { stop.store(true, Ordering::SeqCst); for channel in &mut channels { channel.join(); } return Err(err); }
            }
        }
        let bufs = (0..channels.len()).map(|_| VecDeque::new()).collect();
        Ok(Self { channels, stop, stopped: false, bufs })
    }
}
impl AudioSource for MultiSource {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
        if self.stopped { return Ok(None); }
        for (channel, buf) in self.channels.iter().zip(self.bufs.iter_mut()) { channel.drain_into(buf); }
        let deadline = Instant::now() + WAIT_LIMIT;
        loop {
            if self.channels.iter().all(|channel| !channel.is_alive()) {
                if self.bufs.iter().all(VecDeque::is_empty) { return Ok(None); }
                break;
            }
            if !self.channels.iter().zip(self.bufs.iter()).any(|(channel, buf)| channel.is_alive() && buf.is_empty()) { break; }
            let now = Instant::now(); if now >= deadline { break; }
            std::thread::sleep(Duration::from_millis(2).min(deadline.saturating_duration_since(now)));
            for (channel, buf) in self.channels.iter().zip(self.bufs.iter_mut()) { channel.drain_into(buf); }
        }
        if self.bufs.iter().all(VecDeque::is_empty) {
            return if self.channels.iter().all(|channel| !channel.is_alive()) { Ok(None) } else { Ok(Some(vec![0.0; TICK_SAMPLES])) };
        }
        let mut out = vec![0.0f32; TICK_SAMPLES];
        for buf in &mut self.bufs { let count = buf.len().min(TICK_SAMPLES); for (dst, src) in out.iter_mut().zip(buf.drain(..count)) { *dst += src; } }
        for value in &mut out { *value = value.clamp(-1.0, 1.0); } Ok(Some(out))
    }
    fn stop(&mut self) { self.stopped = true; self.stop.store(true, Ordering::SeqCst); for channel in &mut self.channels { channel.join(); } }
}
#[cfg(test)]
mod tests {
    use super::*; use crate::audio::pcm::rms; fn noise(len: usize) -> Vec<f32> { let mut state: u32 = 0x1234_5678; (0..len).map(|_| { state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); ((state >> 8) as f32 / (1u32 << 24) as f32) * 2.0 - 1.0 }).collect() }
    #[test] fn echo_canceller_reduces_echo_preserves_speech_and_short_chunks() {
        let (total, reference) = (32_000, noise(32_000)); let mic: Vec<f32> = (0..total).map(|n| (if n >= 3 { 0.6 * reference[n - 3] } else { 0.0 }) + if n >= 11 { 0.35 * reference[n - 11] } else { 0.0 }).collect();
        let (mut canceller, mut residual) = (EchoCanceller::new(64, 0.8), Vec::with_capacity(total)); for start in (0..total).step_by(160) { let end = (start + 160).min(total); residual.extend(canceller.process(&reference[start..end], &mic[start..end])); }
        let speech: Vec<f32> = (0..8_000).map(|i| (i as f32 * 0.11).sin() * 0.3).collect(); let out = EchoCanceller::new(64, 0.5).process(&noise(8_000), &speech); let short = EchoCanceller::new(16, 0.5).process(&[0.5, -0.5], &[0.1, 0.2, 0.3]);
        assert!(residual.len() == mic.len() && rms(&residual[total / 2..]) < rms(&mic[total / 2..]) * 0.1 && rms(&out[4_000..]) > rms(&speech[4_000..]) * 0.8 && short.len() == 3 && short.iter().all(|v| v.is_finite()));
    }
    struct FakeSource { chunks: VecDeque<AppResult<Option<Vec<f32>>>>, stopped: Arc<AtomicBool>, gate: Option<Arc<AtomicBool>> }
    impl FakeSource {
        fn build(chunks: Vec<AppResult<Option<Vec<f32>>>>) -> Box<dyn AudioSource + Send> { Box::new(Self { chunks: chunks.into(), stopped: Arc::new(AtomicBool::new(false)), gate: None }) }
        fn blocked(gate: Arc<AtomicBool>) -> Box<dyn AudioSource + Send> { Box::new(Self { chunks: VecDeque::new(), stopped: Arc::new(AtomicBool::new(false)), gate: Some(gate) }) }
    }
    impl AudioSource for FakeSource {
        fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
            if let Some(gate) = &self.gate { while !gate.load(Ordering::SeqCst) && !self.stopped.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_millis(2)); } return Ok(None); }
            if self.stopped.load(Ordering::SeqCst) { return Ok(None); }
            match self.chunks.pop_front() { Some(item) => item, None => Ok(None) }
        }
        fn stop(&mut self) { self.stopped.store(true, Ordering::SeqCst); }
    }
    fn wait_dead(channel: &CaptureChannel) { for _ in 0..200 { if !channel.is_alive() { return; } std::thread::sleep(Duration::from_millis(2)); } panic!("channel thread did not finish"); }
    fn mixed(loop_chunks: Vec<AppResult<Option<Vec<f32>>>>, mic_chunks: Vec<AppResult<Option<Vec<f32>>>>, gain: f32, echo: bool, runtime: Arc<RuntimeStats>) -> MixedSource {
        let stop = Arc::new(AtomicBool::new(false));
        let loopback = CaptureChannel::spawn_source("loopback", FakeSource::build(loop_chunks), stop.clone()).unwrap();
        let mic = CaptureChannel::spawn_source("mic", FakeSource::build(mic_chunks), stop.clone()).unwrap();
        MixedSource { loopback, mic, stop, mic_gain: gain, runtime, echo: echo.then(|| EchoCanceller::new(16, 0.5)), stopped: false, loop_buf: VecDeque::new(), mic_buf: VecDeque::new() }
    }
    #[test] fn capture_channel_streams_errors_stops_and_disconnects() {
        let stop = Arc::new(AtomicBool::new(false));
        let channel = CaptureChannel::spawn_source("a", FakeSource::build(vec![Ok(Some(vec![1.0, 2.0])), Ok(Some(vec![])), Ok(None)]), stop).unwrap();
        let mut buf = VecDeque::new();
        for _ in 0..200 { if channel.drain_into(&mut buf) && buf.len() >= 2 { break; } std::thread::sleep(Duration::from_millis(2)); }
        wait_dead(&channel);
        assert_eq!(buf.into_iter().collect::<Vec<_>>(), vec![1.0, 2.0]);
        let channel = CaptureChannel::spawn_source("err", FakeSource::build(vec![Err(AppError::Audio("boom".into()))]), Arc::new(AtomicBool::new(false))).unwrap();
        wait_dead(&channel);
        assert!(!channel.is_alive());
        let stop = Arc::new(AtomicBool::new(true));
        let channel = CaptureChannel::spawn_source("stopped", FakeSource::build(vec![Ok(Some(vec![9.0]))]), stop).unwrap();
        wait_dead(&channel);
        let mut buf = VecDeque::new();
        assert!(!channel.drain_into(&mut buf));
        let stop = Arc::new(AtomicBool::new(false));
        assert!(matches!(CaptureChannel::spawn("mix", AudioSourceKind::Mix, None, stop.clone()), Err(AppError::Validation(_))));
        assert!(matches!(CaptureChannel::spawn("process", AudioSourceKind::Process, None, stop), Err(AppError::Validation(_))));
        let mut channel = CaptureChannel::spawn_source("join", FakeSource::build(vec![Ok(None)]), Arc::new(AtomicBool::new(false))).unwrap();
        channel.join(); channel.join();
    }
    #[test] fn mixed_source_mixes_gain_mute_echo_timeout_and_stop() {
        let tick = TICK_SAMPLES;
        let (lo, mic) = (vec![0.6f32; tick], vec![0.4f32; tick]);
        let mut source = mixed(vec![Ok(Some(lo.clone())), Ok(None)], vec![Ok(Some(mic.clone())), Ok(None)], 0.5, false, Arc::new(RuntimeStats::default()));
        let out = source.next_chunk().unwrap().unwrap();
        assert_eq!(out.len(), tick);
        assert!((out[0] - 0.8).abs() < 1e-6);
        assert_eq!(source.next_chunk().unwrap(), None);
        assert_eq!(source.next_chunk().unwrap(), None);
        source.stop();
        // 静音与回声消除分支
        let runtime = Arc::new(RuntimeStats::default());
        runtime.mic_muted.store(true, Ordering::SeqCst);
        let mut source = mixed(vec![Ok(Some(vec![0.5f32; tick])), Ok(None)], vec![Ok(Some(vec![0.5f32; tick])), Ok(None)], 1.0, true, runtime.clone());
        let out = source.next_chunk().unwrap().unwrap();
        assert!((out[0] - 0.5).abs() < 1e-6);
        source.stop();
        // 增益为 0 且未静音
        let mut source = mixed(vec![Ok(Some(vec![0.9f32; tick])), Ok(None)], vec![Ok(Some(vec![0.9f32; tick])), Ok(None)], 0.0, false, Arc::new(RuntimeStats::default()));
        assert!((source.next_chunk().unwrap().unwrap()[0] - 0.9).abs() < 1e-6);
        source.stop();
        // 饱和到 [-1, 1]
        let mut source = mixed(vec![Ok(Some(vec![0.9f32; tick])), Ok(None)], vec![Ok(Some(vec![0.9f32; tick])), Ok(None)], 2.0, false, Arc::new(RuntimeStats::default()));
        assert_eq!(source.next_chunk().unwrap().unwrap()[0], 1.0);
        source.stop();
        // 只有一路存活
        let mut source = mixed(vec![Ok(Some(vec![0.3f32; tick])), Ok(None)], vec![Ok(None)], 1.0, false, Arc::new(RuntimeStats::default()));
        assert_eq!(source.next_chunk().unwrap().unwrap()[0], 0.3);
        source.stop();
        // 两路都存活但暂时没有数据：等待超时后输出静音 tick
        let gate = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let loopback = CaptureChannel::spawn_source("loopback", FakeSource::blocked(gate.clone()), stop.clone()).unwrap();
        let mic = CaptureChannel::spawn_source("mic", FakeSource::blocked(gate.clone()), stop.clone()).unwrap();
        let mut source = MixedSource { loopback, mic, stop, mic_gain: 1.0, runtime: Arc::new(RuntimeStats::default()), echo: None, stopped: false, loop_buf: VecDeque::new(), mic_buf: VecDeque::new() };
        let out = source.next_chunk().unwrap().unwrap();
        assert_eq!((out.len(), out.iter().all(|v| *v == 0.0)), (tick, true));
        gate.store(true, Ordering::SeqCst);
        source.stop();
    }
    #[test] fn multi_source_combines_channels_and_handles_empty_or_dead_inputs() {
        assert!(matches!(MultiSource::open(vec![]), Err(AppError::Audio(_))));
        let tick = TICK_SAMPLES;
        let mut multi = MultiSource::open(vec![FakeSource::build(vec![Ok(Some(vec![0.6f32; tick])), Ok(None)]), FakeSource::build(vec![Ok(Some(vec![0.6f32; tick])), Ok(None)])]).unwrap();
        let out = multi.next_chunk().unwrap().unwrap();
        assert_eq!(out.len(), tick);
        assert_eq!(out[0], 1.0);
        assert_eq!(multi.next_chunk().unwrap(), None);
        assert_eq!(multi.next_chunk().unwrap(), None);
        multi.stop();
        let mut multi = MultiSource::open(vec![FakeSource::build(vec![Ok(Some(vec![0.2f32; tick])), Ok(None)])]).unwrap();
        assert_eq!(multi.next_chunk().unwrap().unwrap()[0], 0.2);
        multi.stop();
        let gate = Arc::new(AtomicBool::new(false));
        let mut multi = MultiSource::open(vec![FakeSource::blocked(gate.clone())]).unwrap();
        let out = multi.next_chunk().unwrap().unwrap();
        assert_eq!((out.len(), out[0]), (tick, 0.0));
        gate.store(true, Ordering::SeqCst);
        multi.stop();
    }
}
