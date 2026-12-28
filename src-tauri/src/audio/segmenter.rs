//! 基于帧能量的 VAD 分段器：把连续 PCM 流切分为语音段。
use crate::audio::pcm::rms;
use std::collections::VecDeque;
const PRE_ROLL_MS: u32 = 250; const SPLIT_WINDOW_MS: u32 = 600;
const NOISE_FLOOR_WINDOW_MS: u32 = 3000; const NOISE_FLOOR_FACTOR: f32 = 1.8;
/// `max_segment_ms` 为 `None` 表示自动分段模式：不按最长时长强制切分，只由静音端点或内容算法决定。
#[derive(Clone, Debug, PartialEq)]
pub struct SegmenterConfig { pub sample_rate: u32, pub silence_ms: u32, pub min_speech_ms: u32, pub max_segment_ms: Option<u32>, pub threshold: f32 }
struct Speech { buf: Vec<f32>, speech_ms: u32, silence_run_ms: u32, levels: VecDeque<(usize, f32)> }
pub struct Segmenter {
    config: SegmenterConfig, frame_len: usize, frame_ms: u32, max_samples: usize, pre_roll_samples: usize, split_window_samples: usize,
    level_history: usize, floor_window: usize, frame_index: u64, floor_levels: VecDeque<(u64, f32)>, pending: Vec<f32>, pre_roll: Vec<f32>,
    speech: Option<Speech>, last_rms: f32,
}
impl Segmenter {
    pub fn new(config: SegmenterConfig) -> Self {
        let rate = config.sample_rate as usize; let frame_len = (rate / 50).max(1); let frame_ms = (frame_len as u32 * 1000 / config.sample_rate.max(1)).max(1);
        let (max_samples, pre_roll_samples, split_window_samples) = (config.max_segment_ms.map(|ms| ms as usize * rate / 1000).unwrap_or(usize::MAX), PRE_ROLL_MS as usize * rate / 1000, SPLIT_WINDOW_MS as usize * rate / 1000);
        let (level_history, floor_window) = ((SPLIT_WINDOW_MS / frame_ms) as usize + 2, (NOISE_FLOOR_WINDOW_MS / frame_ms) as usize);
        Self {
            config, frame_len, frame_ms, max_samples: max_samples.max(1), pre_roll_samples, split_window_samples, level_history, floor_window, frame_index: 0,
            floor_levels: VecDeque::with_capacity(64), pending: Vec::new(), pre_roll: Vec::new(), speech: None, last_rms: 0.0,
        }
    }
    pub fn push(&mut self, samples: &[f32]) -> Vec<Vec<f32>> {
        let mut out = Vec::new(); if samples.is_empty() { return out; }
        let (frame_len, mut idx) = (self.frame_len, 0);
        if !self.pending.is_empty() {
            let take = (frame_len - self.pending.len()).min(samples.len()); self.pending.extend_from_slice(&samples[..take]); idx = take;
            if self.pending.len() == frame_len { let frame = std::mem::take(&mut self.pending); out.extend(self.process_frame(&frame)); }
        }
        while idx + frame_len <= samples.len() { out.extend(self.process_frame(&samples[idx..idx + frame_len])); idx += frame_len; }
        if idx < samples.len() { self.pending.extend_from_slice(&samples[idx..]); } out
    }
    pub fn flush(&mut self) -> Option<Vec<f32>> {
        self.pending.clear(); self.pre_roll.clear();
        match self.speech.take() { Some(s) if s.speech_ms >= self.config.min_speech_ms => Some(s.buf), _ => None }
    }
    /// 当前未收束语音段的采样（含预卷）；无语音时为空。供离线模型在分段收束前做增量重解码。
    pub fn pending_speech(&self) -> &[f32] { self.speech.as_ref().map(|speech| speech.buf.as_slice()).unwrap_or(&[]) }
    pub fn last_rms(&self) -> f32 { self.last_rms }
    fn end_speech(&mut self, speech: Speech) -> Option<Vec<f32>> {
        let keep = self.pre_roll_samples.min(speech.buf.len()); self.pre_roll.clear(); self.pre_roll.extend_from_slice(&speech.buf[speech.buf.len() - keep..]);
        (speech.speech_ms >= self.config.min_speech_ms).then_some(speech.buf)
    }
    /// 当前语音段在最近 `window_samples` 采样内能量最低的帧边界（采样偏移）。
    fn best_split_offset(&self, window_samples: usize) -> Option<usize> {
        let speech = self.speech.as_ref()?; let window_start = speech.buf.len().saturating_sub(window_samples);
        speech.levels.iter().filter(|(end, _)| *end >= window_start && *end < speech.buf.len()).min_by(|a, b| a.1.total_cmp(&b.1)).map(|(end, _)| *end)
    }
    /// 在指定采样偏移切分当前语音段：返回前缀，尾部继续作为当前语音段；切分点限制为至少保留一帧尾部，语音段过短时返回 None。
    pub fn split_speech_at(&mut self, split: usize) -> Option<Vec<f32>> {
        let speech = self.speech.take()?;
        let split = split.clamp(self.frame_len, speech.buf.len().saturating_sub(self.frame_len).max(self.frame_len));
        if split >= speech.buf.len() { self.speech = Some(speech); return None; }
        let tail = speech.buf[split..].to_vec(); let mut levels = VecDeque::with_capacity(self.level_history);
        for (end, level) in speech.levels.iter() { if *end > split { levels.push_back((*end - split, *level)); } }
        let speech_ms = ((tail.len() / self.frame_len) as u32 * self.frame_ms).max(self.frame_ms);
        self.speech = Some(Speech { buf: tail, speech_ms, silence_run_ms: 0, levels });
        Some(speech.buf[..split].to_vec())
    }
    /// 达到最长时长时的兜底切分：在最后 SPLIT_WINDOW_MS 内寻找能量最低的帧边界切分当前语音段，返回切出的前缀。
    pub fn split_pending_at_lowest_energy(&mut self) -> Option<Vec<f32>> {
        let split = self.best_split_offset(self.split_window_samples)?;
        self.split_speech_at(split)
    }
    fn split_long_speech(&mut self) -> Vec<f32> {
        if let Some(prefix) = self.split_pending_at_lowest_energy() { return prefix; }
        self.speech.take().map(|speech| speech.buf).unwrap_or_default()
    }
    fn noise_floor(&mut self, level: f32) -> f32 {
        self.frame_index += 1; while self.floor_levels.back().is_some_and(|(_, floor)| *floor >= level) { self.floor_levels.pop_back(); }
        self.floor_levels.push_back((self.frame_index, level));
        while self.floor_levels.front().is_some_and(|(index, _)| index + self.floor_window as u64 <= self.frame_index) { self.floor_levels.pop_front(); }
        self.floor_levels.front().map(|(_, floor)| *floor).unwrap_or(level)
    }
    fn process_frame(&mut self, frame: &[f32]) -> Option<Vec<f32>> {
        let level = rms(frame); self.last_rms = level;
        let threshold = (self.noise_floor(level) * NOISE_FLOOR_FACTOR).max(self.config.threshold);
        let (is_speech, frame_ms) = (level >= threshold, self.frame_ms);
        match &mut self.speech {
            None => {
                if !is_speech {
                    self.pre_roll.extend_from_slice(frame); let excess = self.pre_roll.len().saturating_sub(self.pre_roll_samples);
                    if excess > 0 { self.pre_roll.drain(..excess); } return None;
                }
                let mut buf = Vec::with_capacity(self.pre_roll.len() + self.frame_len); buf.append(&mut self.pre_roll); buf.extend_from_slice(frame);
                if buf.len() >= self.max_samples { return Some(buf); }
                let mut levels = VecDeque::with_capacity(self.level_history); levels.push_back((buf.len(), level));
                self.speech = Some(Speech { buf, speech_ms: frame_ms, silence_run_ms: 0, levels }); None
            }
            Some(speech) => {
                speech.buf.extend_from_slice(frame); speech.levels.push_back((speech.buf.len(), level));
                while speech.levels.len() > self.level_history { speech.levels.pop_front(); }
                if is_speech { speech.speech_ms += frame_ms; speech.silence_run_ms = 0; } else { speech.silence_run_ms += frame_ms; }
                if speech.buf.len() >= self.max_samples { return Some(self.split_long_speech()); }
                if speech.silence_run_ms >= self.config.silence_ms { let speech = self.speech.take().expect("speech state present"); return self.end_speech(speech); }
                None
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn cfg(max_segment_ms: u32) -> SegmenterConfig { SegmenterConfig { sample_rate: 16_000, silence_ms: 100, min_speech_ms: 200, max_segment_ms: Some(max_segment_ms), threshold: 0.012 } } fn tone(ms: u32) -> Vec<f32> { (0..(16 * ms)).map(|i| ((i as f32) * 0.17).sin() * 0.3).collect() }
    fn silence(ms: u32) -> Vec<f32> { vec![0.0; (16 * ms) as usize] } fn low_noise(ms: u32, amp: f32) -> Vec<f32> { (0..(16 * ms)).map(|i| ((((i as f32 * 12.9898).sin() * 43758.547).fract() * 2.0) - 1.0) * amp).collect() } fn feed(s: &mut Segmenter, parts: &[Vec<f32>]) -> Vec<Vec<f32>> { parts.iter().flat_map(|p| s.push(p)).collect() }
    #[test]
    fn vad_segments_speech_handles_noise_flush_and_chunks() {
        let mut s = Segmenter::new(cfg(2000)); assert!(s.push(&silence(1000)).is_empty() && s.flush().is_none() && s.last_rms() == 0.0);
        let out = feed(&mut s, &[silence(100), tone(500), silence(400)]); assert!(out.len() == 1 && out[0].len() >= 16 * 500 && out[0].len() <= 16 * 750 && rms(&out[0]) > 0.05);
        assert!(feed(&mut s, &[tone(400), silence(300), tone(400), silence(300)]).len() == 2 && feed(&mut Segmenter::new(cfg(2000)), &[tone(60), silence(300)]).is_empty());
        let mut noisy = Segmenter::new(cfg(2000)); assert!(noisy.push(&low_noise(1500, 0.03)).is_empty() && feed(&mut noisy, &[tone(400), silence(300)]).len() == 1);
        let mut quiet = Segmenter::new(cfg(2000)); assert!(quiet.push(&low_noise(300, 0.002)).is_empty() && feed(&mut quiet, &[tone(400), silence(300)]).len() == 1);
        let mut flush = Segmenter::new(cfg(2000)); assert!(flush.push(&silence(100)).is_empty() && flush.push(&tone(300)).is_empty() && flush.flush().expect("pending speech").len() >= 16 * 300 && flush.flush().is_none());
        let mut long = Segmenter::new(cfg(600)); let mut out = long.push(&silence(100)); out.extend(long.push(&tone(1500))); out.extend(long.push(&silence(300))); assert!(out.len() >= 2 && out.iter().all(|seg| !seg.is_empty() && seg.len() <= 16 * 700));
        let mut chunked = Segmenter::new(cfg(2000)); let mut stream = silence(100); stream.extend(tone(300)); stream.extend(silence(400)); let mut out = Vec::new(); for chunk in stream.chunks(37) { out.extend(chunked.push(chunk)); } assert_eq!(out.len(), 1);
    }
    #[test]
    fn split_speech_at_keeps_tail_as_pending_speech() {
        let mut s = Segmenter::new(cfg(10_000));
        assert!(s.split_speech_at(16 * 100).is_none());
        assert!(s.push(&silence(100)).is_empty());
        assert!(s.split_speech_at(16 * 100).is_none());
        let _ = s.push(&tone(1000));
        let before = s.pending_speech().len();
        let prefix = s.split_speech_at(16 * 400).expect("split prefix");
        assert_eq!(prefix.len(), 16 * 400);
        assert!(s.pending_speech().len() >= before - 16 * 400 && s.pending_speech().len() < before);
        // 尾部继续作为当前语音段，可在静音后正常收束
        let mut out = s.push(&silence(300));
        out.extend(s.push(&tone(200)));
        out.extend(s.push(&silence(300)));
        assert!(!out.is_empty() && out.iter().all(|seg| !seg.is_empty()));
    }
    #[test]
    fn unlimited_segmenter_does_not_split_on_duration() {
        let config = SegmenterConfig { max_segment_ms: None, ..cfg(600) };
        let mut s = Segmenter::new(config);
        let _ = s.push(&silence(100));
        let out = s.push(&tone(2500));
        assert!(out.is_empty(), "无时长上限时连续语音不应被强制切分");
        assert!(s.pending_speech().len() >= 16 * 2500);
        let mut ended = s.push(&silence(300));
        assert_eq!(ended.len(), 1);
        assert!(ended.remove(0).len() >= 16 * 2500);
    }
    #[test]
    fn pending_speech_tracks_current_segment_and_split_tail() {
        let mut s = Segmenter::new(cfg(600));
        assert!(s.pending_speech().is_empty());
        assert!(s.push(&silence(100)).is_empty());
        assert!(s.pending_speech().is_empty());
        let _ = s.push(&tone(300));
        assert!(s.pending_speech().len() >= 16 * 300);
        let out = s.push(&silence(300));
        assert_eq!(out.len(), 1);
        assert!(s.pending_speech().is_empty());
        // 超长段切分后，余下尾部仍留在当前语音缓冲中
        let mut long = Segmenter::new(cfg(600));
        assert!(long.push(&silence(100)).is_empty());
        let first = long.push(&tone(1000));
        assert!(!first.is_empty());
        let tail = long.pending_speech().len();
        assert!(tail > 0 && tail < 16 * 600);
    }
}
