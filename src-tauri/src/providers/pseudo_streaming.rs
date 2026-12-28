//! 离线模型的伪流式适配（X-ASR-zh-en、TinyASR）：按分段配置做能量 VAD，语音段内按 0.5 s 起步增量重解码当前缓冲；
//! 停顿收束；开启自动分段时识别出逗号、句号即切分（切点留在下一个词之前，保留左侧上下文）；
//! 连续语音达到最长时长时优先在最近标点处切分，无标点时按最低能量兜底。
use crate::audio::segmenter::{Segmenter, SegmenterConfig};
use crate::domain::error::AppResult;
use crate::providers::{FinishedSegment, StreamConfig, StreamingStream};
use std::collections::VecDeque;
use std::sync::Arc;

pub(crate) const SAMPLE_RATE: usize = 16_000;
/// 伪流式 partial 的最短重解码间隔（0.5 秒音频）。
const PSEUDO_PARTIAL_MIN_SAMPLES: usize = SAMPLE_RATE / 2;
/// 伪流式长段在达到最长时长时按标点切分：在最近 7 秒内找句末标点，其次找逗号等分句标点。
const SMART_SPLIT_LOOKBACK_MS: usize = 7000;
const SMART_SPLIT_MIN_PREFIX_MS: usize = 2000;
const SMART_SPLIT_MIN_TAIL_MS: usize = 200;
/// 自动分段模式：识别出逗号、句号后立即切分，前缀下限与尾段下限一致（200 ms），避免过短碎片。
const AUTO_SPLIT_MIN_PREFIX_MS: usize = 200;
/// 切点留在下一个词开始前 240 ms，给尾段解码保留左侧上下文，避免首字被吞。
const SMART_SPLIT_LEAD_IN_MS: usize = 240;
/// 流内分段器在 `max_segment_ms` 之上预留的缓冲：流自行按标点切分，来不及切分时由分段器按能量兜底。
const SMART_SPLIT_SLACK_MS: u32 = 1000;
/// 可安全送入离线模型的音频下限（0.1 秒）：X-ASR-zh-en 编码器卷积栈至少需要 7 帧 fbank（25 ms 窗 + 6×10 ms 帧移 = 85 ms，实测 1360 采样），更短输入会让 onnxruntime 抛异常并中止进程。
pub(crate) const MIN_DECODE_SAMPLES: usize = SAMPLE_RATE / 10;
pub(crate) fn can_decode(samples: &[f32]) -> bool { samples.len() >= MIN_DECODE_SAMPLES }

/// 一个带时间戳的识别片段（BPE token 或词）：`start` 为音频内起始秒数；`end` 已知时用于避免切分回看把上一词重复带入尾段。
pub(crate) struct TimedPiece { pub text: String, pub start: f32, pub end: Option<f32> }

/// 一次整段解码的结果。
pub(crate) struct DecodedSegment {
    pub text: String,
    /// 带时间戳的片段，用于定位标点切点。
    pub pieces: Vec<TimedPiece>,
    /// 与 `pieces` 等长：若在该片段（以标点结尾）后切分，前缀文本是什么；非候选为 None。
    pub prefixes: Vec<Option<String>>,
    pub elapsed_ms: u32,
}
impl DecodedSegment {
    pub(crate) fn empty(elapsed_ms: u32) -> Self { Self { text: String::new(), pieces: Vec::new(), prefixes: Vec::new(), elapsed_ms } }
}

/// 模型相关的整段解码与语种信息；伪流式分段、标点切分与兜底逻辑由 [`PseudoStream`] 统一实现。
pub(crate) trait PseudoDecoder: Send + Sync {
    /// 解码一段 16 kHz 单声道音频（长度至少 [`MIN_DECODE_SAMPLES`]）；`final_pass` 为真表示收束段的最终解码（允许用较短音频检测语言并回退）。
    fn decode(&self, samples: &[f32], final_pass: bool) -> DecodedSegment;
    /// 当前会话检测到的规范语言代码；未确定时 None。
    fn detected_language(&self, _partial_text: &str) -> Option<String> { None }
    /// 收束段的音频到达时预先解析语言（如自动语种识别），保证端点事件前 `detected_language` 可用。
    fn prepare_segment(&self, _samples: &[f32]) {}
}

