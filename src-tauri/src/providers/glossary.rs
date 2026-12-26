//! 术语表解析与译文术语后校验。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GlossaryPair {
    pub source: String,
    pub target: String,
}

/// 逐行解析术语表：忽略空行与 `#` 注释，支持 `src => dst`、`src=dst`、`src,dst`、`src\tdst`。
pub fn parse_pairs(text: &str) -> Vec<GlossaryPair> {
    let mut pairs = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let split = line.split_once("=>").or_else(|| line.split_once('=')).or_else(|| line.split_once(',')).or_else(|| line.split_once('\t'));
        let Some((source, target)) = split else { continue };
        let (source, target) = (source.trim(), target.trim());
        if source.is_empty() || target.is_empty() {
            continue;
        }
        pairs.push(GlossaryPair { source: source.to_string(), target: target.to_string() });
    }
    pairs
}

/// 原文与译文中都残留术语原文（大小写不敏感）时，把译文中的残留替换为术语目标写法。
pub fn apply_post_check(original: &str, translated: &str, pairs: &[GlossaryPair]) -> String {
    let mut out = translated.to_string();
    for pair in pairs {
        if pair.source.is_empty() || pair.target.is_empty() {
            continue;
        }
        if contains_ci(original, &pair.source) && contains_ci(&out, &pair.source) {
            out = replace_ci(&out, &pair.source, &pair.target);
        }
    }
    out
}

fn contains_ci(haystack: &str, needle: &str) -> bool {
    let needle_lower = needle.to_lowercase();
    !needle_lower.is_empty() && haystack.to_lowercase().contains(&needle_lower)
}

fn replace_ci(haystack: &str, needle: &str, replacement: &str) -> String {
    let needle_lower = needle.to_lowercase();
    if needle_lower.is_empty() {
        return haystack.to_string();
    }
    let mut out = String::with_capacity(haystack.len());
    let mut rest = haystack;
    while let Some(pos) = rest.to_lowercase().find(&needle_lower) {
        let mut lower_bytes = 0usize;
        let mut orig_start = 0usize;
        for ch in rest.chars() {
            if lower_bytes >= pos {
                break;
            }
            lower_bytes += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
            orig_start += ch.len_utf8();
        }
        let mut lower_needle_bytes = 0usize;
        let mut orig_len = 0usize;
        for ch in rest[orig_start..].chars() {
            if lower_needle_bytes >= needle_lower.len() {
                break;
            }
            lower_needle_bytes += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
            orig_len += ch.len_utf8();
        }
        out.push_str(&rest[..orig_start]);
        out.push_str(replacement);
        rest = &rest[orig_start + orig_len..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_pairs_supports_all_separators_and_skips_comments_and_blanks() {
        let text = "# 注释\n\nOpenAI => OpenAI\nShio = 汐\ngpu, 显卡\ntoken\t词元\n  两端空格  =>  译文  \n没有分隔符\n=> 缺原文\n缺译文 =>\nA=>B=>C\n";
        assert_eq!(
            parse_pairs(text),
            vec![
                GlossaryPair { source: "OpenAI".into(), target: "OpenAI".into() },
                GlossaryPair { source: "Shio".into(), target: "汐".into() },
                GlossaryPair { source: "gpu".into(), target: "显卡".into() },
                GlossaryPair { source: "token".into(), target: "词元".into() },
                GlossaryPair { source: "两端空格".into(), target: "译文".into() },
                GlossaryPair { source: "A".into(), target: "B=>C".into() },
            ]
        );
        assert!(parse_pairs("").is_empty());
        assert!(parse_pairs("   \n# only comment\n").is_empty());
    }

    #[test]
    fn post_check_replaces_case_insensitively_only_when_original_has_term() {
        let pairs = parse_pairs("openai => OpenAI\nshio = 汐");
        assert_eq!(apply_post_check("I use openai daily", "我用 OPENAI 日常", &pairs), "我用 OpenAI 日常");
        assert_eq!(apply_post_check("OpenAI and openai", "OpenAI 和 openai", &pairs), "OpenAI 和 OpenAI");
        // 原文没有术语时，即使译文里出现同形词也不改。
        assert_eq!(apply_post_check("hello", "openai 你好", &pairs), "openai 你好");
        assert_eq!(apply_post_check("shio", "shio 启动", &pairs), "汐 启动");
    }

    #[test]
    fn post_check_handles_unicode_and_multiple_terms() {
        let pairs = parse_pairs("潮汐 => Tide\nüber => UEBER\n模型 => 模型");
        assert_eq!(apply_post_check("潮汐 模型", "潮汐 模型", &pairs), "Tide 模型");
        assert_eq!(apply_post_check("über alles", "ÜBER ALLES", &pairs), "UEBER ALLES");
        // 原文不含后续术语时不再继续替换。
        let ordered = vec![
            GlossaryPair { source: "a".into(), target: "b".into() },
            GlossaryPair { source: "b".into(), target: "c".into() },
        ];
        assert_eq!(apply_post_check("a", "a", &ordered), "b");
    }

    #[test]
    fn post_check_ignores_empty_pairs_and_empty_translation() {
        let pairs = vec![GlossaryPair { source: String::new(), target: "x".into() }, GlossaryPair { source: "a".into(), target: String::new() }];
        assert_eq!(apply_post_check("a", "a", &pairs), "a");
        assert_eq!(apply_post_check("a", "", &parse_pairs("a => b")), "");
    }
}
