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
        if translation.glossary.chars().count() > MAX_GLOSSARY_CHARS {
            return Err(AppError::Validation(format!(
                "术语表不能超过 {MAX_GLOSSARY_CHARS} 个字符"
            )));
        }
        let general = &self.general;
        if !(720..=2400).contains(&general.main_window_width) {
            return Err(AppError::Validation(format!(
                "主窗口宽度必须在 720 到 2400 之间，当前为 {}",
                general.main_window_width
            )));
        }
        if !(480..=1600).contains(&general.main_window_height) {
            return Err(AppError::Validation(format!(
                "主窗口高度必须在 480 到 1600 之间，当前为 {}",
                general.main_window_height
            )));
        }
        self.general.shortcuts.validate()?;

        Ok(())
    }
}

/// 术语表最大字符数。
pub const MAX_GLOSSARY_CHARS: usize = 4000;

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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ModelDownloadSource {
    #[default]
    Official,
    Mirror,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalWhisperConfig {
    pub model_path: String,
    pub download_source: ModelDownloadSource,
}

impl Default for LocalWhisperConfig {
    fn default() -> Self {
        Self {
            model_path: "~/.shio/models/ggml-base.bin".into(),
            download_source: ModelDownloadSource::Official,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TranslationSettings {
    pub provider: TranslationProviderKind,
    pub source_language: String,
    pub target_language: String,
    pub glossary: String,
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
            glossary: String::new(),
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
    pub contrast: OverlayContrast,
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
            contrast: OverlayContrast::Normal,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum OverlayContrast {
    #[default]
    Normal,
    High,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GeneralSettings {
    pub theme: ThemeMode,
    pub shortcuts: ShortcutSettings,
    pub close_behavior: CloseBehavior,
    pub launch_at_login: bool,
    pub onboarded: bool,
    pub tray_hint_shown: bool,
    pub main_window_width: u32,
    pub main_window_height: u32,
}

impl Default for GeneralSettings {
    fn default() -> Self {
        Self {
            theme: ThemeMode::System,
            shortcuts: ShortcutSettings::default(),
            close_behavior: CloseBehavior::Tray,
            launch_at_login: false,
            onboarded: false,
            tray_hint_shown: false,
            main_window_width: 980,
            main_window_height: 680,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CloseBehavior {
    #[default]
    Tray,
    Quit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

/// 全局快捷键绑定；空字符串表示未绑定。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ShortcutSettings {
    pub toggle_session: String,
    pub toggle_overlay: String,
    pub toggle_click_through: String,
    pub toggle_original: String,
    pub toggle_pause: String,
}

impl Default for ShortcutSettings {
    fn default() -> Self {
        Self {
            toggle_session: "Ctrl+Shift+Space".into(),
            toggle_overlay: "Ctrl+Shift+H".into(),
            toggle_click_through: "Ctrl+Shift+L".into(),
            toggle_original: "Ctrl+Shift+O".into(),
            toggle_pause: "Ctrl+Shift+P".into(),
        }
    }
}

impl ShortcutSettings {
    /// 五个动作的 `(action, 中文名称, accelerator)` 列表，顺序与前端动作清单一致。
    pub fn bindings(&self) -> [(&'static str, &'static str, &str); 5] {
        [
            ("toggleSession", "开始/停止翻译", &self.toggle_session),
            ("togglePause", "暂停/继续翻译", &self.toggle_pause),
            ("toggleOverlay", "显示/隐藏悬浮字幕窗", &self.toggle_overlay),
            ("toggleOriginal", "显示/隐藏原文", &self.toggle_original),
            (
                "toggleClickThrough",
                "切换点击穿透",
                &self.toggle_click_through,
            ),
        ]
    }

    /// 校验所有非空快捷键：需含至少一个受支持的修饰键与非修饰键，且不能重复（不区分大小写/别名）。
    pub fn validate(&self) -> AppResult<()> {
        let mut seen: Vec<(String, &'static str)> = Vec::new();
        for (_, label, accelerator) in self.bindings() {
            let raw = accelerator.trim();
            if raw.is_empty() {
                continue;
            }
            let canonical = canonical_accelerator(raw)
                .map_err(|reason| AppError::Validation(format!("「{label}」{reason}")))?;
            if let Some((_, existing)) = seen.iter().find(|(value, _)| *value == canonical) {
                return Err(AppError::Validation(format!(
                    "「{label}」与「{existing}」的快捷键冲突"
                )));
            }
            seen.push((canonical, label));
        }
        Ok(())
    }
}

fn is_modifier(token: &str) -> bool {
    matches!(
        token.to_ascii_lowercase().as_str(),
        "ctrl"
            | "control"
            | "alt"
            | "shift"
            | "super"
            | "cmd"
            | "command"
            | "cmdorctrl"
            | "commandorcontrol"
    )
}

fn normalize_modifier(token: &str) -> &'static str {
    match token.to_ascii_lowercase().as_str() {
        "ctrl" | "control" => "ctrl",
        "alt" => "alt",
        "shift" => "shift",
        "super" => "super",
        "cmd" | "command" => "cmd",
        _ => "cmdorctrl",
    }
}

/// 校验并规范化 accelerator，供重复检测使用（修饰键别名归一、顺序无关、键名小写）。
pub fn canonical_accelerator(raw: &str) -> Result<String, &'static str> {
    let tokens: Vec<&str> = raw.split('+').map(str::trim).collect();
    if tokens.iter().any(|token| token.is_empty()) {
        return Err("格式无效，需要包含修饰键（如 Ctrl+Shift+Space）");
    }
    if tokens.len() < 2 {
        return Err("需要包含修饰键（如 Ctrl+Shift+Space）");
    }
    let key = tokens[tokens.len() - 1];
    if is_modifier(key) {
        return Err("需要指定非修饰键");
    }
    let mut modifiers: Vec<&'static str> = Vec::with_capacity(tokens.len() - 1);
    for token in &tokens[..tokens.len() - 1] {
        if !is_modifier(token) {
            return Err("包含不支持的修饰键");
        }
        modifiers.push(normalize_modifier(token));
    }
    modifiers.sort_unstable();
    modifiers.dedup();
    Ok(format!(
        "{}+{}",
        modifiers.join("+"),
        key.to_ascii_lowercase()
    ))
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
        assert_eq!(s.general.main_window_width, 980);
        assert_eq!(s.general.main_window_height, 680);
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
        s.overlay.max_lines = 3;
        s.overlay.width = 319;
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
        s.overlay.width = 2401;
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
        s.overlay.width = 760;
        s.overlay.height = 119;
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
        s.overlay.height = 1201;
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
    }

    #[test]
    fn validate_rejects_out_of_range_main_window() {
        let mut s = Settings::default();
        for width in [719, 2401] {
            s.general.main_window_width = width;
            match s.validate() {
                Err(AppError::Validation(message)) => assert_eq!(
                    message,
                    format!("主窗口宽度必须在 720 到 2400 之间，当前为 {width}")
                ),
                other => panic!("应拒绝主窗口宽度 {width}：{other:?}"),
            }
        }
        s.general.main_window_width = 980;
        for height in [479, 1601] {
            s.general.main_window_height = height;
            match s.validate() {
                Err(AppError::Validation(message)) => assert_eq!(
                    message,
                    format!("主窗口高度必须在 480 到 1600 之间，当前为 {height}")
                ),
                other => panic!("应拒绝主窗口高度 {height}：{other:?}"),
            }
        }
        s.general.main_window_height = 680;
        assert!(s.validate().is_ok());
        for (width, height) in [(720, 480), (2400, 1600)] {
            s.general.main_window_width = width;
            s.general.main_window_height = height;
            assert!(s.validate().is_ok());
        }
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

    #[test]
    fn wave2_defaults_match_contract() {
        let s = Settings::default();
        assert_eq!(s.general.shortcuts.toggle_session, "Ctrl+Shift+Space");
        assert_eq!(s.general.shortcuts.toggle_overlay, "Ctrl+Shift+H");
        assert_eq!(s.general.shortcuts.toggle_click_through, "Ctrl+Shift+L");
        assert_eq!(s.general.shortcuts.toggle_original, "Ctrl+Shift+O");
        assert_eq!(s.general.shortcuts.toggle_pause, "Ctrl+Shift+P");
        assert_eq!(s.general.close_behavior, CloseBehavior::Tray);
        assert!(!s.general.launch_at_login);
        assert!(!s.general.onboarded);
        assert!(!s.general.tray_hint_shown);
        assert_eq!(s.general.main_window_width, 980);
        assert_eq!(s.general.main_window_height, 680);
        assert_eq!(s.asr.local.download_source, ModelDownloadSource::Official);
        assert_eq!(s.translation.glossary, "");
        assert_eq!(s.overlay.contrast, OverlayContrast::Normal);

        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"toggleSession\":\"Ctrl+Shift+Space\""));
        assert!(json.contains("\"closeBehavior\":\"tray\""));
        assert!(json.contains("\"downloadSource\":\"official\""));
        assert!(json.contains("\"contrast\":\"normal\""));
        assert!(json.contains("\"glossary\":\"\""));
        assert!(json.contains("\"mainWindowWidth\":980"));
        assert!(json.contains("\"mainWindowHeight\":680"));
    }

    #[test]
    fn legacy_settings_json_loads_new_fields_as_defaults() {
        let legacy = r#"{
            "audio": {"source": "microphone"},
            "asr": {"local": {"modelPath": "C:/models/base.bin"}},
            "translation": {"targetLanguage": "en"},
            "overlay": {"opacity": 0.5},
            "general": {"theme": "dark"}
        }"#;
        let parsed: Settings = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.audio.source, AudioSourceKind::Microphone);
        assert_eq!(parsed.asr.local.model_path, "C:/models/base.bin");
        assert_eq!(
            parsed.asr.local.download_source,
            ModelDownloadSource::Official
        );
        assert_eq!(parsed.translation.target_language, "en");
        assert_eq!(parsed.translation.glossary, "");
        assert_eq!(parsed.overlay.contrast, OverlayContrast::Normal);
        assert_eq!(parsed.general.theme, ThemeMode::Dark);
        assert_eq!(parsed.general.shortcuts, ShortcutSettings::default());
        assert_eq!(parsed.general.close_behavior, CloseBehavior::Tray);
        assert!(!parsed.general.onboarded);
        assert_eq!(parsed.general.main_window_width, 980);
        assert_eq!(parsed.general.main_window_height, 680);
    }

    #[test]
    fn validate_shortcuts_requires_modifier_and_key() {
        let mut s = Settings::default();
        s.general.shortcuts.toggle_session = "Space".into();
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));

        s.general.shortcuts.toggle_session = "Ctrl+Shift".into();
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));

        s.general.shortcuts.toggle_session = "Hyper+H".into();
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));

        s.general.shortcuts.toggle_session = "Ctrl+".into();
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));

        for valid in [
            "Ctrl+Shift+Space",
            "Control+Alt+X",
            "alt+F1",
            "Super+K",
            "CmdOrCtrl+Z",
            "CommandOrControl+Z",
            "Command+K",
        ] {
            s.general.shortcuts.toggle_session = valid.to_string();
            assert!(s.validate().is_ok(), "应接受合法快捷键：{valid}");
        }

        // 空字符串表示未绑定，允许。
        s.general.shortcuts.toggle_session = "   ".into();
        assert!(s.validate().is_ok());
    }

    #[test]
    fn validate_shortcuts_rejects_case_insensitive_duplicates() {
        let mut s = Settings::default();
        s.general.shortcuts.toggle_pause = "ctrl+shift+space".into();
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));

        // 修饰键别名与顺序不同也视为重复。
        s.general.shortcuts.toggle_pause = "Shift+Control+Space".into();
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));

        s.general.shortcuts.toggle_pause = "Ctrl+Shift+P".into();
        assert!(s.validate().is_ok());
    }

    #[test]
    fn validate_glossary_length_cap() {
        let mut s = Settings::default();
        s.translation.glossary = "术".repeat(MAX_GLOSSARY_CHARS);
        assert!(s.validate().is_ok());
        s.translation.glossary = "术".repeat(MAX_GLOSSARY_CHARS + 1);
        assert!(matches!(s.validate(), Err(AppError::Validation(_))));
    }
}