fn pseudo_partial_cadence(last_decode_ms: u32) -> usize {
    PSEUDO_PARTIAL_MIN_SAMPLES.max((last_decode_ms as usize * 16 * 3) / 2)
}
fn ms_to_samples(ms: usize) -> usize { ms * SAMPLE_RATE / 1000 }
pub(crate) fn is_split_punctuation(ch: char) -> bool { matches!(ch, '。' | '！' | '？' | '!' | '?' | '；' | ';' | '.' | '…' | '，' | ',' | '：' | ':') }
/// 在识别出的片段时间戳里找最近一个可切分的标点：优先句末标点（。！？；.），其次分句标点（，：）；
/// 返回（切分采样偏移，标点片段下标，前缀文本）。切点取标点后一个片段的开始时间减去前置上下文，并限制在回看窗口内；
/// `min_prefix_ms` 约束切出的前缀不短于该时长（自动分段用 200 ms，最长时长兜底用 2 s）。
fn punctuation_split(segment: &DecodedSegment, pending_len: usize, min_prefix_ms: usize) -> Option<(usize, usize, String)> {
    let pieces = &segment.pieces;
    if pieces.len() < 2 || pending_len == 0 || segment.prefixes.len() != pieces.len() { return None; }
    let max_split = pending_len.saturating_sub(ms_to_samples(SMART_SPLIT_MIN_TAIL_MS));
    let min_split = pending_len.saturating_sub(ms_to_samples(SMART_SPLIT_LOOKBACK_MS)).max(ms_to_samples(min_prefix_ms));
    let lead_in = ms_to_samples(SMART_SPLIT_LEAD_IN_MS);
    let pick = |sentence: bool| -> Option<(usize, usize, String)> {
        let mut chosen = None;
        for index in 0..pieces.len() - 1 {
            let Some(prefix) = segment.prefixes[index].as_ref() else { continue; };
            let Some(last) = pieces[index].text.trim().chars().last() else { continue; };
            let hit = if sentence { matches!(last, '。' | '！' | '？' | '!' | '?' | '；' | ';' | '.' | '…') } else { matches!(last, '，' | ',' | '：' | ':') };
            if !hit { continue; }
            let next_start = pieces[index + 1].start;
            if !next_start.is_finite() || next_start <= 0.0 { continue; }
            let mut split = ((next_start * SAMPLE_RATE as f32) as usize).saturating_sub(lead_in);
            if let Some(end) = pieces[index].end.filter(|end| end.is_finite() && *end > 0.0) {
                split = split.max((end * SAMPLE_RATE as f32) as usize);
            }
            if split >= min_split && split <= max_split { chosen = Some((split, index, prefix.clone())); }
        }
        chosen
    };
    pick(true).or_else(|| pick(false))
}
/// 按当前模式选择标点切分：达到最长时长时用兜底规则（前缀 ≥ 2 s），开启自动分段时在每次增量解码后尽早切分。
fn punctuation_split_for(segment: &DecodedSegment, pending_len: usize, over_max: bool, auto_segment: bool) -> Option<(usize, usize, String)> {
    if over_max { punctuation_split(segment, pending_len, SMART_SPLIT_MIN_PREFIX_MS) }
    else if auto_segment { punctuation_split(segment, pending_len, AUTO_SPLIT_MIN_PREFIX_MS) }
    else { None }
}

struct QueuedSegment { samples: Vec<f32>, text: Option<String> }

