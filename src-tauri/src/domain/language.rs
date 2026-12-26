//! 语言表与各服务商语言代码映射。
const LANGUAGES: &[(&str, Option<&str>, &str)] = &[
    ("zh-CN", Some("ZH-HANS"), "Simplified Chinese"),
    ("zh-TW", Some("ZH-HANT"), "Traditional Chinese"),
    ("en", Some("EN"), "English"),
    ("ja", Some("JA"), "Japanese"),
    ("ko", Some("KO"), "Korean"),
    ("fr", Some("FR"), "French"),
    ("de", Some("DE"), "German"),
    ("es", Some("ES"), "Spanish"),
    ("ru", Some("RU"), "Russian"),
    ("pt", Some("PT-BR"), "Portuguese"),
    ("it", Some("IT"), "Italian"),
    ("ar", Some("AR"), "Arabic"),
    ("th", None, "Thai"),
    ("vi", None, "Vietnamese"),
    ("id", None, "Indonesian"),
    ("hi", None, "Hindi"),
    ("tr", Some("TR"), "Turkish"),
    ("nl", Some("NL"), "Dutch"),
    ("pl", Some("PL"), "Polish"),
    ("uk", Some("UK"), "Ukrainian"),
];
fn lookup(code: &str) -> Option<&'static (&'static str, Option<&'static str>, &'static str)> {
    LANGUAGES.iter().find(|(c, _, _)| *c == code)
}
pub fn is_valid_target_language(code: &str) -> bool {
    lookup(code).is_some()
}
pub fn is_valid_source_language(code: &str) -> bool {
    code == "auto" || is_valid_target_language(code)
}
pub fn iso639_1(code: &str) -> Option<&'static str> {
    let (canonical, _, _) = lookup(code)?;
    canonical.split('-').next()
}
pub fn google_code(code: &str) -> &str {
    code
}
pub fn deepl_code(code: &str) -> Option<&'static str> {
    lookup(code).and_then(|(_, deepl, _)| *deepl)
}
pub fn microsoft_code(code: &str) -> &str {
    match code {
        "zh-CN" => "zh-Hans",
        "zh-TW" => "zh-Hant",
        other => other,
    }
}
pub fn libretranslate_code(code: &str) -> &str {
    match code {
        "zh-CN" | "zh-TW" => "zh",
        other => iso639_1(other).unwrap_or(other),
    }
}
pub fn llm_language_name(code: &str) -> &str {
    lookup(code).map(|(_, _, name)| *name).unwrap_or(code)
}
