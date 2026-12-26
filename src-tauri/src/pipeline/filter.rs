//! Whisper 幻觉过滤：丢弃常见固定套话、短单元循环重复与和上一句完全相同的识别结果。
//!
//! 纯函数模块，供 worker 在识别完成后调用；`test_asr` 不经过此过滤。

/// 重复检测允许的最大单元长度（规范化后的字符数）。
const MAX_REPEATED_UNIT_CHARS: usize = 16;

/// 规范化：转小写并只保留字母/数字/文字，去掉空白与标点。
fn normalize(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// 整句规范化后与以下固定套话完全相同时丢弃。
const EXACT_BOILERPLATE: &[&str] = &[
    // 英文
    "thankyou",
    "thanks",
    "thankyouverymuch",
    "thanksalot",
    "thankssomuch",
    "thanksforwatching",
    "thankyouforwatching",
    "thanksforwatchingthisvideo",
    "thankyouforwatchingthisvideo",
    "thankyouforsubscribing",
    "thanksforlistening",
    "thankyouforlistening",
    "pleasesubscribe",
    "likesubscribe",
    "likesubscribeshare",
    "subscribetomychannel",
    // 中文
    "请不吝点赞订阅转发",
    "请不吝点赞订阅转发打赏支持明镜与点点栏目",
    "点赞订阅转发",
    "点赞订阅",
    "请订阅频道",
    "订阅频道",
    "字幕由amaraorg社区提供",
    "谢谢观看",
    "感谢观看",
    "谢谢收看",
    "感谢收看",
    "谢谢大家观看",
    // 日文
    "ご視聴ありがとうございました",
    "ご視聴いただきありがとうございました",
    "チャンネル登録お願いします",
    "チャンネル登録よろしくお願いします",
    // 韩文
    "시청해주셔서감사합니다",
    "구독과좋아요",
    "좋아요와구독",
    "좋아요구독",
];

/// 规范化文本包含以下任一固定片段时丢弃（覆盖带后缀/变体的常见幻觉）。
const CONTAINS_BOILERPLATE: &[&str] = &[
    "请不吝点赞",
    "点点栏目",
    "明镜需要您的支持",
    "字幕由amara",
    "amaraorg",
    "字幕志愿者",
    "字幕提供者",
    "字幕制作",
    "一键三连",
    "请订阅",
    "订阅频道",
    "点赞并订阅",
    "点赞订阅",
    "点赞投币",
    "thanksforwatching",
    "thankyouforwatching",
    "thankyouforsubscribing",
    "thanksforsubscribing",
    "pleasesubscribe",
    "likeandsubscribe",
    "likesubscribeshare",
    "subscribeandlike",
    "subtitlesby",
    "subtitlesprovidedby",
    "subtitleby",
    "チャンネル登録",
    "ご視聴ありがとう",
    "시청해주셔서감사",
    "구독과좋아요",
    "좋아요와구독",
    "구독과알림",
];

fn is_boilerplate(normalized: &str) -> bool {
    EXACT_BOILERPLATE.contains(&normalized)
        || CONTAINS_BOILERPLATE
            .iter()
            .any(|phrase| normalized.contains(phrase))
}

/// 整句是否由一个短单元重复至少 4 次构成（如「哈哈哈哈」「no no no no」「谢谢谢谢谢谢谢谢」）。
fn is_repeated_unit(normalized: &str) -> bool {
    let chars: Vec<char> = normalized.chars().collect();
    let len = chars.len();
    if len < 4 {
        return false;
    }
    let max_unit = (len / 4).min(MAX_REPEATED_UNIT_CHARS);
    for unit_len in 1..=max_unit {
        if len % unit_len != 0 {
            continue;
        }
        let repeats = len / unit_len;
        if repeats < 4 {
            continue;
        }
        let unit = &chars[..unit_len];
        if chars
            .iter()
            .enumerate()
            .all(|(index, ch)| *ch == unit[index % unit_len])
        {
            return true;
        }
    }
    false
}

/// 过滤单条识别结果：返回 `Some(trimmed)` 表示接受，`None` 表示视为无语音/幻觉丢弃。
///
/// - `previous_accepted` 为上一句已接受文本；与当前文本仅大小写不同也视为重复。
pub fn filter_transcript(text: &str, previous_accepted: Option<&str>) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = normalize(trimmed);
    if normalized.is_empty() {
        return None;
    }
    if is_boilerplate(&normalized) {
        return None;
    }
    if is_repeated_unit(&normalized) {
        return None;
    }
    if let Some(previous) = previous_accepted {
        if previous.trim().to_lowercase() == trimmed.to_lowercase() {
            return None;
        }
    }
    Some(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_common_whisper_boilerplate_in_multiple_languages() {
        for sample in [
            "请不吝点赞 订阅 转发",
            "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目",
            "字幕由Amara.org社区提供",
            "Subtitles by Amara.org community",
            "Thank you.",
            "Thanks!",
            "Thanks for watching!",
            "Thank you for watching this video.",
            "Please subscribe and like!",
            "谢谢观看",
            "感谢收看！",
            "ご視聴ありがとうございました",
            "チャンネル登録お願いします！",
            "시청해주셔서 감사합니다",
            "구독과 좋아요 부탁드립니다",
        ] {
            assert_eq!(
                filter_transcript(sample, None),
                None,
                "应过滤常见幻觉：{sample}"
            );
        }
    }

    #[test]
    fn keeps_normal_speech_that_merely_contains_common_words() {
        for sample in [
            "Thank you for your help.",
            "请点赞这条消息",
            "We will subscribe to the plan next week.",
            "今天天气不错",
        ] {
            assert_eq!(
                filter_transcript(sample, None).as_deref(),
                Some(sample),
                "不应误杀正常语音：{sample}"
            );
        }
    }

    #[test]
    fn trims_and_drops_empty_text() {
        assert_eq!(filter_transcript("", None), None);
        assert_eq!(filter_transcript("   \n\t", None), None);
        assert_eq!(filter_transcript("...", None), None);
        assert_eq!(
            filter_transcript("  hello world  ", None).as_deref(),
            Some("hello world")
        );
    }

    #[test]
    fn drops_identical_line_case_insensitively() {
        assert_eq!(filter_transcript("Hello world", Some("hello world")), None);
        assert_eq!(
            filter_transcript("hello world", Some("another line")).as_deref(),
            Some("hello world")
        );
        assert_eq!(
            filter_transcript("Hello world!", Some("hello world")).as_deref(),
            Some("Hello world!")
        );
    }

    #[test]
    fn drops_short_unit_repeated_four_or_more_times() {
        for sample in [
            "哈哈哈哈",
            "哈哈哈哈哈哈",
            "谢谢 谢谢 谢谢 谢谢",
            "no no no no",
            "No. No. No. No.",
            "Thank you. Thank you. Thank you. Thank you.",
            "ok ok ok ok ok",
            "谢谢谢谢谢谢谢谢",
        ] {
            assert_eq!(
                filter_transcript(sample, None),
                None,
                "应过滤重复循环：{sample}"
            );
        }
        // 只重复 3 次不按此规则丢弃。
        assert_eq!(
            filter_transcript("no no no", None).as_deref(),
            Some("no no no")
        );
        assert_eq!(filter_transcript("哈哈哈", None).as_deref(), Some("哈哈哈"));
    }
}
