//! 语言表与各服务商语言代码映射。

/// 支持的语言列表：`(内部语言码, 显示名称)`。内部语言码与 BCP 47 一致。
pub const LANGUAGES: &[(&str, &str)] = &[
    ("zh-CN", "简体中文"),
    ("zh-TW", "繁體中文"),
    ("en", "English"),
    ("ja", "日本語"),
    ("ko", "한국어"),
    ("fr", "Français"),
    ("de", "Deutsch"),
    ("es", "Español"),
    ("ru", "Русский"),
    ("pt", "Português"),
    ("it", "Italiano"),
    ("ar", "العربية"),
    ("th", "ไทย"),
    ("vi", "Tiếng Việt"),
    ("id", "Bahasa Indonesia"),
    ("hi", "हिन्दी"),
    ("tr", "Türkçe"),
    ("nl", "Nederlands"),
    ("pl", "Polski"),
    ("uk", "Українська"),
];

/// 目标语言是否在支持列表中（不接受 `auto`）。
pub fn is_valid_target_language(code: &str) -> bool {
    LANGUAGES.iter().any(|(c, _)| *c == code)
}

/// 源语言是否合法：支持列表中的语言或 `auto`（自动检测）。
pub fn is_valid_source_language(code: &str) -> bool {
    code == "auto" || is_valid_target_language(code)
}

/// 语言显示名称；`auto` 返回「自动检测」，未知代码原样返回。
pub fn language_name(code: &str) -> &str {
    if code == "auto" {
        return "自动检测";
    }
    LANGUAGES
        .iter()
        .find(|(c, _)| *c == code)
        .map(|(_, name)| *name)
        .unwrap_or(code)
}

/// 主语言码（ISO 639-1），如 `zh-CN` → `zh`、`en` → `en`；未知或 `auto` 返回 `None`。
pub fn iso639_1(code: &str) -> Option<&'static str> {
    let (canonical, _) = LANGUAGES.iter().find(|(c, _)| *c == code)?;
    Some(canonical.split('-').next().unwrap_or(canonical))
}

/// Google 翻译语言码：直接使用内部语言码（`auto` 亦原样传递）。
pub fn google_code(code: &str) -> &str {
    code
}

/// DeepL 语言码；DeepL 不支持的语言或 `auto` 返回 `None`。
pub fn deepl_code(code: &str) -> Option<&'static str> {
    let mapped = match code {
        "zh-CN" => "ZH-HANS",
        "zh-TW" => "ZH-HANT",
        "en" => "EN",
        "ja" => "JA",
        "ko" => "KO",
        "fr" => "FR",
        "de" => "DE",
        "es" => "ES",
        "ru" => "RU",
        "pt" => "PT-BR",
        "it" => "IT",
        "ar" => "AR",
        "tr" => "TR",
        "nl" => "NL",
        "pl" => "PL",
        "uk" => "UK",
        _ => return None,
    };
    Some(mapped)
}

/// Microsoft Translator 语言码：简体/繁体中文用 `zh-Hans` / `zh-Hant`，其余原码。
pub fn microsoft_code(code: &str) -> &str {
    match code {
        "zh-CN" => "zh-Hans",
        "zh-TW" => "zh-Hant",
        other => other,
    }
}

/// LibreTranslate 语言码：中文统一为 `zh`，其余取主语言码（`auto` 原样传递）。
pub fn libretranslate_code(code: &str) -> &str {
    match code {
        "zh-CN" | "zh-TW" => "zh",
        other => iso639_1(other).unwrap_or(other),
    }
}

/// LLM 提示词使用的英文语言名；`auto` 与未知代码原样返回。
pub fn llm_language_name(code: &str) -> &str {
    let mapped = match code {
        "zh-CN" => "Simplified Chinese",
        "zh-TW" => "Traditional Chinese",
        "en" => "English",
        "ja" => "Japanese",
        "ko" => "Korean",
        "fr" => "French",
        "de" => "German",
        "es" => "Spanish",
        "ru" => "Russian",
        "pt" => "Portuguese",
        "it" => "Italian",
        "ar" => "Arabic",
        "th" => "Thai",
        "vi" => "Vietnamese",
        "id" => "Indonesian",
        "hi" => "Hindi",
        "tr" => "Turkish",
        "nl" => "Dutch",
        "pl" => "Polish",
        "uk" => "Ukrainian",
        other => other,
    };
    mapped
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_code_mappings() {
        assert_eq!(deepl_code("zh-CN"), Some("ZH-HANS"));
        assert_eq!(deepl_code("zh-TW"), Some("ZH-HANT"));
        assert_eq!(deepl_code("en"), Some("EN"));
        assert_eq!(deepl_code("auto"), None);
        assert_eq!(microsoft_code("zh-CN"), "zh-Hans");
        assert_eq!(microsoft_code("zh-TW"), "zh-Hant");
        assert_eq!(microsoft_code("en"), "en");
        assert_eq!(iso639_1("zh-CN"), Some("zh"));
        assert_eq!(iso639_1("en"), Some("en"));
        assert_eq!(iso639_1("auto"), None);
        assert_eq!(llm_language_name("zh-CN"), "Simplified Chinese");
        assert_eq!(llm_language_name("ja"), "Japanese");
        assert_eq!(google_code("zh-CN"), "zh-CN");
        assert_eq!(libretranslate_code("zh-CN"), "zh");
        assert!(is_valid_target_language("zh-CN"));
        assert!(!is_valid_target_language("auto"));
        assert!(is_valid_source_language("auto"));
    }
}