/// 通用的伪流式识别流：所有离线模型共用同一套分段与自动分段规则。
pub(crate) struct PseudoStream {
    decoder: Arc<dyn PseudoDecoder>,
    segmenter_config: SegmenterConfig,
    segmenter: Segmenter,
    finished: VecDeque<QueuedSegment>,
    max_samples: usize,
    auto_segment: bool,
    partial_text: String,
    partial_samples: usize,
    last_decode_ms: u32,
    decode_ms: u32,
}
impl PseudoStream {
    pub(crate) fn new(decoder: Arc<dyn PseudoDecoder>, config: &StreamConfig) -> Self {
        let segmenter_config = SegmenterConfig {
            sample_rate: SAMPLE_RATE as u32, silence_ms: config.silence_ms, min_speech_ms: config.min_speech_ms,
            max_segment_ms: config.max_segment_ms.saturating_add(SMART_SPLIT_SLACK_MS), threshold: config.threshold,
        };
        let max_samples = config.max_segment_ms as usize * SAMPLE_RATE / 1000;
        Self {
            decoder, segmenter: Segmenter::new(segmenter_config.clone()), segmenter_config, finished: VecDeque::new(),
            max_samples, auto_segment: config.auto_segment, partial_text: String::new(), partial_samples: 0, last_decode_ms: 0, decode_ms: 0,
        }
    }
    fn clear_partial(&mut self) { self.partial_text.clear(); self.partial_samples = 0; self.last_decode_ms = 0; }
    fn decode_queued(&self, samples: &[f32]) -> (String, u32) {
        if !can_decode(samples) { return (String::new(), 0); }
        let decoded = self.decoder.decode(samples, true);
        (decoded.text, decoded.elapsed_ms)
    }
}
impl StreamingStream for PseudoStream {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> {
        if samples.is_empty() { return Ok(()); }
        for segment in self.segmenter.push(samples) {
            self.decoder.prepare_segment(&segment);
            self.finished.push_back(QueuedSegment { samples: segment, text: None });
        }
        Ok(())
    }
    fn partial(&mut self) -> AppResult<String> {
        let pending_len = self.segmenter.pending_speech().len();
        if pending_len < self.partial_samples { self.clear_partial(); }
        if pending_len < MIN_DECODE_SAMPLES { return Ok(self.partial_text.clone()); }
        let over_max = pending_len >= self.max_samples;
        // 增量重解码整段缓冲：最短 0.5 s；解码越慢，下一次间隔按上次耗时自适应拉长，避免堆积；达到最长时长时强制解码以定位标点。
        let cadence = pseudo_partial_cadence(self.last_decode_ms);
        if self.partial_text.is_empty() || over_max || pending_len - self.partial_samples >= cadence {
            let decoded = self.decoder.decode(self.segmenter.pending_speech(), false);
            self.last_decode_ms = decoded.elapsed_ms;
            self.decode_ms = self.decode_ms.saturating_add(decoded.elapsed_ms);
            self.partial_samples = pending_len;
            self.partial_text = decoded.text.clone();
            let punctuation = punctuation_split_for(&decoded, pending_len, over_max, self.auto_segment);
            let split = punctuation.and_then(|(split, _, prefix)| self.segmenter.split_speech_at(split).map(|samples| (samples, prefix)));
            if let Some((samples, text)) = split {
                self.partial_text = text.clone();
                self.finished.push_back(QueuedSegment { samples, text: Some(text) });
            } else if over_max {
                if let Some(samples) = self.segmenter.split_pending_at_lowest_energy() {
                    self.finished.push_back(QueuedSegment { samples, text: None });
                }
            }
        }
        Ok(self.partial_text.clone())
    }
    fn is_endpoint(&self) -> bool { !self.finished.is_empty() }
    fn finish_segment(&mut self) -> AppResult<FinishedSegment> {
        let Some(queued) = self.finished.pop_front() else { return Ok(FinishedSegment::default()); };
        let (text, elapsed) = match queued.text {
            Some(text) => (text, 0),
            None => self.decode_queued(&queued.samples),
        };
        self.decode_ms = self.decode_ms.saturating_add(elapsed);
        self.clear_partial();
        Ok(FinishedSegment { text, samples: queued.samples })
    }
    fn reset(&mut self) -> AppResult<()> {
        self.segmenter = Segmenter::new(self.segmenter_config.clone());
        self.finished.clear();
        self.clear_partial();
        self.decode_ms = 0;
        Ok(())
    }
    fn take_decode_ms(&mut self) -> u32 { std::mem::take(&mut self.decode_ms) }
    fn detected_language(&self) -> Option<String> { self.decoder.detected_language(&self.partial_text) }
    fn segment_duration_ms(&self) -> u32 { (self.segmenter.pending_speech().len() * 1000 / SAMPLE_RATE) as u32 }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segment(items: &[(&str, f32)]) -> DecodedSegment {
        let mut pieces = Vec::new();
        let mut prefixes = Vec::new();
        for (text, start) in items {
            let candidate = text.trim().chars().last().is_some_and(is_split_punctuation);
            pieces.push(TimedPiece { text: (*text).to_string(), start: *start, end: None });
            prefixes.push(candidate.then(|| items.iter().take(pieces.len()).map(|(t, _)| t.trim()).collect::<String>()));
        }
        DecodedSegment { text: items.iter().map(|(t, _)| t.trim()).collect(), pieces, prefixes, elapsed_ms: 0 }
    }
    #[test]
    fn punctuation_split_prefers_sentence_end_and_falls_back_to_clause() {
        let sentence_items = [(" 一", 0.1), (" 二", 1.0), (" 三", 2.0), (" 四", 3.0), (" 五", 4.0), (" 六", 5.0), (" 七", 6.0), (" 。", 6.5), (" 八", 7.0)];
        let sentence = segment(&sentence_items);
        // 8 秒处切点：7.0 - 0.24 = 6.76 s = 108160 采样；前缀 2 s 下限
        assert_eq!(punctuation_split(&sentence, 160_000, SMART_SPLIT_MIN_PREFIX_MS).map(|(split, index, _)| (split, index)), Some((108_160, 7)));
        let clause_items = [(" 一", 0.1), (" 二", 1.0), (" 三", 2.0), (" 四", 3.0), (" ，", 3.5), (" 五", 4.0), (" 六", 5.0), (" 七", 6.0), (" 八", 7.0), (" 九", 7.9)];
        let clause = segment(&clause_items);
        // 句末标点优先：无句末标点时在逗号后切，4.0 - 0.24 = 3.76 s = 60160 采样（但前缀 2 s 下限：4s 处前缀 4.0 - 0.24 = 3.76 s > 2 s 通过）
        assert_eq!(punctuation_split(&clause, 160_000, SMART_SPLIT_MIN_PREFIX_MS).map(|(split, index, _)| (split, index)), Some((60_160, 4)));
        let mixed_items = [(" 一", 0.1), (" 二", 1.0), (" 三", 2.0), (" ，", 2.5), (" 四", 3.0), (" 五", 4.0), (" 六", 5.0), (" 。", 5.5), (" 七", 6.0), (" 八", 7.0)];
        let mixed = segment(&mixed_items);
        assert_eq!(punctuation_split(&mixed, 160_000, SMART_SPLIT_MIN_PREFIX_MS).map(|(split, index, _)| (split, index)), Some((92_160, 7)));
        // 最近 7 秒回看窗口之外的标点忽略：过早的句号（切点 < 前缀下限）被跳过，改用更近的逗号
        let lookback_items = [(" 一", 0.1), (" 。", 0.5), (" 二", 1.0), (" 三", 9.0), (" ，", 9.5), (" 四", 10.0)];
        let lookback = segment(&lookback_items);
        assert_eq!(punctuation_split(&lookback, 160_000, SMART_SPLIT_MIN_PREFIX_MS).map(|(split, index, _)| (split, index)), Some((156_160, 4)));
    }

