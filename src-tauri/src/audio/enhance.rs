//! 音频增强：80Hz 高通、自适应谱门降噪（STFT，支持 16k/48k 等任意采样率）、平滑自动增益与限幅。
use std::collections::VecDeque;
use std::f32::consts::PI;
const HIGH_PASS_HZ: f32 = 80.0; const NOISE_FLOOR_GAIN: f32 = 0.06; const NOISE_OVER_SUBTRACTION: f32 = 2.0;
const AGC_TARGET_RMS: f32 = 0.1; const AGC_MAX_GAIN: f32 = 8.0; const AGC_MIN_GAIN: f32 = 0.5; const AGC_SILENCE_FLOOR: f32 = 1e-4;
const LIMITER_THRESHOLD: f32 = 0.9; const LIMITER_CEILING: f32 = 0.98;
const NOISE_WINDOW_SECS: f32 = 1.5; const FLATNESS_THRESHOLD: f32 = 0.3;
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
/// 自适应谱门降噪：50% 重叠 sqrt-Hann 窗 STFT；噪声底取最近约 1.5s 内噪声类帧的逐频点幅度滑动最小值，避免首帧污染。
struct SpectralGate {
    fft_size: usize, hop: usize, window: Vec<f32>, input: VecDeque<f32>, frame: Vec<f32>, primed: bool,
    output: VecDeque<f32>, noise: Vec<f32>, gain: Vec<f32>, overlap: Vec<f32>, mags: Vec<f32>, re: Vec<f32>, im: Vec<f32>,
    history: Vec<VecDeque<(u64, f32)>>, frames: u64, window_frames: usize,
}
impl SpectralGate {
    fn new(sample_rate: u32) -> Self {
        // 16k 下 512 点 ≈ 32ms；32k 以上用 1024 点保持时间分辨率与频率分辨率的平衡。
        let fft_size = if sample_rate >= 32_000 { 1024 } else { 512 };
        let hop = fft_size / 2;
        let window: Vec<f32> = (0..fft_size).map(|i| (0.5 * (1.0 - (2.0 * PI * i as f32 / fft_size as f32).cos())).sqrt()).collect();
        let bins = fft_size / 2 + 1;
        let window_frames = ((sample_rate as f32 * NOISE_WINDOW_SECS) / hop as f32).ceil() as usize;
        Self {
            fft_size, hop, window, input: VecDeque::new(), frame: vec![0.0; fft_size], primed: false,
            // 预置一帧长度的延迟，保证任意分块下输出与输入等长且连续；16k 下首帧为 32ms 零样本。
            output: VecDeque::from(vec![0.0; fft_size]), noise: vec![1e-4; bins], gain: vec![1.0; bins], overlap: vec![0.0; fft_size],
            mags: vec![0.0; bins], re: vec![0.0; fft_size], im: vec![0.0; fft_size],
            history: (0..bins).map(|_| VecDeque::new()).collect(), frames: 0, window_frames: window_frames.max(32),
        }
    }
    fn process(&mut self, input: &[f32]) -> Vec<f32> {
        let wanted = input.len(); self.input.extend(input.iter().copied());
        loop {
            let needed = if self.primed { self.hop } else { self.fft_size };
            if self.input.len() < needed { break; }
            if self.primed {
                self.frame.copy_within(self.hop.., 0);
                for slot in &mut self.frame[self.fft_size - self.hop..] { *slot = self.input.pop_front().expect("input length checked"); }
            } else {
                for slot in self.frame.iter_mut() { *slot = self.input.pop_front().expect("input length checked"); }
                self.primed = true;
            }
            self.process_frame();
        }
        (0..wanted).map(|_| self.output.pop_front().unwrap_or(0.0)).collect()
    }
    fn process_frame(&mut self) {
        let n = self.fft_size; let bins = n / 2 + 1;
        for i in 0..n { self.re[i] = self.frame[i] * self.window[i]; self.im[i] = 0.0; }
        fft(&mut self.re, &mut self.im, false);
        for k in 0..bins { self.mags[k] = (self.re[k] * self.re[k] + self.im[k] * self.im[k]).sqrt(); }
        let arith = self.mags.iter().sum::<f32>() / bins as f32;
        let flatness = if arith > 1e-9 { (self.mags.iter().map(|m| (*m + 1e-12).ln()).sum::<f32>() / bins as f32).exp() / arith } else { 0.0 };
        // 稳态纯音等低平坦度帧不参与噪声底估计，避免把持续音当噪声压到 6%。
        let noise_like = arith > 1e-9 && flatness >= FLATNESS_THRESHOLD;
        let frame_id = self.frames; self.frames += 1;
        let min_id = frame_id.saturating_sub(self.window_frames as u64 - 1);
        for k in 0..bins {
            let dq = &mut self.history[k];
            while dq.front().is_some_and(|&(id, _)| id < min_id) { dq.pop_front(); }
            if noise_like {
                let mag = self.mags[k];
                while dq.back().is_some_and(|&(_, value)| value >= mag) { dq.pop_back(); }
                dq.push_back((frame_id, mag));
            }
            if let Some(&(_, value)) = dq.front() { self.noise[k] = value.max(1e-4); }
        }
        for k in 0..bins {
            let mag = self.mags[k]; let threshold = self.noise[k] * NOISE_OVER_SUBTRACTION;
            let target = if mag <= threshold { NOISE_FLOOR_GAIN } else { (1.0 - threshold / mag).clamp(NOISE_FLOOR_GAIN, 1.0) };
            let previous = self.gain[k]; let smoothed = if target > previous { previous * 0.5 + target * 0.5 } else { previous * 0.8 + target * 0.2 };
            self.gain[k] = smoothed.clamp(NOISE_FLOOR_GAIN, 1.0);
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
#[cfg(test)]
mod tests {
    use super::*; use crate::audio::pcm::{rms, TARGET_SAMPLE_RATE}; fn sine(rate: u32, freq: f32, seconds: f32, amp: f32) -> Vec<f32> { (0..(rate as f32 * seconds) as usize).map(|i| (2.0 * PI * freq * i as f32 / rate as f32).sin() * amp).collect() }
    fn noise(len: usize, amp: f32) -> Vec<f32> { let mut state: u32 = 0x9e37_79b9; (0..len).map(|_| { state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223); (((state >> 8) as f32 / (1u32 << 24) as f32) * 2.0 - 1.0) * amp }).collect() } fn process_all(enhancer: &mut AudioEnhancer, input: &[f32], chunk: usize) -> Vec<f32> { let mut out = Vec::with_capacity(input.len()); for part in input.chunks(chunk) { let mut block = part.to_vec(); enhancer.process(&mut block); out.extend(block); } out }
    fn zero_count(samples: &[f32]) -> usize { samples.iter().filter(|v| **v == 0.0).count() }
    #[test] fn enhancer_filters_denoises_and_limits() {
        let low = sine(TARGET_SAMPLE_RATE, 50.0, 0.6, 0.5); let filtered = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, false), &low, 320); let speech = sine(TARGET_SAMPLE_RATE, 1_000.0, 0.6, 0.5); let kept = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, false), &speech, 320);
        assert!(rms(&filtered[3_200..]) < rms(&low[3_200..]) * 0.4 && (rms(&kept[3_200..]) - rms(&speech[3_200..])).abs() < rms(&speech[3_200..]) * 0.1);
        let background = noise(16_000, 0.04); let quiet = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, true, false), &background, 320); assert!(rms(&quiet[8_000..]) < rms(&background[8_000..]) * 0.85);
        let mut denoiser = AudioEnhancer::new(TARGET_SAMPLE_RATE, true, false); let _ = process_all(&mut denoiser, &noise(16_000, 0.04), 320); let tone = sine(TARGET_SAMPLE_RATE, 1_000.0, 1.0, 0.3); let mixed: Vec<f32> = tone.iter().zip(noise(16_000, 0.04)).map(|(t, n)| t + n).collect(); let out = process_all(&mut denoiser, &mixed, 320); let hi = noise(48_000, 0.04);
        assert!(rms(&out[4_000..12_000]) > rms(&tone[4_000..12_000]) * 0.7 && rms(&out[4_000..12_000]) < rms(&mixed[4_000..12_000]) * 1.1 && rms(&process_all(&mut AudioEnhancer::new(48_000, true, false), &hi, 480)[24_000..]) < rms(&hi[24_000..]) * 0.85);
        let amplified = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, true), &sine(TARGET_SAMPLE_RATE, 440.0, 2.5, 0.02), 320); let silent_out = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, true), &vec![0.0f32; 8_000], 320); let limited = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, false, true), &sine(TARGET_SAMPLE_RATE, 440.0, 1.0, 1.5), 320);
        assert!((rms(&amplified[amplified.len() - 3_200..]) - AGC_TARGET_RMS).abs() < 0.03 && silent_out.iter().all(|v| v.abs() < 1e-3) && limited.iter().all(|v| v.is_finite() && v.abs() <= LIMITER_CEILING + 1e-4));
    }
    #[test] fn gate_keeps_output_length_continuity_and_pitch() {
        let tone = sine(TARGET_SAMPLE_RATE, 1_000.0, 1.5, 0.3); let background = noise(16_000, 0.04);
        for input in [&tone, &background] {
            let out = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, true, false), input, 320);
            assert_eq!(out.len(), input.len()); let primed = &out[512..]; let zeros = zero_count(primed);
            assert!(zeros * 100 < primed.len(), "unexpected zero fraction {zeros}/{}", primed.len());
        }
        let out = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, true, false), &tone, 320); let steady = &out[2_000..18_000];
        let crossings = steady.windows(2).filter(|pair| (pair[0] >= 0.0) != (pair[1] >= 0.0)).count();
        assert!((crossings as i32 - 2_000).abs() < 100, "unexpected 1kHz zero crossings: {crossings}");
    }
    #[test] fn gate_does_not_seed_noise_floor_from_first_frame() {
        let tone = sine(TARGET_SAMPLE_RATE, 1_000.0, 1.2, 0.3);
        let out = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, true, false), &tone, 320); let tail = out.len() - 8_000;
        assert!(rms(&out[tail..]) >= rms(&tone[tail..]) * 0.5, "continuous tone was gated: {} vs {}", rms(&out[tail..]), rms(&tone[tail..]));
    }
    #[test] fn enhancer_keeps_test_speech_intelligible() {
        let (decoded, rate) = crate::audio::pcm::decode_wav_mono(include_bytes!("../../assets/test_speech.wav")).expect("decode test speech");
        let input = crate::audio::pcm::resample(&decoded, rate, TARGET_SAMPLE_RATE);
        let out = process_all(&mut AudioEnhancer::new(TARGET_SAMPLE_RATE, true, true), &input, 320);
        assert_eq!(out.len(), input.len()); let primed = &out[512..];
        // 语音自带数字静音，只统计非静音输入被谱门打成零洞的比例。
        let holes = primed.iter().zip(&input[512..]).filter(|(out, input)| **input != 0.0 && **out == 0.0).count();
        assert!(holes * 100 < primed.len(), "unexpected zero holes {holes}/{}", primed.len());
        let ratio = rms(&out) / rms(&input); // AGC 目标 0.1 相对该语音 RMS≈0.03 约为 3.1x
        assert!((0.3..=3.2).contains(&ratio), "unexpected output/input RMS ratio {ratio}");
    }
}
