//! 应用设置模型：默认值、校验与 camelCase JSON 序列化。

use serde::{Deserialize, Serialize};

use crate::domain::error::{AppError, AppResult};
use crate::domain::language::{is_valid_source_language, is_valid_target_language};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub audio: AudioSettings,
    pub asr: AsrSettings,
    pub translation: TranslationSettings,
    pub overlay: OverlaySettings,
    pub general: GeneralSettings,
}

impl Settings {
    /// 校验设置范围与语言码；非法时返回 `AppError::Validation`。
    pub fn validate(&self) -> AppResult<()> {
        let overlay = &self.overlay;
        if !(0.2..=1.0).contains(&overlay.opacity) {
            return Err(AppError::Validation(format!(
                "悬浮窗透明度必须在 0.2 到 1.0 之间，当前为 {}",
                overlay.opacity
            )));
        }
        if !(14..=48).contains(&overlay.font_size) {
            return Err(AppError::Validation(format!(
                "悬浮窗字号必须在 14 到 48 之间，当前为 {}",
                overlay.font_size
            )));
        }
        if !(1..=8).contains(&overlay.max_lines) {
            return Err(AppError::Validation(format!(
                "悬浮窗最大行数必须在 1 到 8 之间，当前为 {}",
                overlay.max_lines
            )));
        }
        if !(320..=2400).contains(&overlay.width) {
            return Err(AppError::Validation(format!(
                "悬浮窗宽度必须在 320 到 2400 之间，当前为 {}",
                overlay.width
            )));
        }
        if !(120..=1200).contains(&overlay.height) {
            return Err(AppError::Validation(format!(
                "悬浮窗高度必须在 120 到 1200 之间，当前为 {}",
                overlay.height
            )));
        }

        let audio = &self.audio;
        if !(150..=3000).contains(&audio.silence_ms) {
            return Err(AppError::Validation(format!(
                "静音结束时长必须在 150 到 3000 毫秒之间，当前为 {}",
                audio.silence_ms
            )));
        }
        if !(100..=3000).contains(&audio.min_speech_ms) {
            return Err(AppError::Validation(format!(
                "最短语音时长必须在 100 到 3000 毫秒之间，当前为 {}",
                audio.min_speech_ms
            )));
        }
        if !(1000..=15000).contains(&audio.max_segment_ms) {
            return Err(AppError::Validation(format!(
                "最长分段时长必须在 1000 到 15000 毫秒之间，当前为 {}",
                audio.max_segment_ms
            )));
        }
        if audio.max_segment_ms < audio.min_speech_ms {
            return Err(AppError::Validation(format!(
                "最长分段时长（{} 毫秒）不能小于最短语音时长（{} 毫秒）",
                audio.max_segment_ms, audio.min_speech_ms
            )));
        }
        if !(0.001..=0.2).contains(&audio.threshold) {
            return Err(AppError::Validation(format!(
                "语音检测阈值必须在 0.001 到 0.2 之间，当前为 {}",
                audio.threshold
            )));
        }

        let translation = &self.translation;
        if !is_valid_source_language(&translation.source_language) {
            return Err(AppError::Validation(format!(
                "不支持的源语言：{}",
                translation.source_language
            )));
        }
        if !is_valid_target_language(&translation.target_language) {
            return Err(AppError::Validation(format!(
                "不支持的目标语言：{}",
                translation.target_language
            )));
        }

        if self.asr.openai.base_url.trim().is_empty() {
            return Err(AppError::Validation(
                "OpenAI 兼容识别服务的 base_url 不能为空".into(),
            ));
        }
        if translation.llm.base_url.trim().is_empty() {
            return Err(AppError::Validation(
                "LLM 翻译服务的 base_url 不能为空".into(),
            ));
        }
        if translation.libretranslate.base_url.trim().is_empty() {
            return Err(AppError::Validation(
                "LibreTranslate 服务的 base_url 不能为空".into(),
            ));
        }

        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioSettings {
    pub source: AudioSourceKind,
    pub device_id: Option<String>,
    pub silence_ms: u32,
    pub min_speech_ms: u32,
    pub max_segment_ms: u32,
    pub threshold: f32,
}

impl Default for AudioSettings {
    fn default() -> Self {
        Self {
            source: AudioSourceKind::Loopback,
            device_id: None,
            silence_ms: 450,
            min_speech_ms: 600,
            max_segment_ms: 6000,
            threshold: 0.012,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AudioSourceKind {
    #[default]
    Loopback,
    Microphone,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AsrSettings {
    pub provider: AsrProviderKind,
    pub openai: OpenAiAsrConfig,
    pub local: LocalWhisperConfig,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AsrProviderKind {
    #[default]
    WhisperLocal,
    #[serde(rename = "openai")]
    OpenAi,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OpenAiAsrConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

impl Default for OpenAiAsrConfig {
    fn default() -> Self {
        Self {
            base_url: "https://api.openai.com/v1".into(),
            api_key: String::new(),
            model: "whisper-1".into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalWhisperConfig {
    pub model_path: String,
}

impl Default for LocalWhisperConfig {
    fn default() -> Self {
        Self {
            model_path: "~/.shio/models/ggml-base.bin".into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TranslationSettings {
    pub provider: TranslationProviderKind,
    pub source_language: String,
    pub target_language: String,
    pub deepl: DeepLConfig,
    pub microsoft: MicrosoftConfig,
    pub llm: LlmConfig,
    pub libretranslate: LibreTranslateConfig,
}

impl Default for TranslationSettings {
    fn default() -> Self {
        Self {
            provider: TranslationProviderKind::Google,
            source_language: "auto".into(),
            target_language: "zh-CN".into(),
            deepl: DeepLConfig::default(),
            microsoft: MicrosoftConfig::default(),
            llm: LlmConfig::default(),
            libretranslate: LibreTranslateConfig::default(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum TranslationProviderKind {
    #[default]
    Google,
    DeepL,
    Microsoft,
    Llm,
    LibreTranslate,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DeepLConfig {
    pub api_key: String,
    pub pro: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MicrosoftConfig {
    pub api_key: String,
    pub region: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            base_url: "http://localhost:11434/v1".into(),
            api_key: String::new(),
            model: "qwen3:4b-instruct-2507-q4_K_M".into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LibreTranslateConfig {
    pub base_url: String,
    pub api_key: String,
}

impl Default for LibreTranslateConfig {
    fn default() -> Self {
        Self {
            base_url: "https://libretranslate.com".into(),
            api_key: String::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OverlaySettings {
    pub opacity: f32,
    pub font_size: u32,
    pub show_original: bool,
    pub max_lines: u32,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub click_through: bool,
    pub locked: bool,
}

impl Default for OverlaySettings {
    fn default() -> Self {
        Self {
            opacity: 0.86,
            font_size: 22,
            show_original: true,
            max_lines: 3,
            width: 760,
            height: 260,
            x: 100,
            y: 100,
            click_through: false,
            locked: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct GeneralSettings {
    pub theme: ThemeMode,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::AppError;

    #[test]
    fn default_settings_match_spec() {
        let s = Settings::default();
        assert_eq!(s.audio.source, AudioSourceKind::Loopback);
        assert_eq!(s.audio.silence_ms, 450);
        assert_eq!(s.audio.min_speech_ms, 600);
        assert_eq!(s.audio.max_segment_ms, 6000);
        assert!((s.audio.threshold - 0.012).abs() < 1e-6);
        assert_eq!(s.asr.provider, AsrProviderKind::WhisperLocal);
        assert_eq!(s.translation.provider, TranslationProviderKind::Google);
        assert_eq!(s.translation.source_language, "auto");
        assert_eq!(s.translation.target_language, "zh-CN");
        assert_eq!(s.general.theme, ThemeMode::System);
        assert_eq!(s.overlay.max_lines, 3);
        assert!((s.overlay.opacity - 0.86).abs() < 1e-6);
        assert!(s.overlay.show_original);
    }

    #[test]
    fn settings_roundtrip_uses_camel_case() {
        let s = Settings::default();
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"maxSegmentMs\":6000"));
        assert!(json.contains("\"sourceLanguage\":\"auto\""));
        assert!(json.contains("\"provider\":\"whisper_local\""));
        assert!(json.contains("\"provider\":\"google\""));
        assert_eq!(serde_json::from_str::<Settings>(&json).unwrap(), s);
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        assert_eq!(
            serde_json::from_str::<Settings>("{}").unwrap(),
            Settings::default()
        );
        let partial: Settings =
            serde_json::from_str(r#"{"audio":{"source":"microphone"},"overlay":{"maxLines":5}}"#)
                .unwrap();
        let expected = Settings {
            audio: AudioSettings {
                source: AudioSourceKind::Microphone,
                ..AudioSettings::default()
            },
            overlay: OverlaySettings {
                max_lines: 5,
                ..OverlaySettings::default()
            },
            ..Settings::default()
        };
        assert_eq!(partial, expected);
    }

    #[test]
    fn validate_rejects_out_of_range_overlay() {
        let mut s = Settings::default();
        s.overlay.opacity = 0.1;
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
        s.overlay.opacity = 0.86;
        s.overlay.font_size = 8;
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
        s.overlay.font_size = 22;
        s.overlay.max_lines = 0;
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
    }

    #[test]
    fn validate_rejects_unknown_language() {
        let mut s = Settings::default();
        s.translation.target_language = "xx-YY".into();
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
        s.translation.target_language = "auto".into();
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
        s.translation.target_language = "zh-CN".into();
        s.translation.source_language = "nope".into();
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
    }

    #[test]
    fn validate_rejects_inverted_segment_bounds() {
        let mut s = Settings::default();
        s.audio.max_segment_ms = 500;
        s.audio.min_speech_ms = 600;
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
    }
}
