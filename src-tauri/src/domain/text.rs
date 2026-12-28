//! 字幕文本分段规则：标点识别、显示宽度与自动分段阈值，供流式与非流式识别共用。
/// 句末标点：出现后视为一句话结束，可直接成段。
pub(crate) fn is_sentence_punctuation(ch: char) -> bool { matches!(ch, '。' | '！' | '？' | '!' | '?' | '；' | ';' | '.' | '…') }
/// 分句标点：逗号、冒号；后面仍是同一句，累计内容足够长时才切分。
pub(crate) fn is_clause_punctuation(ch: char) -> bool { matches!(ch, '，' | ',' | '：' | ':') }
/// 可切分标点（数字内的小数点/千分位逗号由调用方另行排除）。
pub(crate) fn is_split_punctuation(ch: char) -> bool { is_sentence_punctuation(ch) || is_clause_punctuation(ch) }
pub(crate) fn is_closing_wrapper(ch: char) -> bool { matches!(ch, '”' | '’' | '"' | '\'' | '）' | ')' | '】' | ']' | '》' | '」' | '』') }
fn last_significant_char(text: &str) -> Option<char> { text.trim_end().chars().rev().find(|ch| !is_closing_wrapper(*ch) && !ch.is_whitespace()) }
pub(crate) fn ends_sentence_punctuation(text: &str) -> bool { last_significant_char(text).is_some_and(is_sentence_punctuation) }
pub(crate) fn ends_clause_punctuation(text: &str) -> bool { last_significant_char(text).is_some_and(is_clause_punctuation) }
/// 全角/中日韩字符宽度记为 2，其余非空白字符记为 1，空白不计。
fn is_wide(ch: char) -> bool { matches!(ch as u32, 0x1100..=0x115F | 0x2E80..=0xA4CF | 0xAC00..=0xD7A3 | 0xF900..=0xFAFF | 0xFE30..=0xFE4F | 0xFF00..=0xFF60 | 0xFFE0..=0xFFE6 | 0x20000..=0x3FFFD) }
pub(crate) fn char_width(ch: char) -> usize { if ch.is_whitespace() { 0 } else if is_wide(ch) { 2 } else { 1 } }
pub(crate) fn text_width(text: &str) -> usize { text.chars().map(char_width).sum() }
/// 自动分段：累计文本宽度达到该值后，遇到逗号/冒号才独立成段（约 18 个汉字或 36 个英文字符）。
pub(crate) const CLAUSE_SPLIT_MIN_WIDTH: usize = 36;
/// 拼接两段识别文本：英文/ASCII 词之间补空格，中文之间直接相连。
pub(crate) fn join_text(left: &str, right: &str) -> String {
    let left = left.trim_end(); let right = right.trim_start();
    if left.is_empty() { return right.to_string(); }
    if right.is_empty() { return left.to_string(); }
    let ascii_left = left.chars().next_back().is_some_and(|ch| ch.is_ascii_alphanumeric() || matches!(ch, ',' | '.' | '!' | '?' | ':' | ';' | ')' | '"' | '\''));
    let ascii_right = right.chars().next().is_some_and(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '"' | '\'' | '('));
    let mut out = String::with_capacity(left.len() + right.len() + 1);
    out.push_str(left);
    if ascii_left && ascii_right { out.push(' '); }
    out.push_str(right);
    out
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn punctuation_detection_skips_closing_wrappers() {
        assert!(ends_sentence_punctuation("你好。") && ends_sentence_punctuation("你好。”") && ends_sentence_punctuation("Done.\"") && ends_sentence_punctuation("好！）"));
        assert!(ends_clause_punctuation("你好，") && ends_clause_punctuation("Hello, \""));
        assert!(!ends_sentence_punctuation("你好，") && !ends_clause_punctuation("你好。") && !ends_sentence_punctuation(""));
        assert!(is_split_punctuation('，') && is_split_punctuation('。') && !is_split_punctuation('你'));
    }
    #[test]
    fn display_width_weights_cjk_and_ignores_whitespace() {
        assert_eq!(text_width("你好， world."), 12);
        assert_eq!(text_width("   "), 0);
        assert_eq!(join_text("Hello,", "world."), "Hello, world.");
        assert_eq!(join_text("你好，", "世界。"), "你好，世界。");
    }
}
