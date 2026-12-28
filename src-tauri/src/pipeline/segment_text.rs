//! 非流式模型（Whisper / OpenAI / Qwen3-ASR 等）的标点自动分段：整段识别完成后按逗号、句号等标点拆成多条字幕，
//! 并按字符数比例把音频采样分配给各条字幕。流式模型在识别过程中按标点切分音频，不走这里。
/// 句末与分句标点：识别出这些标点后在标点处切分（小数点、千分位逗号等数字内标点不切分）。
fn is_split_punctuation(ch: char) -> bool { matches!(ch, '。' | '！' | '？' | '!' | '?' | '；' | ';' | '.' | '…' | '，' | ',' | '：' | ':') }
/// 数字之间的 `.` 或 `,`（如 3.14、1,000）不作为切分标点。
fn between_digits(text: &str, index: usize, ch: char) -> bool {
    if ch != '.' && ch != ',' { return false; }
    let prev = text[..index].chars().next_back();
    let next = text[index + ch.len_utf8()..].chars().next();
    prev.is_some_and(|c| c.is_ascii_digit()) && next.is_some_and(|c| c.is_ascii_digit())
}
/// 把整段识别文本按标点拆分为字幕文本：在标点（连续标点视作一个整体）后切分，去掉首尾空白与空片段；
/// 只有标点的片段并入前一条，避免产生无意义碎片。无标点或只有一个片段时返回原文（去首尾空白）。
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
        // 连续标点（如 "..."、"!?"、"……”"）作为一次切分。
        let mut end = index + ch.len_utf8();
        while let Some(&(next_index, next)) = chars.peek() {
            if is_split_punctuation(next) && !between_digits(text, next_index, next) {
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
/// 一条拆分后的字幕文本及其在原始音频中的采样区间（`start..end`）。
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TextPiece { pub text: String, pub start_sample: usize, pub end_sample: usize }
/// 按标点拆分文本，并按非空白字符数比例分配采样区间；不拆分时返回单条完整区间。
pub(crate) fn split_text_pieces(text: &str, sample_len: usize) -> Vec<TextPiece> {
    let texts = split_text_at_punctuation(text);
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
    }

    #[test]
    fn allocates_samples_proportionally_with_full_coverage() {
        let pieces = split_text_pieces("abcd, efgh. ijkl", 1000);
        assert_eq!(pieces.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), vec!["abcd,", "efgh.", "ijkl"]);
        assert_eq!((pieces[0].start_sample, pieces[0].end_sample), (0, 357));
        assert_eq!((pieces[1].start_sample, pieces[1].end_sample), (357, 714));
        assert_eq!((pieces[2].start_sample, pieces[2].end_sample), (714, 1000));
        let whole = split_text_pieces("single sentence", 1000);
        assert_eq!(whole, vec![TextPiece { text: "single sentence".into(), start_sample: 0, end_sample: 1000 }]);
        let tiny = split_text_pieces("a, b, c", 2);
        assert_eq!(tiny.len(), 3);
        assert!(tiny.iter().all(|p| p.start_sample <= p.end_sample && p.end_sample <= 2));
        assert_eq!((tiny[0].start_sample, tiny[2].end_sample), (0, 2));
    }
}
