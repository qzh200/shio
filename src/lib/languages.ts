// 与 Rust `domain/language.rs` 的 `LANGUAGES` 保持同一列表与顺序。
export interface LanguageOption {
  code: string;
  name: string;
}
export const AUTO_LANGUAGE = "auto";
export const LANGUAGES: readonly LanguageOption[] = [
  { code: "zh-CN", name: "简体中文" },
  { code: "zh-TW", name: "繁體中文" },
  { code: "en", name: "English" },
  { code: "ja", name: "日本語" },
  { code: "ko", name: "한국어" },
  { code: "fr", name: "Français" },
  { code: "de", name: "Deutsch" },
  { code: "es", name: "Español" },
  { code: "ru", name: "Русский" },
  { code: "pt", name: "Português" },
  { code: "it", name: "Italiano" },
  { code: "ar", name: "العربية" },
  { code: "th", name: "ไทย" },
  { code: "vi", name: "Tiếng Việt" },
  { code: "id", name: "Bahasa Indonesia" },
  { code: "hi", name: "हिन्दी" },
  { code: "tr", name: "Türkçe" },
  { code: "nl", name: "Nederlands" },
  { code: "pl", name: "Polski" },
  { code: "uk", name: "Українська" },
];
const LANGUAGE_NAMES = new Map(LANGUAGES.map((language) => [language.code, language.name]));
export function languageLabel(code: string): string {
  return code === AUTO_LANGUAGE ? "自动检测" : (LANGUAGE_NAMES.get(code) ?? code);
}
