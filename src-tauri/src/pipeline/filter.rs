//! Whisper 幻觉过滤：丢弃常见固定套话、短单元循环重复与和上一句完全相同的识别结果。
//!
//! 纯函数模块，供 worker 在识别完成后调用；`test_asr` 不经过此过滤。
const MAX_REPEATED_UNIT_CHARS: usize = 16;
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
fn is_repeated_unit(normalized: &str) -> bool {
    let chars: Vec<char> = normalized.chars().collect();
    let len = chars.len();
    if len < 4 {
        return false;
    }
    let max_unit = (len / 4).min(MAX_REPEATED_UNIT_CHARS);
    (1..=max_unit).any(|unit_len| len % unit_len == 0 && (unit_len..len).all(|i| chars[i] == chars[i % unit_len]))
}
pub fn filter_transcript(text: &str, previous_accepted: Option<&str>) -> Option<String> {
    let trimmed = text.trim();
    let normalized = normalize(trimmed);
    if trimmed.is_empty() || normalized.is_empty() || is_boilerplate(&normalized) || is_repeated_unit(&normalized) {
        return None;
    }
    if previous_accepted.is_some_and(|previous| previous.trim().to_lowercase() == trimmed.to_lowercase()) {
        return None;
    }
    Some(trimmed.to_string())
}