    #[test]
    fn punctuation_split_for_auto_segment_splits_early_punctuation() {
        let early_items = [(" 你", 0.1), (" 好", 0.3), (" ，", 0.5), (" 世", 0.7), (" 界", 1.0)];
        let early = segment(&early_items);
        let pending = 19_200; // 1.2 s
        // 自动分段：逗号后下一个词从 0.70 s 开始，切点 = 0.70 - 0.24 = 0.46 s（7360 采样），前缀 200 ms 下限即可通过
        assert_eq!(punctuation_split_for(&early, pending, false, true).map(|(split, index, _)| (split, index)), Some((7_360, 2)));
        // 关闭自动分段且未达到最长时长时不切分
        assert_eq!(punctuation_split_for(&early, pending, false, false), None);
        // 达到最长时长时仍用 2 s 前缀下限，避免在过早标点处切出长尾
        assert_eq!(punctuation_split_for(&early, pending, true, false), None);
        // 句号同样触发自动分段
        let period = segment(&[(" 你", 0.1), (" 好", 0.3), (" 。", 0.5), (" 世", 0.7)]);
        assert_eq!(punctuation_split_for(&period, pending, false, true).map(|(split, index, _)| (split, index)), Some((7_360, 2)));
        // 无标点时不切分
        let plain = segment(&[(" 你", 0.1), (" 好", 0.3), (" 世", 0.5), (" 界", 0.7)]);
        assert_eq!(punctuation_split_for(&plain, pending, false, true), None);
        // 已知标点词结束时间时，切点不早于该词结束，避免回看把上一词带入尾段（重复识别）
        let clamped = DecodedSegment {
            text: "你好，世界".into(),
            pieces: vec![
                TimedPiece { text: "你".into(), start: 0.1, end: Some(0.25) },
                TimedPiece { text: "好，".into(), start: 0.3, end: Some(0.62) },
                TimedPiece { text: "世".into(), start: 0.7, end: Some(0.85) },
                TimedPiece { text: "界".into(), start: 0.9, end: Some(1.0) },
            ],
            prefixes: vec![None, Some("你好，".into()), None, None],
            elapsed_ms: 0,
        };
        // 0.70 - 0.24 = 0.46 s 早于标点词结束 0.62 s，钳制到 0.62 s = 9920 采样
        assert_eq!(punctuation_split_for(&clamped, pending, false, true).map(|(split, index, _)| (split, index)), Some((9_920, 1)));
    }

    #[test]
    fn pseudo_partial_cadence_adapts_to_decode_time() {
        assert_eq!(pseudo_partial_cadence(0), PSEUDO_PARTIAL_MIN_SAMPLES);
        assert_eq!(pseudo_partial_cadence(200), PSEUDO_PARTIAL_MIN_SAMPLES);
        assert_eq!(pseudo_partial_cadence(1000), 24_000);
    }

    #[test]
    fn short_audio_is_never_decoded() {
        // 实测 X-ASR-zh-en 编码器在 1360 采样（7 帧 fbank）以下会抛 C++ 异常导致进程中止，下限必须覆盖它。
        assert!(!can_decode(&vec![0.0; 1359]));
        assert!(!can_decode(&vec![0.0; 1360]));
        assert!(!can_decode(&vec![0.0; MIN_DECODE_SAMPLES - 1]));
        assert!(!can_decode(&[]));
        assert!(can_decode(&vec![0.0; MIN_DECODE_SAMPLES]));
        assert!(can_decode(&vec![0.0; MIN_DECODE_SAMPLES + 1]));
    }
}
