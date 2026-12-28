//! 非流式模型（Whisper / OpenAI / Qwen3-ASR 等）的标点自动分段：整段识别完成后按内容算法拆成多条字幕，
//! 并按字符数比例把音频采样分配给各条字幕。流式模型在识别过程中按同一套规则切分音频，不走这里。
use crate::domain::text::{ends_clause_punctuation, ends_sentence_punctuation, is_closing_wrapper, is_split_punctuation, join_text, text_width, CLAUSE_SPLIT_MIN_WIDTH};
/// 数字之间的 `.` 或 `,`（如 3.14、1,000）不作为切分标点。
fn between_digits(text: &str, index: usize, ch: char) -> bool {
    if ch != '.' && ch != ',' { return false; }
    let prev = text[..index].chars().next_back();
    let next = text[index + ch.len_utf8()..].chars().next();
    prev.is_some_and(|c| c.is_ascii_digit()) && next.is_some_and(|c| c.is_ascii_digit())
}
/// 把整段识别文本按标点拆分为候选片段：在标点（连续标点及紧随的右引号/右括号视作一个整体）后切分，
/// 去掉首尾空白与空片段；只有标点的片段并入前一条，避免产生无意义碎片。无标点或只有一个片段时返回原文（去首尾空白）。
pub(crate) fn split_text_at_punctuation(text: &str) -> Vec<String> {
    let mut pieces: Vec<String> = Vec::new();
    let push = |pieces: &mut Vec<String>, raw: &str| {
        let piece = raw.trim();
        if piece.is_empty() { return; }
        if !piece.chars().any(char::is_alphanumeric) {
            if let Some(previous) = pieces.last_mut() { previous.push_str(piece); return; }
        }
        pieces.push(piece.to_string());
    };
    let mut chars = text.char_indices().peekable();
    let mut start = 0usize;
    while let Some((index, ch)) = chars.next() {
        if ch == '\n' || ch == '\r' {
            push(&mut pieces, &text[start..index]);
            while let Some(&(next_index, next)) = chars.peek() {
                if next == '\n' || next == '\r' || next.is_whitespace() { chars.next(); start = next_index + next.len_utf8(); } else { break; }
            }
            if start < index + ch.len_utf8() { start = index + ch.len_utf8(); }
            continue;
        }
        if !is_split_punctuation(ch) || between_digits(text, index, ch) { continue; }
        // 连续标点（如 "..."、"!?"、"……”"）及紧随的右引号/右括号作为一次切分。
        let mut end = index + ch.len_utf8();
        while let Some(&(next_index, next)) = chars.peek() {
            if (is_split_punctuation(next) && !between_digits(text, next_index, next)) || is_closing_wrapper(next) {
                chars.next();
                end = next_index + next.len_utf8();
            } else { break; }
        }
        // 英文句点后紧跟字母，或前面是缩写里的点（如 U.S.、e.g.、3.14 已排除）不切分，避免把缩写拆碎。
        let abbreviation_period = text[..index].chars().next_back().is_some_and(|prev| prev.is_ascii_alphabetic())
            && text[..index].chars().rev().nth(1) == Some('.');
        if ch == '.' && (abbreviation_period || chars.peek().is_some_and(|&(_, next)| next.is_ascii_alphabetic())) { continue; }
        push(&mut pieces, &text[start..end]);
        start = end;
    }
    push(&mut pieces, &text[start..]);
    if pieces.is_empty() { let trimmed = text.trim(); if !trimmed.is_empty() { pieces.push(trimmed.to_string()); } }
    pieces
}
/// 自动分段算法：句末标点直接结束当前段；逗号/冒号只有累计文本宽度达到阈值才切分，否则继续累积，
/// 避免产生过短碎片。每个切分结果都是最终字幕段，后续不再合并。
fn split_text_for_subtitles(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut current = String::new();
    for piece in split_text_at_punctuation(text) {
        current = if current.is_empty() { piece } else { join_text(&current, &piece) };
        if ends_sentence_punctuation(&current) || (ends_clause_punctuation(&current) && text_width(&current) >= CLAUSE_SPLIT_MIN_WIDTH) {
            out.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() { out.push(current); }
    out
}
/// 一条拆分后的字幕文本及其在原始音频中的采样区间（`start..end`）。
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TextPiece { pub text: String, pub start_sample: usize, pub end_sample: usize }
/// 按标点拆分文本，并按非空白字符数比例分配采样区间；不拆分时返回单条完整区间。
pub(crate) fn split_text_pieces(text: &str, sample_len: usize) -> Vec<TextPiece> {
    let texts = split_text_for_subtitles(text);
    if texts.len() <= 1 {
        return vec![TextPiece { text: texts.into_iter().next().unwrap_or_default(), start_sample: 0, end_sample: sample_len }];
    }
    let weights: Vec<usize> = texts.iter().map(|piece| piece.chars().filter(|ch| !ch.is_whitespace()).count().max(1)).collect();
    let total: usize = weights.iter().sum();
    let count = texts.len();
    let mut out = Vec::with_capacity(count);
    let (mut consumed, mut start) = (0usize, 0usize);
    for (index, (text, weight)) in texts.into_iter().zip(weights).enumerate() {
        consumed += weight;
        let end = if index + 1 == count { sample_len } else { (sample_len * consumed / total).min(sample_len) };
        let min_end = (start + 1).min(sample_len);
        let end = end.clamp(min_end, sample_len);
        out.push(TextPiece { text, start_sample: start, end_sample: end });
        start = end;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_chinese_and_english_at_commas_and_periods() {
        assert_eq!(split_text_at_punctuation("今天天气很好，我们一起去公园散步吧。然后我们去吃饭，再去看电影。"),
            vec!["今天天气很好，", "我们一起去公园散步吧。", "然后我们去吃饭，", "再去看电影。"]);
        assert_eq!(split_text_at_punctuation("Hello, world. How are you? Fine!"), vec!["Hello,", "world.", "How are you?", "Fine!"]);
        assert_eq!(split_text_at_punctuation("  no punctuation here  "), vec!["no punctuation here"]);
        assert_eq!(split_text_at_punctuation(""), Vec::<String>::new());
        assert_eq!(split_text_at_punctuation("等等... 让我想想…… 好的：开始！"), vec!["等等...", "让我想想……", "好的：", "开始！"]);
    }

    #[test]
    fn keeps_numbers_abbreviations_and_newlines_intact() {
        assert_eq!(split_text_at_punctuation("Pi is 3.14 and total is 1,000 dollars."), vec!["Pi is 3.14 and total is 1,000 dollars."]);
        assert_eq!(split_text_at_punctuation("The U.S. economy is strong."), vec!["The U.S. economy is strong."]);
        assert_eq!(split_text_at_punctuation("First line\nSecond line"), vec!["First line", "Second line"]);
        // 仅有标点的片段并入前一条
        assert_eq!(split_text_at_punctuation("好的。 。 继续"), vec!["好的。。", "继续"]);
        // 句末标点后的右引号留在前一段，不落到下一段开头
        assert_eq!(split_text_at_punctuation("你好。”我们走。"), vec!["你好。”", "我们走。"]);
    }

    #[test]
    fn allocates_samples_proportionally_with_full_coverage() {
        let pieces = split_text_pieces("abcd, efgh. ijkl", 1000);
        assert_eq!(pieces.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), vec!["abcd, efgh.", "ijkl"]);
        assert_eq!((pieces[0].start_sample, pieces[0].end_sample), (0, 714));
        assert_eq!((pieces[1].start_sample, pieces[1].end_sample), (714, 1000));
        let whole = split_text_pieces("single sentence", 1000);
        assert_eq!(whole, vec![TextPiece { text: "single sentence".into(), start_sample: 0, end_sample: 1000 }]);
        let tiny = split_text_pieces("a, b, c", 2);
        assert_eq!(tiny.len(), 1);
        assert_eq!((tiny[0].start_sample, tiny[0].end_sample), (0, 2));
        let merged = split_text_pieces("Verification, both runtime and formal are great tools. Require judgment.", 1600);
        assert_eq!(merged.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), vec!["Verification, both runtime and formal are great tools.", "Require judgment."]);
        let long_clause = split_text_pieces(&format!("{}, next sentence.", "a".repeat(130)), 1600);
        assert_eq!(long_clause.len(), 2);
    }

    #[test]
    fn splits_long_clauses_and_sentences_without_remerging() {
        let long = split_text_pieces("This is a long clause, and another long clause, and the end.", 1000);
        assert_eq!(long.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), vec!["This is a long clause, and another long clause,", "and the end."]);
        let short = split_text_pieces("你好，世界。", 1000);
        assert_eq!(short.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), vec!["你好，世界。"]);
        let sentences = split_text_pieces("Hi. Ok.", 1000);
        assert_eq!(sentences.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), vec!["Hi.", "Ok."]);
        let quoted = split_text_pieces("你好。”我们走。", 1000);
        assert_eq!(quoted.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), vec!["你好。”", "我们走。"]);
    }
}
