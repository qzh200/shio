//! 基于帧能量的 VAD 分段器：把连续 PCM 流切分为语音段。

use crate::audio::pcm::rms;

#[derive(Clone, Debug)]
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
}

pub struct Segmenter {
    config: SegmenterConfig,
    frame_len: usize,
    frame_ms: u32,
    max_samples: usize,
    pending: Vec<f32>,
    speech: Option<Speech>,
    last_rms: f32,
}

impl Segmenter {
    pub fn new(config: SegmenterConfig) -> Self {
        let frame_len = (config.sample_rate as usize / 50).max(1);
        let frame_ms = (frame_len as u32 * 1000 / config.sample_rate.max(1)).max(1);
        let max_samples = config.max_segment_ms as usize * config.sample_rate as usize / 1000;
        Self {
            config,
            frame_len,
            frame_ms,
            max_samples: max_samples.max(1),
            pending: Vec::new(),
            speech: None,
            last_rms: 0.0,
        }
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
                if let Some(seg) = self.process_frame(&frame) {
                    out.push(seg);
                }
                frame.clear();
                self.pending = frame;
            }
        }

        while idx + frame_len <= samples.len() {
            if let Some(seg) = self.process_frame(&samples[idx..idx + frame_len]) {
                out.push(seg);
            }
            idx += frame_len;
        }

        if idx < samples.len() {
            self.pending.extend_from_slice(&samples[idx..]);
        }
        out
    }

    pub fn flush(&mut self) -> Option<Vec<f32>> {
        self.pending.clear();
        match self.speech.take() {
            Some(s) if s.speech_ms >= self.config.min_speech_ms => Some(s.buf),
            _ => None,
        }
    }

    pub fn last_rms(&self) -> f32 {
        self.last_rms
    }

    fn process_frame(&mut self, frame: &[f32]) -> Option<Vec<f32>> {
        let level = rms(frame);
        self.last_rms = level;
        let is_speech = level >= self.config.threshold;
        let frame_ms = self.frame_ms;

        match &mut self.speech {
            None => {
                if !is_speech {
                    return None;
                }
                let mut buf = Vec::with_capacity(self.frame_len);
                buf.extend_from_slice(frame);
                let speech = Speech {
                    buf,
                    speech_ms: frame_ms,
                    silence_run_ms: 0,
                };
                if speech.buf.len() >= self.max_samples {
                    return Some(speech.buf);
                }
                self.speech = Some(speech);
                None
            }
            Some(speech) => {
                speech.buf.extend_from_slice(frame);
                if is_speech {
                    speech.speech_ms += frame_ms;
                    speech.silence_run_ms = 0;
                } else {
                    speech.silence_run_ms += frame_ms;
                }
                if speech.buf.len() >= self.max_samples {
                    return Some(self.speech.take().expect("speech state present").buf);
                }
                if speech.silence_run_ms >= self.config.silence_ms {
                    let speech = self.speech.take().expect("speech state present");
                    if speech.speech_ms >= self.config.min_speech_ms {
                        return Some(speech.buf);
                    }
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
        SegmenterConfig {
            sample_rate: 16_000,
            silence_ms: 100,
            min_speech_ms: 200,
            max_segment_ms: 600,
            threshold: 0.012,
        }
    }

    fn tone(ms: u32) -> Vec<f32> {
        (0..(16 * ms))
            .map(|i| ((i as f32) * 0.17).sin() * 0.3)
            .collect()
    }

    fn silence(ms: u32) -> Vec<f32> {
        vec![0.0; (16 * ms) as usize]
    }

    #[test]
    fn silence_only_emits_nothing() {
        let mut s = Segmenter::new(cfg());
        assert!(s.push(&silence(1000)).is_empty());
        assert!(s.flush().is_none());
    }

    #[test]
    fn single_utterance_emits_one_segment() {
        let mut s = Segmenter::new(cfg());
        let mut out = s.push(&tone(500));
        out.extend(s.push(&silence(400)));
        assert_eq!(out.len(), 1);
        assert!(
            out[0].len() >= 16 * 500 && out[0].len() <= 16 * 650,
            "len={}",
            out[0].len()
        );
        assert!(rms(&out[0]) > 0.05);
    }

    #[test]
    fn two_utterances_separated_by_long_silence_emit_two_segments() {
        let mut s = Segmenter::new(cfg());
        let mut out = s.push(&tone(400));
        out.extend(s.push(&silence(300)));
        out.extend(s.push(&tone(400)));
        out.extend(s.push(&silence(300)));
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn long_speech_is_forced_split_at_max_duration() {
        let mut s = Segmenter::new(cfg());
        let mut out = s.push(&tone(1500));
        out.extend(s.push(&silence(300)));
        assert!(out.len() >= 2);
        assert!(out.iter().all(|seg| seg.len() <= 16 * 600));
    }

    #[test]
    fn short_noise_burst_is_dropped() {
        let mut s = Segmenter::new(cfg());
        let mut out = s.push(&tone(60));
        out.extend(s.push(&silence(300)));
        assert!(out.is_empty());
    }

    #[test]
    fn flush_emits_pending_speech() {
        let mut s = Segmenter::new(cfg());
        assert!(s.push(&tone(300)).is_empty());
        let tail = s.flush().expect("pending speech");
        assert!(tail.len() >= 16 * 300);
        assert!(s.flush().is_none());
    }
}
