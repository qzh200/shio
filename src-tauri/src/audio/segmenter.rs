//! 基于帧能量的 VAD 分段器：把连续 PCM 流切分为语音段。
use crate::audio::pcm::rms;
use std::collections::VecDeque;
const PRE_ROLL_MS: u32 = 250;
const SPLIT_WINDOW_MS: u32 = 600;
/// 环境噪声底取最近 3 秒帧能量的滑动最小值，阈值取噪声底的 1.8 倍且不低于用户设定阈值。
const NOISE_FLOOR_WINDOW_MS: u32 = 3000;
const NOISE_FLOOR_FACTOR: f32 = 1.8;
#[derive(Clone, Debug, PartialEq)]
pub struct SegmenterConfig {
    pub sample_rate: u32,
    pub silence_ms: u32,
    pub min_speech_ms: u32,
    pub max_segment_ms: u32,
    pub threshold: f32,
}
struct Speech {
    buf: Vec<f32>,
    speech_ms: u32,
    silence_run_ms: u32,
    /// 最近若干帧的 (缓冲区结束位置, RMS)，用于在最长时长前寻找最低能量切分点。
    levels: VecDeque<(usize, f32)>,
}
pub struct Segmenter {
    config: SegmenterConfig,
    frame_len: usize,
    frame_ms: u32,
    max_samples: usize,
    pre_roll_samples: usize,
    split_window_samples: usize,
    level_history: usize,
    floor_window: usize,
    frame_index: u64,
    floor_levels: VecDeque<(u64, f32)>,
    pending: Vec<f32>,
    pre_roll: Vec<f32>,
    speech: Option<Speech>,
    last_rms: f32,
}
impl Segmenter {
    pub fn new(config: SegmenterConfig) -> Self {
        let frame_len = (config.sample_rate as usize / 50).max(1);
        let frame_ms = (frame_len as u32 * 1000 / config.sample_rate.max(1)).max(1);
        let max_samples = config.max_segment_ms as usize * config.sample_rate as usize / 1000;
        let pre_roll_samples = PRE_ROLL_MS as usize * config.sample_rate as usize / 1000;
        let split_window_samples = SPLIT_WINDOW_MS as usize * config.sample_rate as usize / 1000;
        let level_history = (SPLIT_WINDOW_MS / frame_ms) as usize + 2;
        let floor_window = (NOISE_FLOOR_WINDOW_MS / frame_ms) as usize;
        Self { config, frame_len, frame_ms, max_samples: max_samples.max(1), pre_roll_samples, split_window_samples, level_history, floor_window, frame_index: 0, floor_levels: VecDeque::with_capacity(64), pending: Vec::new(), pre_roll: Vec::new(), speech: None, last_rms: 0.0 }
    }
    pub fn push(&mut self, samples: &[f32]) -> Vec<Vec<f32>> {
        let mut out = Vec::new();
        if samples.is_empty() {
            return out;
        }
        let frame_len = self.frame_len;
        let mut idx = 0;
        if !self.pending.is_empty() {
            let take = (frame_len - self.pending.len()).min(samples.len());
            self.pending.extend_from_slice(&samples[..take]);
            idx = take;
            if self.pending.len() == frame_len {
                let mut frame = std::mem::take(&mut self.pending);
                out.extend(self.process_frame(&frame));
                frame.clear();
                self.pending = frame;
            }
        }
        while idx + frame_len <= samples.len() {
            out.extend(self.process_frame(&samples[idx..idx + frame_len]));
            idx += frame_len;
        }
        if idx < samples.len() {
            self.pending.extend_from_slice(&samples[idx..]);
        }
        out
    }
    pub fn flush(&mut self) -> Option<Vec<f32>> {
        self.pending.clear();
        self.pre_roll.clear();
        match self.speech.take() {
            Some(s) if s.speech_ms >= self.config.min_speech_ms => Some(s.buf),
            _ => None,
        }
    }
    pub fn last_rms(&self) -> f32 {
        self.last_rms
    }
    fn end_speech(&mut self, speech: Speech) -> Option<Vec<f32>> {
        let keep = self.pre_roll_samples.min(speech.buf.len());
        self.pre_roll.clear();
        self.pre_roll.extend_from_slice(&speech.buf[speech.buf.len() - keep..]);
        (speech.speech_ms >= self.config.min_speech_ms).then_some(speech.buf)
    }
    /// 达到最长时长时，在最后 SPLIT_WINDOW_MS 内寻找能量最低的帧边界切分，余下部分作为下一段开头。
    fn split_long_speech(&mut self) -> Vec<f32> {
        let speech = self.speech.take().expect("speech state present");
        let window_start = speech.buf.len().saturating_sub(self.split_window_samples);
        let best = speech.levels.iter().filter(|(end, _)| *end >= window_start && *end < speech.buf.len()).min_by(|a, b| a.1.total_cmp(&b.1)).map(|(end, _)| *end);
        let max_split = speech.buf.len().saturating_sub(self.frame_len).max(self.frame_len);
        let split = best.unwrap_or(speech.buf.len()).clamp(self.frame_len, max_split);
        let tail = speech.buf[split..].to_vec();
        let mut levels = VecDeque::with_capacity(self.level_history);
        for (end, level) in speech.levels.iter() {
            if *end > split {
                levels.push_back((*end - split, *level));
            }
        }
        let tail_frames = (tail.len() / self.frame_len) as u32;
        let speech_ms = (tail_frames * self.frame_ms).max(self.frame_ms);
        self.speech = Some(Speech { buf: tail, speech_ms, silence_run_ms: 0, levels });
        speech.buf[..split].to_vec()
    }
    fn noise_floor(&mut self, level: f32) -> f32 {
        self.frame_index += 1;
        while self.floor_levels.back().is_some_and(|(_, floor)| *floor >= level) {
            self.floor_levels.pop_back();
        }
        self.floor_levels.push_back((self.frame_index, level));
        while self.floor_levels.front().is_some_and(|(index, _)| index + self.floor_window as u64 <= self.frame_index) {
            self.floor_levels.pop_front();
        }
        self.floor_levels.front().map(|(_, floor)| *floor).unwrap_or(level)
    }
    fn process_frame(&mut self, frame: &[f32]) -> Option<Vec<f32>> {
        let level = rms(frame);
        self.last_rms = level;
        let noise_floor = self.noise_floor(level);
        let threshold = (noise_floor * NOISE_FLOOR_FACTOR).max(self.config.threshold);
        let is_speech = level >= threshold;
        let frame_ms = self.frame_ms;
        match &mut self.speech {
            None => {
                if !is_speech {
                    self.pre_roll.extend_from_slice(frame);
                    let excess = self.pre_roll.len().saturating_sub(self.pre_roll_samples);
                    if excess > 0 {
                        self.pre_roll.drain(..excess);
                    }
                    return None;
                }
                let mut buf = Vec::with_capacity(self.pre_roll.len() + self.frame_len);
                buf.append(&mut self.pre_roll);
                buf.extend_from_slice(frame);
                if buf.len() >= self.max_samples {
                    return Some(buf);
                }
                let mut levels = VecDeque::with_capacity(self.level_history);
                levels.push_back((buf.len(), level));
                self.speech = Some(Speech { buf, speech_ms: frame_ms, silence_run_ms: 0, levels });
                None
            }
            Some(speech) => {
                speech.buf.extend_from_slice(frame);
                speech.levels.push_back((speech.buf.len(), level));
                while speech.levels.len() > self.level_history {
                    speech.levels.pop_front();
                }
                if is_speech {
                    speech.speech_ms += frame_ms;
                    speech.silence_run_ms = 0;
                } else {
                    speech.silence_run_ms += frame_ms;
                }
                if speech.buf.len() >= self.max_samples {
                    return Some(self.split_long_speech());
                }
                if speech.silence_run_ms >= self.config.silence_ms {
                    let speech = self.speech.take().expect("speech state present");
                    return self.end_speech(speech);
                }
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::pcm::rms;

    fn cfg() -> SegmenterConfig {
        SegmenterConfig { sample_rate: 16_000, silence_ms: 100, min_speech_ms: 200, max_segment_ms: 2000, threshold: 0.012 }
    }

    fn cfg_with_max(max_segment_ms: u32) -> SegmenterConfig {
        SegmenterConfig { max_segment_ms, ..cfg() }
    }

    fn tone(ms: u32) -> Vec<f32> {
        (0..(16 * ms)).map(|i| ((i as f32) * 0.17).sin() * 0.3).collect()
    }

    fn silence(ms: u32) -> Vec<f32> {
        vec![0.0; (16 * ms) as usize]
    }

    fn low_noise(ms: u32, amp: f32) -> Vec<f32> {
        (0..(16 * ms)).map(|i| {
            let t = i as f32;
            (((t * 12.9898).sin() * 43758.547).fract() * 2.0 - 1.0) * amp
        }).collect()
    }

    #[test]
    fn silence_only_emits_nothing() {
        let mut s = Segmenter::new(cfg());
        assert!(s.push(&silence(1000)).is_empty());
        assert!(s.flush().is_none());
        assert_eq!(s.last_rms(), 0.0);
    }

    #[test]
    fn single_utterance_emits_one_segment() {
        let mut s = Segmenter::new(cfg());
        let mut out = s.push(&silence(100));
        out.extend(s.push(&tone(500)));
        out.extend(s.push(&silence(400)));
        assert_eq!(out.len(), 1);
        assert!(out[0].len() >= 16 * 500 && out[0].len() <= 16 * 750, "len={}", out[0].len());
        assert!(rms(&out[0]) > 0.05);
    }

    #[test]
    fn two_utterances_separated_by_long_silence_emit_two_segments() {
        let mut s = Segmenter::new(cfg());
        let mut out = s.push(&silence(100));
        out.extend(s.push(&tone(400)));
        out.extend(s.push(&silence(300)));
        out.extend(s.push(&tone(400)));
        out.extend(s.push(&silence(300)));
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn long_speech_is_forced_split_at_max_duration() {
        let mut s = Segmenter::new(cfg_with_max(600));
        let mut out = s.push(&silence(100));
        out.extend(s.push(&tone(1500)));
        out.extend(s.push(&silence(300)));
        assert!(out.len() >= 2);
        assert!(out.iter().all(|seg| seg.len() <= 16 * 600 + 16 * 100));
        assert!(out.iter().all(|seg| !seg.is_empty()));
    }

    #[test]
    fn short_noise_burst_is_dropped() {
        let mut s = Segmenter::new(cfg());
        let mut out = s.push(&silence(100));
        out.extend(s.push(&tone(60)));
        out.extend(s.push(&silence(300)));
        assert!(out.is_empty());
    }

    #[test]
    fn steady_noise_is_treated_as_noise_floor_not_speech() {
        let mut s = Segmenter::new(cfg());
        let mut out = s.push(&low_noise(1500, 0.03));
        out.extend(s.push(&silence(300)));
        assert!(out.is_empty(), "稳定背景噪声不应触发分段");
        // 高于噪声底的语音仍能被识别。
        let mut out = s.push(&tone(400));
        out.extend(s.push(&silence(300)));
        assert_eq!(out.len(), 1);
    }

    #[test]
    fn quiet_noise_before_speech_does_not_block_detection() {
        let mut s = Segmenter::new(cfg());
        assert!(s.push(&low_noise(300, 0.002)).is_empty());
        let mut out = s.push(&tone(400));
        out.extend(s.push(&silence(300)));
        assert_eq!(out.len(), 1);
        assert!(s.last_rms() >= 0.0);
    }

    #[test]
    fn flush_emits_pending_speech() {
        let mut s = Segmenter::new(cfg());
        assert!(s.push(&silence(100)).is_empty());
        assert!(s.push(&tone(300)).is_empty());
        let tail = s.flush().expect("pending speech");
        assert!(tail.len() >= 16 * 300);
        assert!(s.flush().is_none());
    }

    #[test]
    fn push_handles_empty_and_partial_frames() {
        let mut s = Segmenter::new(cfg());
        assert!(s.push(&[]).is_empty());
        let mut stream = silence(100);
        stream.extend(tone(300));
        stream.extend(silence(400));
        let mut out = Vec::new();
        for chunk in stream.chunks(37) {
            out.extend(s.push(chunk));
        }
        assert_eq!(out.len(), 1);
    }
}
