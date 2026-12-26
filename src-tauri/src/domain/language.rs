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
/// 把 Whisper 等引擎返回的 ISO 639-1 代码映射回应用的规范语言代码（默认中文为简体）。
pub fn from_iso639_1(code: &str) -> Option<&'static str> {
    match code {
        "zh" => Some("zh-CN"),
        "pt" => Some("pt-BR"),
        other => LANGUAGES.iter().find_map(|(canonical, _, _)| (canonical.split('-').next() == Some(other)).then_some(*canonical)),
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_code_mappings() {
        assert_eq!(deepl_code("zh-CN"), Some("ZH-HANS"));
        assert_eq!(deepl_code("zh-TW"), Some("ZH-HANT"));
        assert_eq!(deepl_code("en"), Some("EN"));
        assert_eq!(deepl_code("th"), None);
        assert_eq!(deepl_code("auto"), None);
        assert_eq!(microsoft_code("zh-CN"), "zh-Hans");
        assert_eq!(microsoft_code("zh-TW"), "zh-Hant");
        assert_eq!(microsoft_code("en"), "en");
        assert_eq!(iso639_1("zh-CN"), Some("zh"));
        assert_eq!(iso639_1("pt"), Some("pt"));
        assert_eq!(iso639_1("en"), Some("en"));
        assert_eq!(iso639_1("auto"), None);
        assert_eq!(llm_language_name("zh-CN"), "Simplified Chinese");
        assert_eq!(llm_language_name("ja"), "Japanese");
        assert_eq!(llm_language_name("unknown"), "unknown");
        assert_eq!(google_code("zh-CN"), "zh-CN");
        assert_eq!(libretranslate_code("zh-CN"), "zh");
        assert_eq!(libretranslate_code("zh-TW"), "zh");
        assert_eq!(libretranslate_code("pt"), "pt");
        assert_eq!(libretranslate_code("ja"), "ja");
        assert!(is_valid_target_language("zh-CN"));
        assert!(!is_valid_target_language("auto"));
        assert!(!is_valid_target_language("xx"));
        assert!(is_valid_source_language("auto"));
        assert!(is_valid_source_language("en"));
        assert!(!is_valid_source_language("nope"));
    }

    #[test]
    fn iso_codes_map_back_to_canonical_languages() {
        assert_eq!(from_iso639_1("zh"), Some("zh-CN"));
        assert_eq!(from_iso639_1("pt"), Some("pt-BR"));
        assert_eq!(from_iso639_1("ja"), Some("ja"));
        assert_eq!(from_iso639_1("en"), Some("en"));
        assert_eq!(from_iso639_1("xx"), None);
        for (canonical, _, _) in LANGUAGES {
            let iso = iso639_1(canonical).unwrap();
            assert!(from_iso639_1(iso).is_some(), "ISO 代码 {iso} 应能映射回规范代码");
        }
    }
}
