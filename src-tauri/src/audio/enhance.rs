//! 音频增强：80Hz 高通、自适应谱门降噪（STFT，支持 16k/48k 等任意采样率）、平滑自动增益与限幅。
//! `EnhancedSource` 包装任意 `AudioSource`，在采集输出（16k 单声道）上依次应用增强；原始质量录音在 `set_raw_recorder` 转发给内层采集源，拿到的是增强前的原始采样。
use crate::audio::{AudioSource, RawAudioSink};
use crate::domain::error::AppResult;
use std::collections::VecDeque;
use std::f32::consts::PI;
use std::sync::Arc;
const HIGH_PASS_HZ: f32 = 80.0; const NOISE_FLOOR_GAIN: f32 = 0.06; const NOISE_OVER_SUBTRACTION: f32 = 2.0;
const AGC_TARGET_RMS: f32 = 0.1; const AGC_MAX_GAIN: f32 = 8.0; const AGC_MIN_GAIN: f32 = 0.5; const AGC_SILENCE_FLOOR: f32 = 1e-4;
const LIMITER_THRESHOLD: f32 = 0.9; const LIMITER_CEILING: f32 = 0.98;
/// 二阶 Butterworth 高通滤波器（80Hz），转置直接 II 型。
struct HighPass { b0: f32, b1: f32, b2: f32, a1: f32, a2: f32, z1: f32, z2: f32 }
impl HighPass {
    fn new(sample_rate: u32, cutoff_hz: f32) -> Self {
        let rate = sample_rate.max(1) as f32; let w0 = 2.0 * PI * cutoff_hz.min(rate * 0.45) / rate;
        let (cos, alpha) = (w0.cos(), w0.sin() / (2.0 * std::f32::consts::FRAC_1_SQRT_2)); let a0 = 1.0 + alpha;
        Self { b0: ((1.0 + cos) / 2.0) / a0, b1: (-(1.0 + cos)) / a0, b2: ((1.0 + cos) / 2.0) / a0, a1: (-2.0 * cos) / a0, a2: (1.0 - alpha) / a0, z1: 0.0, z2: 0.0 }
    }
    fn process(&mut self, samples: &mut [f32]) {
        for sample in samples.iter_mut() {
            let (x, y) = (*sample, self.b0 * *sample + self.z1);
            self.z1 = self.b1 * x - self.a1 * y + self.z2; self.z2 = self.b2 * x - self.a2 * y; *sample = y;
        }
    }
}
/// 原地基 2 复数 FFT（输入长度必须是 2 的幂）。
fn fft(re: &mut [f32], im: &mut [f32], inverse: bool) {
    let n = re.len(); debug_assert_eq!(n, im.len()); debug_assert!(n.is_power_of_two());
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1; while j & bit != 0 { j ^= bit; bit >>= 1; } j ^= bit;
        if i < j { re.swap(i, j); im.swap(i, j); }
    }
    let mut len = 2usize;
    while len <= n {
        let angle = (if inverse { 2.0 } else { -2.0 }) * PI / len as f32; let (wlen_re, wlen_im) = (angle.cos(), angle.sin());
        for start in (0..n).step_by(len) {
            let (mut w_re, mut w_im) = (1.0f32, 0.0f32);
            for k in 0..len / 2 {
                let h = start + k + len / 2; let (u_re, u_im) = (re[start + k], im[start + k]);
                let (v_re, v_im) = (re[h] * w_re - im[h] * w_im, re[h] * w_im + im[h] * w_re);
                re[start + k] = u_re + v_re; im[start + k] = u_im + v_im; re[h] = u_re - v_re; im[h] = u_im - v_im;
                let next_re = w_re * wlen_re - w_im * wlen_im; w_im = w_re * wlen_im + w_im * wlen_re; w_re = next_re;
            }
        }
        len <<= 1;
    }
    if inverse { let scale = 1.0 / n as f32; for value in re.iter_mut() { *value *= scale; } for value in im.iter_mut() { *value *= scale; } }
}
/// 自适应谱门降噪：50% 重叠 sqrt-Hann 窗 STFT，按频点跟踪噪声底并施加 Wiener 型增益，带增益平滑抑制音乐噪声。
struct SpectralGate {
    fft_size: usize, hop: usize, window: Vec<f32>, input: VecDeque<f32>, output: VecDeque<f32>, noise: Vec<f32>, gain: Vec<f32>, overlap: Vec<f32>, frames: u64, re: Vec<f32>, im: Vec<f32>,
}
impl SpectralGate {
    fn new(sample_rate: u32) -> Self {
        // 16k 下 512 点 ≈ 32ms；32k 以上用 1024 点保持时间分辨率与频率分辨率的平衡。
        let fft_size = if sample_rate >= 32_000 { 1024 } else { 512 };
        let window: Vec<f32> = (0..fft_size).map(|i| (0.5 * (1.0 - (2.0 * PI * i as f32 / fft_size as f32).cos())).sqrt()).collect();
        let bins = fft_size / 2 + 1;
        Self { fft_size, hop: fft_size / 2, window, input: VecDeque::new(), output: VecDeque::new(), noise: vec![0.0; bins], gain: vec![1.0; bins], overlap: vec![0.0; fft_size], frames: 0, re: vec![0.0; fft_size], im: vec![0.0; fft_size] }
    }
    fn process(&mut self, input: &[f32]) -> Vec<f32> {
        let wanted = input.len(); self.input.extend(input.iter().copied());
        while self.input.len() >= self.fft_size { let frame: Vec<f32> = self.input.drain(..self.fft_size).collect(); self.process_frame(&frame); }
        (0..wanted).map(|_| self.output.pop_front().unwrap_or(0.0)).collect()
    }
    fn process_frame(&mut self, frame: &[f32]) {
        let n = self.fft_size; for i in 0..n { self.re[i] = frame[i] * self.window[i]; self.im[i] = 0.0; } fft(&mut self.re, &mut self.im, false);
        let (bins, first) = (n / 2 + 1, self.frames == 0); self.frames += 1;
        for k in 0..bins {
            let mag = (self.re[k] * self.re[k] + self.im[k] * self.im[k]).sqrt(); let noise = self.noise[k];
            let updated = if first { mag.max(1e-4) } else if mag < noise { noise * 0.8 + mag * 0.2 } else { (noise * 1.0005 + mag.min(noise * 4.0) * 0.0005).max(1e-4) };
            self.noise[k] = updated.max(1e-4);
            let threshold = self.noise[k] * NOISE_OVER_SUBTRACTION;
            let target = if mag <= threshold { NOISE_FLOOR_GAIN } else { (1.0 - threshold / mag).clamp(NOISE_FLOOR_GAIN, 1.0) };
            let previous = self.gain[k]; let smoothed = if target > previous { previous * 0.5 + target * 0.5 } else { previous * 0.8 + target * 0.2 }; self.gain[k] = smoothed.clamp(NOISE_FLOOR_GAIN, 1.0);
        }
        for k in 0..n { let gain = self.gain[if k <= n / 2 { k } else { n - k }]; self.re[k] *= gain; self.im[k] *= gain; }
        fft(&mut self.re, &mut self.im, true);
        for i in 0..n { self.overlap[i] += self.re[i] * self.window[i]; }
        for i in 0..self.hop { self.output.push_back(self.overlap[i]); }
        self.overlap.copy_within(self.hop..n, 0); self.overlap[n - self.hop..].fill(0.0);
    }
}
/// 自动增益：10ms 块 RMS 包络 + 目标电平 + 软限幅；静音段不放大并让增益回落。
struct AutoGain { block_len: usize, block: Vec<f32>, env: f32, gain: f32, silent: bool }
fn soft_limit(x: f32) -> f32 {
    let magnitude = x.abs(); if magnitude <= LIMITER_THRESHOLD { return x; }
    let span = LIMITER_CEILING - LIMITER_THRESHOLD;
    (LIMITER_THRESHOLD + span * ((magnitude - LIMITER_THRESHOLD) / span).tanh()).copysign(x)
}
impl AutoGain {
    fn new(sample_rate: u32) -> Self { let block_len = ((sample_rate / 100) as usize).max(16); Self { block_len, block: Vec::with_capacity(block_len), env: 0.0, gain: 1.0, silent: false } }
    fn process(&mut self, samples: &mut [f32]) {
        let mut i = 0;
        while i < samples.len() {
            let take = (self.block_len - self.block.len()).min(samples.len() - i); let start = i;
            self.block.extend_from_slice(&samples[i..i + take]); i += take;
            let complete = self.block.len() == self.block_len; if complete { self.update(); }
            let gain = if self.silent { 1.0 } else { self.gain };
            for (dst, raw) in samples[start..i].iter_mut().zip(self.block.iter()) { *dst = soft_limit(*raw * gain); }
            if complete { self.block.clear(); }
        }
    }
    fn update(&mut self) {
        let rms = (self.block.iter().map(|v| v * v).sum::<f32>() / self.block.len() as f32).sqrt();
        self.silent = rms < AGC_SILENCE_FLOOR;
        if self.silent { self.gain += (1.0 - self.gain) * 0.1; self.env *= 0.95; return; }
        self.env = if self.env <= 0.0 { rms } else if rms > self.env { self.env * 0.7 + rms * 0.3 } else { self.env * 0.95 + rms * 0.05 };
        let desired = (AGC_TARGET_RMS / self.env.max(1e-5)).clamp(AGC_MIN_GAIN, AGC_MAX_GAIN);
        self.gain += (desired - self.gain) * 0.1;
    }
}
/// 状态化音频增强器：按顺序应用高通 → 降噪 → 自动增益，逐块处理保持跨块状态连续。
pub struct AudioEnhancer { high_pass: HighPass, gate: Option<SpectralGate>, auto_gain: Option<AutoGain> }
impl AudioEnhancer {
    pub fn new(sample_rate: u32, noise_suppression: bool, auto_gain: bool) -> Self { Self { high_pass: HighPass::new(sample_rate, HIGH_PASS_HZ), gate: noise_suppression.then(|| SpectralGate::new(sample_rate)), auto_gain: auto_gain.then(|| AutoGain::new(sample_rate)) } }
    /// 原地处理一块采样；输出长度与输入一致。
    pub fn process(&mut self, samples: &mut [f32]) {
        if samples.is_empty() { return; }
        self.high_pass.process(samples);
        if let Some(gate) = &mut self.gate { let gated = gate.process(samples); samples.copy_from_slice(&gated); }
        if let Some(agc) = &mut self.auto_gain { agc.process(samples); }
    }
}
/// 包装采集源并应用音频增强；原始录音接口转发给内层采集源（拿到增强前、重采样前的原始采样）。
pub struct EnhancedSource { inner: Box<dyn AudioSource + Send>, enhancer: AudioEnhancer }
impl EnhancedSource {
    pub fn new(inner: Box<dyn AudioSource + Send>, noise_suppression: bool, auto_gain: bool) -> Self { Self { inner, enhancer: AudioEnhancer::new(crate::audio::pcm::TARGET_SAMPLE_RATE, noise_suppression, auto_gain) } }
}
impl AudioSource for EnhancedSource {
    fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> {
        match self.inner.next_chunk()? { Some(mut chunk) => { self.enhancer.process(&mut chunk); Ok(Some(chunk)) }, None => Ok(None) }
    }
    fn stop(&mut self) { self.inner.stop(); }
    fn native_sample_rate(&self) -> u32 { self.inner.native_sample_rate() }
    fn supports_raw_recording(&self) -> bool { self.inner.supports_raw_recording() }
    fn set_raw_recorder(&mut self, recorder: Arc<dyn RawAudioSink>) { self.inner.set_raw_recorder(recorder); }
}
#[cfg(test)]
mod tests {
    use super::*; use crate::audio::pcm::{rms, TARGET_SAMPLE_RATE}; fn sine(rate: u32, freq: f32, seconds: f32, amp: f32) -> Vec<f32> { (0..(rate as f32 * seconds) as usize).map(|i| (2.0 * PI * freq * i as f32 / rate as f32).sin() * amp).collect() }
    fn noise(len: usize, amp: f32) -> Vec<f32> { let mut state: u32 = 0x9e37_79b9; (0..len).map(|_| { state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (((state >> 8) as f32 / (1u32 << 24) as f32) * 2.0 - 1.0) * amp }).collect() } fn process_all(enhancer: &mut AudioEnhancer, input: &[f32], chunk: usize) -> Vec<f32> { let mut out = Vec::with_capacity(input.len()); for part in input.chunks(chunk) { let mut block = part.to_vec(); enhancer.process(&mut block); out.extend(block); } out }
    #[test] fn enhancer_filters_denoises_limits_and_delegates() {
        let low = sine(TARGET_SAMPLE_RATE, 50.0, 0.6, 0.5); let filtered = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, false), &low, 320); let speech = sine(TARGET_SAMPLE_RATE, 1_000.0, 0.6, 0.5); let kept = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, false), &speech, 320);
        assert!(rms(&filtered[3_200..]) < rms(&low[3_200..]) * 0.4 && (rms(&kept[3_200..]) - rms(&speech[3_200..])).abs() < rms(&speech[3_200..]) * 0.1);
        let background = noise(16_000, 0.04); let quiet = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, true, false), &background, 320); assert!(rms(&quiet[8_000..]) < rms(&background[8_000..]) * 0.5);
        let mut denoiser = AudioEnhancer::new(TARGET_SAMPLE_RATE, true, false); let _ = process_all(&mut denoiser, &noise(16_000, 0.04), 320); let tone = sine(TARGET_SAMPLE_RATE, 1_000.0, 1.0, 0.3); let mixed: Vec<f32> = tone.iter().zip(noise(16_000, 0.04)).map(|(t, n)| t + n).collect(); let out = process_all(&mut denoiser, &mixed, 320); let hi = noise(48_000, 0.04);
        assert!(rms(&out[4_000..12_000]) > rms(&tone[4_000..12_000]) * 0.7 && rms(&out[4_000..12_000]) < rms(&mixed[4_000..12_000]) * 1.1 && rms(&process_all(&mut AudioEnhancer::new(48_000, true, false), &hi, 480)[24_000..]) < rms(&hi[24_000..]) * 0.5);
        let amplified = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, true), &sine(TARGET_SAMPLE_RATE, 440.0, 2.5, 0.02), 320); let silent_out = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, true), &vec![0.0f32; 8_000], 320); let limited = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, true), &sine(TARGET_SAMPLE_RATE, 440.0, 1.0, 1.5), 320);
        assert!((rms(&amplified[amplified.len() - 3_200..]) - AGC_TARGET_RMS).abs() < 0.03 && silent_out.iter().all(|v| v.abs() < 1e-3) && limited.iter().all(|v| v.is_finite() && v.abs() <= LIMITER_CEILING + 1e-4));
        struct Fake(Vec<Vec<f32>>, bool); impl AudioSource for Fake { fn next_chunk(&mut self) -> AppResult<Option<Vec<f32>>> { Ok(if self.1 { None } else { self.0.pop() }) } fn stop(&mut self) { self.1 = true; } fn native_sample_rate(&self) -> u32 { 48_000 } fn supports_raw_recording(&self) -> bool { true } }
        let mut source = EnhancedSource::new(Box::new(Fake(vec![vec![0.2f32; 480]], false)), true, true); let chunk = source.next_chunk().unwrap().expect("chunk"); assert!(source.native_sample_rate() == 48_000 && source.supports_raw_recording() && chunk.len() == 480 && chunk.iter().all(|v| v.is_finite())); source.stop(); assert!(source.next_chunk().unwrap().is_none());
    }
}
