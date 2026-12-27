//! 语言表与各服务商语言代码映射。
const LANGUAGES: &[(&str, Option<&str>, &str)] = &[
    ("zh-CN", Some("ZH-HANS"), "Simplified Chinese"), ("zh-TW", Some("ZH-HANT"), "Traditional Chinese"), ("en", Some("EN"), "English"), ("ja", Some("JA"), "Japanese"),
    ("ko", Some("KO"), "Korean"), ("fr", Some("FR"), "French"), ("de", Some("DE"), "German"), ("es", Some("ES"), "Spanish"), ("ru", Some("RU"), "Russian"),
    ("pt", Some("PT-BR"), "Portuguese"), ("it", Some("IT"), "Italian"), ("ar", Some("AR"), "Arabic"), ("th", None, "Thai"), ("vi", None, "Vietnamese"),
    ("id", None, "Indonesian"), ("hi", None, "Hindi"), ("tr", Some("TR"), "Turkish"), ("nl", Some("NL"), "Dutch"), ("pl", Some("PL"), "Polish"), ("uk", Some("UK"), "Ukrainian"),
];
fn lookup(code: &str) -> Option<&'static (&'static str, Option<&'static str>, &'static str)> { LANGUAGES.iter().find(|(c, _, _)| *c == code) }
pub fn is_valid_target_language(code: &str) -> bool { lookup(code).is_some() }
pub fn is_valid_source_language(code: &str) -> bool { code == "auto" || is_valid_target_language(code) }
pub fn iso639_1(code: &str) -> Option<&'static str> { let (canonical, _, _) = lookup(code)?; canonical.split('-').next() }
/// 把 Whisper 等引擎返回的 ISO 639-1 代码映射回应用的规范语言代码（默认中文为简体）。
pub fn from_iso639_1(code: &str) -> Option<&'static str> {
    match code {
        "zh" => Some("zh-CN"),
        "pt" => Some("pt-BR"),
        other => LANGUAGES.iter().find_map(|(canonical, _, _)| (canonical.split('-').next() == Some(other)).then_some(*canonical)),
    }
}
pub fn google_code(code: &str) -> &str { code }
pub fn deepl_code(code: &str) -> Option<&'static str> { lookup(code).and_then(|(_, deepl, _)| *deepl) }
pub fn microsoft_code(code: &str) -> &str { match code { "zh-CN" => "zh-Hans", "zh-TW" => "zh-Hant", other => other } }
pub fn libretranslate_code(code: &str) -> &str { match code { "zh-CN" | "zh-TW" => "zh", other => iso639_1(other).unwrap_or(other) } }
pub fn llm_language_name(code: &str) -> &str { lookup(code).map(|(_, _, name)| *name).unwrap_or(code) }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn language_code_maps_and_validity() { assert_eq!((deepl_code("zh-CN"), deepl_code("zh-TW"), deepl_code("en"), deepl_code("th"), deepl_code("auto"), microsoft_code("zh-CN"), microsoft_code("zh-TW"), microsoft_code("en"), google_code("zh-CN")), (Some("ZH-HANS"), Some("ZH-HANT"), Some("EN"), None, None, "zh-Hans", "zh-Hant", "en", "zh-CN"));
        assert_eq!((iso639_1("zh-CN"), iso639_1("pt"), iso639_1("en"), iso639_1("auto"), llm_language_name("zh-CN"), llm_language_name("unknown"), libretranslate_code("zh-CN"), libretranslate_code("zh-TW"), libretranslate_code("pt"), libretranslate_code("ja")), (Some("zh"), Some("pt"), Some("en"), None, "Simplified Chinese", "unknown", "zh", "zh", "pt", "ja"));
        assert!(is_valid_target_language("zh-CN") && !is_valid_target_language("auto") && !is_valid_target_language("xx") && is_valid_source_language("auto") && is_valid_source_language("en") && !is_valid_source_language("nope"));
        assert_eq!((from_iso639_1("zh"), from_iso639_1("pt"), from_iso639_1("ja"), from_iso639_1("en"), from_iso639_1("xx")), (Some("zh-CN"), Some("pt-BR"), Some("ja"), Some("en"), None));
        for (canonical, _, _) in LANGUAGES { assert!(from_iso639_1(iso639_1(canonical).unwrap()).is_some()); }
    }
}
