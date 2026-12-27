//! 术语表解析与译文术语后校验。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GlossaryPair { pub source: String, pub target: String }
/// 逐行解析术语表：忽略空行与 `#` 注释，支持 `src => dst`、`src=dst`、`src,dst`、`src\tdst`。
pub fn parse_pairs(text: &str) -> Vec<GlossaryPair> {
    text.lines().filter_map(|raw| {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') { return None; }
        let (source, target) = line.split_once("=>").or_else(|| line.split_once('=')).or_else(|| line.split_once(',')).or_else(|| line.split_once('\t'))?;
        let (source, target) = (source.trim(), target.trim());
        (!source.is_empty() && !target.is_empty()).then(|| GlossaryPair { source: source.into(), target: target.into() })
    }).collect()
}
/// 原文与译文中都残留术语原文（大小写不敏感）时，把译文中的残留替换为术语目标写法。
pub fn apply_post_check(original: &str, translated: &str, pairs: &[GlossaryPair]) -> String {
    let mut out = translated.to_string();
    for pair in pairs {
        if pair.source.is_empty() || pair.target.is_empty() { continue; }
        if contains_ci(original, &pair.source) && contains_ci(&out, &pair.source) { out = replace_ci(&out, &pair.source, &pair.target); }
    }
    out
}
fn contains_ci(haystack: &str, needle: &str) -> bool {
    let needle_lower = needle.to_lowercase();
    !needle_lower.is_empty() && haystack.to_lowercase().contains(&needle_lower)
}
fn replace_ci(haystack: &str, needle: &str, replacement: &str) -> String {
    let needle_lower = needle.to_lowercase();
    if needle_lower.is_empty() { return haystack.to_string(); }
    let (mut out, mut rest) = (String::with_capacity(haystack.len()), haystack);
    while let Some(pos) = rest.to_lowercase().find(&needle_lower) {
        let (mut lower_bytes, mut orig_start) = (0usize, 0usize);
        for ch in rest.chars() {
            if lower_bytes >= pos { break; }
            lower_bytes += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
            orig_start += ch.len_utf8();
        }
        let (mut lower_needle_bytes, mut orig_len) = (0usize, 0usize);
        for ch in rest[orig_start..].chars() {
            if lower_needle_bytes >= needle_lower.len() { break; }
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
#[cfg(test)] mod tests {
    use super::*;
    fn pair(source: &str, target: &str) -> GlossaryPair { GlossaryPair { source: source.into(), target: target.into() } }
    #[test] fn parse_and_post_check() {
        let text = "# 注释\n\nOpenAI => OpenAI\nShio = 汐\ngpu, 显卡\ntoken\t词元\n  两端空格  =>  译文  \n没有分隔符\n=> 缺原文\n缺译文 =>\nA=>B=>C\n";
        assert_eq!(parse_pairs(text), vec![pair("OpenAI", "OpenAI"), pair("Shio", "汐"), pair("gpu", "显卡"), pair("token", "词元"), pair("两端空格", "译文"), pair("A", "B=>C")]); assert!(parse_pairs("").is_empty() && parse_pairs("   \n# only comment\n").is_empty());
        let pairs = parse_pairs("openai => OpenAI\nshio = 汐");
        assert_eq!(apply_post_check("I use openai daily", "我用 OPENAI 日常", &pairs), "我用 OpenAI 日常"); assert_eq!(apply_post_check("OpenAI and openai", "OpenAI 和 openai", &pairs), "OpenAI 和 OpenAI"); assert_eq!(apply_post_check("hello", "openai 你好", &pairs), "openai 你好"); assert_eq!(apply_post_check("shio", "shio 启动", &pairs), "汐 启动");
        let pairs = parse_pairs("潮汐 => Tide\nüber => UEBER\n模型 => 模型");
        assert_eq!(apply_post_check("潮汐 模型", "潮汐 模型", &pairs), "Tide 模型"); assert_eq!(apply_post_check("über alles", "ÜBER ALLES", &pairs), "UEBER ALLES");
        assert_eq!(apply_post_check("a", "a", &[pair("a", "b"), pair("b", "c")]), "b"); assert_eq!(apply_post_check("a", "a", &[pair("", "x"), pair("a", "")]), "a"); assert_eq!(apply_post_check("a", "", &parse_pairs("a => b")), "");
    }
}
