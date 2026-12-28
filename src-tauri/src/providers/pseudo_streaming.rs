//! 离线模型的伪流式适配（X-ASR-zh-en、TinyASR）：按分段配置做能量 VAD，语音段内按 0.5 s 起步增量重解码当前缓冲；
//! 停顿收束；开启自动分段时按内容算法切分（句末标点直接切，逗号/冒号需累计文本宽度达标），不受最长分段时长限制；
//! 关闭自动分段时连续语音达到最长时长后优先在最近标点处切分，无标点时按最低能量兜底。
use crate::audio::segmenter::{Segmenter, SegmenterConfig};
use crate::domain::error::AppResult;
use crate::domain::text::{is_clause_punctuation, is_sentence_punctuation, text_width, CLAUSE_SPLIT_MIN_WIDTH};
use crate::providers::{FinishedSegment, StreamConfig, StreamingStream};
use std::collections::VecDeque;
use std::sync::Arc;

pub(crate) const SAMPLE_RATE: usize = 16_000;
/// 伪流式 partial 的最短重解码间隔（0.5 秒音频）。
const PSEUDO_PARTIAL_MIN_SAMPLES: usize = SAMPLE_RATE / 2;
/// 关闭自动分段时，长段在达到最长时长后按标点兜底切分：在整段范围内找句末标点，其次找逗号等分句标点。
const SMART_SPLIT_LOOKBACK_MS: usize = 15000;
const SMART_SPLIT_MIN_PREFIX_MS: usize = 2000;
const SMART_SPLIT_MIN_TAIL_MS: usize = 200;
/// 自动分段：句末标点至少积累 2 s 再切（避免 partial 中途误判句号把句子切碎）；
/// 逗号/冒号除前缀至少 2 s 外，还要求累计文本宽度达到 `CLAUSE_SPLIT_MIN_WIDTH`，短分句继续累积。
const AUTO_SPLIT_MIN_SENTENCE_MS: usize = 2000;
const AUTO_SPLIT_MIN_CLAUSE_MS: usize = 2000;
/// 切点留在下一个词开始前 240 ms，给尾段解码保留左侧上下文，避免首字被吞。
const SMART_SPLIT_LEAD_IN_MS: usize = 240;
/// 关闭自动分段时，流内分段器在 `max_segment_ms` 之上预留的缓冲：流自行按标点切分，来不及切分时由分段器按能量兜底。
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
/// 标点切分点：切分采样偏移、前缀文本，以及切点回看音频里可能被尾段重复识别的词。
#[derive(Debug, PartialEq)]
struct SplitPoint { split: usize, prefix: String, overlap: Option<String> }
#[derive(Clone, Copy, PartialEq, Eq)]
enum SplitKind { Sentence, Clause }
/// 在识别出的片段时间戳里找最近一个可切分的标点；切点取标点后一个片段的开始时间减去前置上下文，
/// 并限制在回看窗口内；`min_prefix_ms` 约束切出的前缀不短于该时长，`min_prefix_width` 约束前缀文本宽度。
fn punctuation_split_with(segment: &DecodedSegment, pending_len: usize, min_prefix_ms: usize, kind: SplitKind, min_prefix_width: usize) -> Option<SplitPoint> {
    let pieces = &segment.pieces;
    if pieces.len() < 2 || pending_len == 0 || segment.prefixes.len() != pieces.len() { return None; }
    let max_split = pending_len.saturating_sub(ms_to_samples(SMART_SPLIT_MIN_TAIL_MS));
    let min_split = pending_len.saturating_sub(ms_to_samples(SMART_SPLIT_LOOKBACK_MS)).max(ms_to_samples(min_prefix_ms));
    let lead_in = ms_to_samples(SMART_SPLIT_LEAD_IN_MS);
    let mut chosen = None;
    for index in 0..pieces.len() - 1 {
        let Some(prefix) = segment.prefixes[index].as_ref() else { continue; };
        if text_width(prefix) < min_prefix_width { continue; }
        let Some(last) = pieces[index].text.trim().chars().last() else { continue; };
        let hit = match kind { SplitKind::Sentence => is_sentence_punctuation(last), SplitKind::Clause => is_clause_punctuation(last) };
        if !hit { continue; }
        let next_start = pieces[index + 1].start;
        if !next_start.is_finite() || next_start <= 0.0 { continue; }
        let mut split = ((next_start * SAMPLE_RATE as f32) as usize).saturating_sub(lead_in);
        let end = pieces[index].end.filter(|end| end.is_finite() && *end > 0.0);
        if let Some(end) = end { split = split.max((end * SAMPLE_RATE as f32) as usize); }
        if split >= min_split && split <= max_split {
            let overlap = match end {
                Some(end) if split >= (end * SAMPLE_RATE as f32) as usize => None,
                _ => {
                    let text = pieces[index].text.trim();
                    text.chars().any(char::is_alphanumeric).then(|| text.to_string())
                }
            };
            chosen = Some(SplitPoint { split, prefix: prefix.clone(), overlap });
        }
    }
    chosen
}
fn punctuation_split(segment: &DecodedSegment, pending_len: usize, min_prefix_ms: usize) -> Option<SplitPoint> {
    punctuation_split_with(segment, pending_len, min_prefix_ms, SplitKind::Sentence, 0)
        .or_else(|| punctuation_split_with(segment, pending_len, min_prefix_ms, SplitKind::Clause, 0))
}
/// 按当前模式选择标点切分：自动分段只按内容判断（句末标点 ≥2 s；逗号/冒号还需累计文本宽度达标），
/// 不受 `max_segment_ms` 影响；关闭自动分段时只在达到最长时长后按标点兜底。
fn punctuation_split_for(segment: &DecodedSegment, pending_len: usize, over_max: bool, auto_segment: bool) -> Option<SplitPoint> {
    if auto_segment {
        return punctuation_split_with(segment, pending_len, AUTO_SPLIT_MIN_SENTENCE_MS, SplitKind::Sentence, 0)
            .or_else(|| punctuation_split_with(segment, pending_len, AUTO_SPLIT_MIN_CLAUSE_MS, SplitKind::Clause, CLAUSE_SPLIT_MIN_WIDTH));
    }
    if over_max { return punctuation_split(segment, pending_len, SMART_SPLIT_MIN_PREFIX_MS); }
    None
}
/// 去掉尾段开头重复识别出的上一段末尾词（回看音频与上一段重叠导致）。
fn is_overlap_boundary(ch: char) -> bool {
    ch.is_whitespace() || ch.is_ascii_punctuation() || matches!(ch, '，' | '。' | '、' | '；' | '：' | '！' | '？' | '…' | '“' | '”' | '‘' | '’')
}
fn strip_overlap(text: &str, overlap: &str) -> String {
    let trimmed = text.trim_start();
    let overlap = overlap.trim();
    if overlap.is_empty() { return trimmed.to_string(); }
    let base = overlap.trim_end_matches([',', '，', '。', '、', '；', ';', '：', ':', '！', '!', '？', '?', '…']);
    let base = if base.is_empty() { overlap } else { base };
    let Some(head) = trimmed.get(..base.len()) else { return trimmed.to_string(); };
    if !head.eq_ignore_ascii_case(base) { return trimmed.to_string(); }
    let rest = &trimmed[base.len()..];
    if base.chars().next_back().is_some_and(|ch| ch.is_ascii_alphanumeric()) && rest.chars().next().is_some_and(|ch| ch.is_ascii_alphanumeric()) {
        return trimmed.to_string();
    }
    rest.trim_start_matches(is_overlap_boundary).to_string()
}

