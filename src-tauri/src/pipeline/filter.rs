//! Whisper 幻觉过滤：丢弃常见固定套话、短单元循环重复、纯括号注释与和上一句完全相同的识别结果。
//!
//! 纯函数模块，供 worker 在识别完成后调用；`test_asr` 不经过此过滤。
const MAX_REPEATED_UNIT_CHARS: usize = 24;
fn normalize(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(|c| c.to_lowercase()).collect()
}
const EXACT_BOILERPLATE: &str = "
thankyou thanks thankyouverymuch thanksalot thankssomuch thanksforlistening thankyouforlistening
subscribetomychannel likesubscribe 谢谢观看 感谢观看 谢谢收看 感谢收看 谢谢大家观看 좋아요구독";
const CONTAINS_BOILERPLATE: &str = "
请不吝点赞 点点栏目 明镜需要您的支持 字幕由amara amaraorg 字幕志愿者 字幕提供者 字幕制作 一键三连
请订阅 订阅频道 点赞并订阅 点赞订阅 点赞投币 thanksforwatching thankyouforwatching
thankyouforsubscribing thanksforsubscribing pleasesubscribe likeandsubscribe likesubscribeshare
subscribeandlike subtitlesby subtitlesprovidedby subtitleby チャンネル登録 ご視聴ありがとう
시청해주셔서감사 구독과좋아요 좋아요와구독 구독과알림";
fn is_boilerplate(normalized: &str) -> bool {
    EXACT_BOILERPLATE.split_whitespace().any(|phrase| phrase == normalized) || CONTAINS_BOILERPLATE.split_whitespace().any(|phrase| normalized.contains(phrase))
}
/// 检测连续重复片段：整句循环，或局部循环占据至少一半内容（如“不然的话它帐会烫”×3、“鸡鸡鸡鸡鸡鸡”）。
fn is_repetition_loop(chars: &[char]) -> bool {
    let len = chars.len();
    if len < 4 {
        return false;
    }
    let max_unit = (len / 2).min(MAX_REPEATED_UNIT_CHARS);
    for unit_len in 1..=max_unit {
        let mut start = 0;
        while start + unit_len <= len {
            let mut run = 1;
            while start + (run + 1) * unit_len <= len && chars[start..start + unit_len].iter().eq(chars[start + run * unit_len..start + (run + 1) * unit_len].iter()) {
                run += 1;
            }
            let covered = run * unit_len;
            if (run >= 3 && covered * 2 >= len) || (run == 2 && unit_len >= 4 && covered * 10 >= len * 8) || (run >= 5 && unit_len <= 2) {
                return true;
            }
            start += if run > 1 { covered } else { 1 };
        }
    }
    false
}
/// 纯括号注释（“(音乐)”“[BLANK_AUDIO]”“(Some people search)”等）不是有效字幕。
fn is_annotation(trimmed: &str) -> bool {
    [('(', ')'), ('（', '）'), ('[', ']'), ('【', '】')].iter().any(|(open, close)| trimmed.starts_with(*open) && trimmed.ends_with(*close))
}
pub fn filter_transcript(text: &str, previous_accepted: Option<&str>) -> Option<String> {
    let trimmed = text.trim();
    let normalized = normalize(trimmed);
    let chars: Vec<char> = normalized.chars().collect();
    if trimmed.is_empty() || normalized.is_empty() || is_boilerplate(&normalized) || is_annotation(trimmed) || is_repetition_loop(&chars) {
        return None;
    }
    if previous_accepted.is_some_and(|previous| previous.trim().to_lowercase() == trimmed.to_lowercase()) {
        return None;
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
            assert_eq!(filter_transcript(sample, None), None, "应过滤常见幻觉：{sample}");
        }
    }

    #[test]
    fn keeps_normal_speech_that_merely_contains_common_words() {
        for sample in ["Thank you for your help.", "请点赞这条消息", "We will subscribe to the plan next week.", "今天天气不错"] {
            assert_eq!(filter_transcript(sample, None).as_deref(), Some(sample), "不应误杀正常语音：{sample}");
        }
    }

    #[test]
    fn trims_and_drops_empty_annotation_and_punctuation_only_text() {
        assert_eq!(filter_transcript("", None), None);
        assert_eq!(filter_transcript("   \n\t", None), None);
        assert_eq!(filter_transcript("...", None), None);
        assert_eq!(filter_transcript("(音乐)", None), None);
        assert_eq!(filter_transcript("[BLANK_AUDIO]", None), None);
        assert_eq!(filter_transcript("（笑声）", None), None);
        assert_eq!(filter_transcript("【字幕】", None), None);
        assert_eq!(filter_transcript("  hello world  ", None).as_deref(), Some("hello world"));
    }

    #[test]
    fn drops_identical_line_case_insensitively() {
        assert_eq!(filter_transcript("Hello world", Some("hello world")), None);
        assert_eq!(filter_transcript("hello world", Some("another line")).as_deref(), Some("hello world"));
        assert_eq!(filter_transcript("Hello world!", Some("hello world")).as_deref(), Some("Hello world!"));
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
            assert_eq!(filter_transcript(sample, None), None, "应过滤重复循环：{sample}");
        }
        // 三连重复覆盖整句同样视为循环；长度不足 4 的短串不触发。
        assert_eq!(filter_transcript("no no no", None), None);
        assert_eq!(filter_transcript("哈哈哈", None).as_deref(), Some("哈哈哈"));
    }

    #[test]
    fn drops_long_repeated_sentence_and_partial_loops() {
        assert_eq!(filter_transcript("不然的话它帐会烫不然的话它帐会烫不然的话它帐会烫", None), None);
        assert_eq!(filter_transcript("鸡鸡鸡鸡鸡鸡", None), None);
        assert_eq!(filter_transcript("This is a normal sentence with no loop.", None).as_deref(), Some("This is a normal sentence with no loop."));
    }
}