struct QueuedSegment { samples: Vec<f32>, text: Option<String>, overlap: Option<String> }

/// 通用的伪流式识别流：所有离线模型共用同一套分段与自动分段规则。
pub(crate) struct PseudoStream {
    decoder: Arc<dyn PseudoDecoder>,
    segmenter_config: SegmenterConfig,
    segmenter: Segmenter,
    finished: VecDeque<QueuedSegment>,
    max_samples: Option<usize>,
    auto_segment: bool,
    partial_text: String,
    partial_samples: usize,
    last_decode_ms: u32,
    decode_ms: u32,
    tail_overlap: Option<String>,
}
impl PseudoStream {
    pub(crate) fn new(decoder: Arc<dyn PseudoDecoder>, config: &StreamConfig) -> Self {
        let segmenter_config = SegmenterConfig {
            sample_rate: SAMPLE_RATE as u32, silence_ms: config.silence_ms, min_speech_ms: config.min_speech_ms,
            max_segment_ms: (!config.auto_segment).then(|| config.max_segment_ms.saturating_add(SMART_SPLIT_SLACK_MS)), threshold: config.threshold,
        };
        let max_samples = (!config.auto_segment).then(|| config.max_segment_ms as usize * SAMPLE_RATE / 1000);
        Self {
            decoder, segmenter: Segmenter::new(segmenter_config.clone()), segmenter_config, finished: VecDeque::new(),
            max_samples, auto_segment: config.auto_segment, partial_text: String::new(), partial_samples: 0, last_decode_ms: 0, decode_ms: 0,
            tail_overlap: None,
        }
    }
    fn clear_partial(&mut self) { self.partial_text.clear(); self.partial_samples = 0; self.last_decode_ms = 0; }
    fn strip_tail_overlap(&self, text: &str) -> String {
        match self.tail_overlap.as_deref() { Some(overlap) => strip_overlap(text, overlap), None => text.trim_start().to_string() }
    }
}
impl StreamingStream for PseudoStream {
    fn accept_samples(&mut self, samples: &[f32]) -> AppResult<()> {
        if samples.is_empty() { return Ok(()); }
        for segment in self.segmenter.push(samples) {
            self.decoder.prepare_segment(&segment);
            let overlap = self.tail_overlap.take();
            self.finished.push_back(QueuedSegment { samples: segment, text: None, overlap });
        }
        Ok(())
    }
    fn partial(&mut self) -> AppResult<String> {
        let pending_len = self.segmenter.pending_speech().len();
        if pending_len < self.partial_samples { self.clear_partial(); }
        if pending_len < MIN_DECODE_SAMPLES { return Ok(self.partial_text.clone()); }
        let over_max = self.max_samples.is_some_and(|max| pending_len >= max);
        // 增量重解码整段缓冲：最短 0.5 s；解码越慢，下一次间隔按上次耗时自适应拉长，避免堆积；关闭自动分段且达到最长时长时强制解码以定位标点。
        let cadence = pseudo_partial_cadence(self.last_decode_ms);
        if self.partial_text.is_empty() || over_max || pending_len - self.partial_samples >= cadence {
            let decoded = self.decoder.decode(self.segmenter.pending_speech(), false);
            self.last_decode_ms = decoded.elapsed_ms;
            self.decode_ms = self.decode_ms.saturating_add(decoded.elapsed_ms);
            self.partial_samples = pending_len;
            self.partial_text = self.strip_tail_overlap(&decoded.text);
            let punctuation = punctuation_split_for(&decoded, pending_len, over_max, self.auto_segment);
            let split = punctuation.and_then(|point| self.segmenter.split_speech_at(point.split).map(|samples| (samples, point)));
            if let Some((samples, point)) = split {
                let prefix = self.strip_tail_overlap(&point.prefix);
                if prefix.is_empty() {
                    let overlap = self.tail_overlap.take();
                    self.tail_overlap = point.overlap;
                    self.partial_text.clear();
                    self.finished.push_back(QueuedSegment { samples, text: None, overlap });
                } else {
                    self.tail_overlap = point.overlap;
                    self.partial_text = prefix.clone();
                    self.finished.push_back(QueuedSegment { samples, text: Some(prefix), overlap: None });
                }
            } else if over_max {
                if let Some(samples) = self.segmenter.split_pending_at_lowest_energy() {
                    let overlap = self.tail_overlap.take();
                    self.finished.push_back(QueuedSegment { samples, text: None, overlap });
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
            None => {
                if !can_decode(&queued.samples) { (String::new(), 0) } else {
                    let decoded = self.decoder.decode(&queued.samples, true);
                    let text = match queued.overlap.as_deref() { Some(overlap) => strip_overlap(&decoded.text, overlap), None => decoded.text.trim_start().to_string() };
                    (text, decoded.elapsed_ms)
                }
            }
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
        self.tail_overlap = None;
        Ok(())
    }
    fn take_decode_ms(&mut self) -> u32 { std::mem::take(&mut self.decode_ms) }
    fn detected_language(&self) -> Option<String> { self.decoder.detected_language(&self.partial_text) }
    fn segment_duration_ms(&self) -> u32 { (self.segmenter.pending_speech().len() * 1000 / SAMPLE_RATE) as u32 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::text::is_split_punctuation;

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
        let split = punctuation_split(&sentence, 160_000, SMART_SPLIT_MIN_PREFIX_MS).expect("句末切分");
        assert_eq!((split.split, split.prefix.as_str(), split.overlap), (108_160, "一二三四五六七。", None));
        let clause_items = [(" 一", 0.1), (" 二", 1.0), (" 三", 2.0), (" 四", 3.0), (" ，", 3.5), (" 五", 4.0), (" 六", 5.0), (" 七", 6.0), (" 八", 7.0), (" 九", 7.9)];
        let clause = segment(&clause_items);
        let split = punctuation_split(&clause, 160_000, SMART_SPLIT_MIN_PREFIX_MS).expect("分句切分");
        assert_eq!((split.split, split.prefix.as_str()), (60_160, "一二三四，"));
        let mixed_items = [(" 一", 0.1), (" 二", 1.0), (" 三", 2.0), (" ，", 2.5), (" 四", 3.0), (" 五", 4.0), (" 六", 5.0), (" 。", 5.5), (" 七", 6.0), (" 八", 7.0)];
        let mixed = segment(&mixed_items);
        assert_eq!(punctuation_split(&mixed, 160_000, SMART_SPLIT_MIN_PREFIX_MS).map(|point| point.split), Some(92_160));
        let lookback_items = [(" 一", 0.1), (" 。", 0.5), (" 二", 1.0), (" 三", 9.0), (" ，", 9.5), (" 四", 10.0)];
        let lookback = segment(&lookback_items);
        assert_eq!(punctuation_split(&lookback, 160_000, SMART_SPLIT_MIN_PREFIX_MS).map(|point| point.split), Some(156_160));
    }

    #[test]
    fn auto_segment_uses_content_thresholds_and_ignores_over_max() {
        // 逗号在 0.5 s 处，前缀不足 2 s：自动分段不切
        let early = segment(&[(" 你", 0.1), (" 好", 0.3), (" ，", 0.5), (" 世", 0.7), (" 界", 1.0)]);
        assert_eq!(punctuation_split_for(&early, 19_200, false, true), None);
        assert_eq!(punctuation_split_for(&early, 19_200, false, false), None);
        // 逗号前缀达到 2 s 但累计文本过短：不切，避免产生碎片
        let short_clause = segment(&[(" 你", 0.1), (" 好", 0.3), (" ，", 0.5), (" 世", 2.4), (" 界", 2.6)]);
        assert_eq!(punctuation_split_for(&short_clause, 48_000, false, true), None);
        // 逗号前缀达到 2 s 且累计文本宽度达标：切分
        let long_clause = segment(&[(" 今天天气真的非常非常好我们一起去公园散步吧", 0.1), (" ，", 2.1), (" 然后", 2.4), (" 回家", 2.7)]);
        let point = punctuation_split_for(&long_clause, 48_000, false, true).expect("长分句切分");
        assert_eq!((point.split, point.prefix.as_str()), (34_560, "今天天气真的非常非常好我们一起去公园散步吧，"));
        // 句号前缀不足 2 s 不切（避免 partial 中途误判句号）
        let short_period = segment(&[(" 你", 0.1), (" 好", 0.3), (" 。", 0.5), (" 世", 1.5)]);
        assert_eq!(punctuation_split_for(&short_period, 28_800, false, true), None);
        // 句号前缀达到 2 s 即可切
        let period = segment(&[(" 你", 0.1), (" 好", 0.3), (" 。", 0.5), (" 世", 2.4)]);
        let point = punctuation_split_for(&period, 48_000, false, true).expect("句末切分");
        assert_eq!(point.split, 34_560);
        // 无标点不切
        let plain = segment(&[(" 你", 0.1), (" 好", 0.3), (" 世", 0.5), (" 界", 0.7)]);
        assert_eq!(punctuation_split_for(&plain, 19_200, false, true), None);
        // 自动分段不受最长时长影响：即使传入 over_max 也不按 1 s 前缀兜底
        let over = segment(&[(" 你", 0.1), (" 好", 0.3), (" ，", 0.5), (" 世", 1.3)]);
        assert_eq!(punctuation_split_for(&over, 25_600, true, true), None);
        // 关闭自动分段：达到最长时长后按标点兜底（仍需 2 s 前缀）
        let fallback = segment(&[(" 你", 0.1), (" 好", 0.3), (" ，", 0.5), (" 世", 2.4), (" 界", 2.6)]);
        assert_eq!(punctuation_split_for(&fallback, 48_000, true, false).map(|point| point.split), Some(34_560));
        assert_eq!(punctuation_split_for(&fallback, 48_000, false, false), None);
        // 回看音频与标点词重叠时记录需要去重的词；已知结束时间且不重叠时为 None
        let overlap = segment(&[(" Alright.", 0.1), (" let's", 2.4), (" go", 2.7)]);
        let point = punctuation_split_for(&overlap, 48_000, false, true).expect("重叠切分");
        assert_eq!((point.split, point.overlap.as_deref()), (34_560, Some("Alright.")));
        let clamped = DecodedSegment {
            text: "你好。世界".into(),
            pieces: vec![
                TimedPiece { text: "你".into(), start: 0.1, end: Some(0.25) },
                TimedPiece { text: "好。".into(), start: 0.3, end: Some(2.05) },
                TimedPiece { text: "世".into(), start: 2.15, end: Some(2.35) },
                TimedPiece { text: "界".into(), start: 2.45, end: Some(2.6) },
            ],
            prefixes: vec![None, Some("你好。".into()), None, None],
            elapsed_ms: 0,
        };
        let point = punctuation_split_for(&clamped, 48_000, false, true).expect("钳制切分");
        assert_eq!((point.split, point.overlap), (32_800, None));
    }
    #[test]
    fn auto_segment_ignores_max_segment_duration() {
        struct EmptyDecoder;
        impl PseudoDecoder for EmptyDecoder {
            fn decode(&self, _samples: &[f32], _final_pass: bool) -> DecodedSegment { DecodedSegment::empty(0) }
        }
        let tone = |ms: u32| -> Vec<f32> { (0..(SAMPLE_RATE * ms as usize / 1000)).map(|i| ((i as f32) * 0.17).sin() * 0.3).collect() };
        let base = StreamConfig { silence_ms: 150, min_speech_ms: 100, max_segment_ms: 1000, auto_segment: true, threshold: 0.012, language: None };
        let lead = vec![0.0; SAMPLE_RATE / 10];
        let mut auto = PseudoStream::new(Arc::new(EmptyDecoder), &base);
        auto.accept_samples(&lead).unwrap();
        auto.accept_samples(&tone(1500)).unwrap();
        let _ = auto.partial().unwrap();
        assert!(!auto.is_endpoint(), "自动分段不应受最长分段时长限制");
        assert!(auto.segment_duration_ms() >= 1500);
        let mut manual = PseudoStream::new(Arc::new(EmptyDecoder), &StreamConfig { auto_segment: false, ..base });
        manual.accept_samples(&lead).unwrap();
        manual.accept_samples(&tone(1500)).unwrap();
        let _ = manual.partial().unwrap();
        assert!(manual.is_endpoint(), "关闭自动分段时仍按最长分段时长切分");
    }
    #[test]
    fn auto_segment_splits_long_clause_once_and_keeps_tail() {
        struct ClauseDecoder;
        impl PseudoDecoder for ClauseDecoder {
            fn decode(&self, _samples: &[f32], _final_pass: bool) -> DecodedSegment {
                let prefix = "今天天气真的非常非常好我们一起去公园散步吧，";
                DecodedSegment {
                    text: "今天天气真的非常非常好我们一起去公园散步吧，然后回家".into(),
                    pieces: vec![
                        TimedPiece { text: "今天天气真的非常非常好我们一起去公园散步吧".into(), start: 0.1, end: None },
                        TimedPiece { text: "，".into(), start: 2.1, end: None },
                        TimedPiece { text: "然后".into(), start: 2.4, end: None },
                        TimedPiece { text: "回家".into(), start: 2.7, end: None },
                    ],
                    prefixes: vec![None, Some(prefix.into()), None, None],
                    elapsed_ms: 0,
                }
            }
        }
        let tone = |ms: u32| -> Vec<f32> { (0..(SAMPLE_RATE * ms as usize / 1000)).map(|i| ((i as f32) * 0.17).sin() * 0.3).collect() };
        let config = StreamConfig { silence_ms: 150, min_speech_ms: 100, max_segment_ms: 1000, auto_segment: true, threshold: 0.012, language: None };
        let mut stream = PseudoStream::new(Arc::new(ClauseDecoder), &config);
        stream.accept_samples(&vec![0.0; SAMPLE_RATE / 10]).unwrap();
        stream.accept_samples(&tone(2500)).unwrap();
        assert_eq!(stream.partial().unwrap(), "今天天气真的非常非常好我们一起去公园散步吧，");
        assert!(stream.is_endpoint());
        let finished = stream.finish_segment().unwrap();
        assert_eq!((finished.text.as_str(), finished.samples.len()), ("今天天气真的非常非常好我们一起去公园散步吧，", 34_560));
        assert!(!stream.is_endpoint());
    }

    #[test]
    fn strip_overlap_removes_repeated_leading_word_only() {
        assert_eq!(strip_overlap("Alright, let's look", "Alright,"), "let's look");
        assert_eq!(strip_overlap("Alright,", "Alright,"), "");
        assert_eq!(strip_overlap("Alrighty, let's look", "Alright,"), "Alrighty, let's look");
        assert_eq!(strip_overlap("你好，世界", "你好，"), "世界");
        assert_eq!(strip_overlap("世界，你好", "你好，"), "世界，你好");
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
