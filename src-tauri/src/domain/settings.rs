//! 应用设置模型：默认值、校验与 camelCase JSON 序列化。
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::{is_valid_source_language, is_valid_target_language};
use serde::{Deserialize, Serialize};
macro_rules! ensure_range {
    ($value:expr, $min:literal..=$max:literal, $label:expr, $unit:expr) => {
        if !($min..=$max).contains(&$value) {
            return Err(AppError::Validation(format!(
                "{}必须在 {} 到 {} {}之间，当前为 {}",
                $label, stringify!($min), stringify!($max), $unit, $value
            )));
        }
    };
}
pub const MAX_GLOSSARY_CHARS: usize = 4000;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub audio: AudioSettings,
    pub asr: AsrSettings,
    pub translation: TranslationSettings,
    pub proxy: ProxySettings,
    pub overlay: OverlaySettings,
    pub general: GeneralSettings,
}
impl Settings {
    pub fn validate(&self) -> AppResult<()> {
        let (o, a) = (&self.overlay, &self.audio);
        ensure_range!(o.opacity, 0.2..=1.0, "悬浮窗透明度", "");
        ensure_range!(o.font_size, 14..=48, "悬浮窗字号", "");
        ensure_range!(o.max_lines, 1..=8, "悬浮窗最大行数", "");
        ensure_range!(o.width, 320..=2400, "悬浮窗宽度", "");
        ensure_range!(o.height, 120..=1200, "悬浮窗高度", "");
        ensure_hex_color(&o.background_color, "悬浮窗背景颜色")?;
        ensure_hex_color(&o.text_color, "悬浮窗文字颜色")?;
        ensure_range!(a.silence_ms, 150..=3000, "静音结束时长", "毫秒");
        ensure_range!(a.min_speech_ms, 100..=3000, "最短语音时长", "毫秒");
        ensure_range!(a.max_segment_ms, 1000..=15000, "最长分段时长", "毫秒");
        if a.max_segment_ms < a.min_speech_ms {
            return Err(AppError::Validation(format!(
                "最长分段时长（{} 毫秒）不能小于最短语音时长（{} 毫秒）",
                a.max_segment_ms, a.min_speech_ms
            )));
        }
        ensure_range!(a.threshold, 0.001..=0.2, "语音检测阈值", "");
        let t = &self.translation;
        if !is_valid_source_language(&t.source_language) {
            return Err(AppError::Validation(format!("不支持的源语言：{}", t.source_language)));
        }
        if !is_valid_target_language(&t.target_language) {
            return Err(AppError::Validation(format!("不支持的目标语言：{}", t.target_language)));
        }
        ensure_base_url(&self.asr.openai.base_url, "OpenAI 兼容识别")?;
        ensure_base_url(&t.llm.base_url, "LLM 翻译")?;
        ensure_base_url(&t.libretranslate.base_url, "LibreTranslate")?;
        if t.glossary.chars().count() > MAX_GLOSSARY_CHARS {
            return Err(AppError::Validation(format!("术语表不能超过 {MAX_GLOSSARY_CHARS} 个字符")));
        }
        self.proxy.validate()?;
        ensure_range!(self.general.main_window_width, 720..=2400, "主窗口宽度", "");
        ensure_range!(self.general.main_window_height, 480..=1600, "主窗口高度", "");
        self.general.shortcuts.validate()
    }
}
fn ensure_base_url(value: &str, label: &str) -> AppResult<()> {
    if value.trim().is_empty() {
        return Err(AppError::Validation(format!("{label}的服务地址不能为空")));
    }
    Ok(())
}
fn ensure_hex_color(value: &str, label: &str) -> AppResult<()> {
    let raw = value.trim();
    if raw.is_empty() {
        return Ok(());
    }
    let invalid = || AppError::Validation(format!("{label}格式无效，应为 #RRGGBB"));
    let hex = raw.strip_prefix('#').ok_or_else(invalid)?;
    if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    Ok(())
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
        Self { source: AudioSourceKind::Loopback, device_id: None, silence_ms: 450, min_speech_ms: 600, max_segment_ms: 6000, threshold: 0.012 }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AudioSourceKind { #[default] Loopback, Microphone }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AsrSettings { pub provider: AsrProviderKind, pub openai: OpenAiAsrConfig, pub local: LocalWhisperConfig }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AsrProviderKind { #[default] WhisperLocal, #[serde(rename = "openai")] OpenAi }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OpenAiAsrConfig { pub base_url: String, pub api_key: String, pub model: String }
impl Default for OpenAiAsrConfig {
    fn default() -> Self {
        Self { base_url: "https://api.openai.com/v1".into(), api_key: String::new(), model: "whisper-1".into() }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ModelDownloadSource { #[default] Official, Mirror }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalWhisperConfig { pub model_path: String, pub download_source: ModelDownloadSource }
impl Default for LocalWhisperConfig {
    fn default() -> Self {
        Self { model_path: "~/.shio/models/ggml-base.bin".into(), download_source: ModelDownloadSource::Official }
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
pub enum TranslationProviderKind { #[default] Google, DeepL, Microsoft, Llm, LibreTranslate }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DeepLConfig { pub api_key: String, pub pro: bool }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MicrosoftConfig { pub api_key: String, pub region: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmConfig { pub base_url: String, pub api_key: String, pub model: String }
impl Default for LlmConfig {
    fn default() -> Self {
        Self { base_url: "http://localhost:11434/v1".into(), api_key: String::new(), model: "qwen3:4b-instruct-2507-q4_K_M".into() }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LibreTranslateConfig { pub base_url: String, pub api_key: String }
impl Default for LibreTranslateConfig {
    fn default() -> Self {
        Self { base_url: "https://libretranslate.com".into(), api_key: String::new() }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProxySettings {
    pub mode: ProxyMode,
    pub url: String,
}
impl Default for ProxySettings {
    fn default() -> Self {
        Self { mode: ProxyMode::Auto, url: String::new() }
    }
}
impl ProxySettings {
    pub fn validate(&self) -> AppResult<()> {
        if self.mode != ProxyMode::Custom {
            return Ok(());
        }
        let raw = self.url.trim();
        if raw.is_empty() {
            return Ok(());
        }
        let Some((scheme, rest)) = raw.split_once("://") else {
            return Err(AppError::Validation("自定义代理地址需要包含协议，例如 http://127.0.0.1:7890".into()));
        };
        let scheme = scheme.to_ascii_lowercase();
        if !matches!(scheme.as_str(), "http" | "https" | "socks4" | "socks4a" | "socks5" | "socks5h") {
            return Err(AppError::Validation(format!("自定义代理仅支持 http、https、socks4、socks5 协议，当前为 {scheme}")));
        }
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("").trim();
        let host_port = authority.rsplit_once('@').map_or(authority, |(_, value)| value);
        if host_port.is_empty() || host_port.starts_with(':') {
            return Err(AppError::Validation("自定义代理地址缺少主机名".into()));
        }
        let (host, port) = if let Some(tail) = host_port.strip_prefix('[') {
            let Some((host, rest)) = tail.split_once(']') else {
                return Err(AppError::Validation("自定义代理地址的 IPv6 主机格式无效".into()));
            };
            let port = match rest {
                "" => None,
                value => Some(value.strip_prefix(':').ok_or_else(|| AppError::Validation("自定义代理地址格式无效".into()))?),
            };
            (host, port)
        } else if let Some((host, port)) = host_port.rsplit_once(':') {
            (host, Some(port))
        } else {
            (host_port, None)
        };
        if host.is_empty() {
            return Err(AppError::Validation("自定义代理地址缺少主机名".into()));
        }
        if let Some(port) = port {
            let valid = !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) && port.parse::<u16>().map(|value| value > 0).unwrap_or(false);
            if !valid {
                return Err(AppError::Validation(format!("自定义代理端口无效：{port}")));
            }
        }
        Ok(())
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode { #[default] Auto, Custom, Off }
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
    pub background_color: String,
    pub text_color: String,
}
impl Default for OverlaySettings {
    fn default() -> Self {
        Self { opacity: 0.86, font_size: 22, show_original: true, max_lines: 3, width: 760, height: 260, x: 100, y: 100, click_through: false, locked: false, contrast: OverlayContrast::Normal, background_color: String::new(), text_color: String::new() }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum OverlayContrast { #[default] Normal, High }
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
        Self { theme: ThemeMode::System, shortcuts: ShortcutSettings::default(), close_behavior: CloseBehavior::Tray, launch_at_login: false, onboarded: false, tray_hint_shown: false, main_window_width: 980, main_window_height: 680 }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CloseBehavior { #[default] Tray, Quit }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode { #[default] System, Light, Dark }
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
        Self { toggle_session: "Ctrl+Shift+Space".into(), toggle_overlay: "Ctrl+Shift+H".into(), toggle_click_through: "Ctrl+Shift+L".into(), toggle_original: "Ctrl+Shift+O".into(), toggle_pause: "Ctrl+Shift+P".into() }
    }
}
impl ShortcutSettings {
    pub fn bindings(&self) -> [(&'static str, &'static str, &str); 5] {
        [
            ("toggleSession", "开始/停止翻译", &self.toggle_session),
            ("togglePause", "暂停/继续翻译", &self.toggle_pause),
            ("toggleOverlay", "显示/隐藏悬浮字幕窗", &self.toggle_overlay),
            ("toggleOriginal", "显示/隐藏原文", &self.toggle_original),
            ("toggleClickThrough", "切换点击穿透", &self.toggle_click_through),
        ]
    }
    pub fn validate(&self) -> AppResult<()> {
        let mut seen: Vec<(String, &'static str)> = Vec::new();
        for (_, label, accelerator) in self.bindings() {
            let raw = accelerator.trim();
            if raw.is_empty() {
                continue;
            }
            let canonical = canonical_accelerator(raw).map_err(|reason| AppError::Validation(format!("「{label}」{reason}")))?;
            if let Some((_, existing)) = seen.iter().find(|(value, _)| *value == canonical) {
                return Err(AppError::Validation(format!("「{label}」与「{existing}」的快捷键冲突")));
            }
            seen.push((canonical, label));
        }
        Ok(())
    }
}
fn is_modifier(token: &str) -> bool {
    matches!(token.to_ascii_lowercase().as_str(), "ctrl" | "control" | "alt" | "shift" | "super" | "cmd" | "command" | "cmdorctrl" | "commandorcontrol")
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
pub fn canonical_accelerator(raw: &str) -> Result<String, &'static str> {
    let tokens: Vec<&str> = raw.split('+').map(str::trim).collect();
    if tokens.iter().any(|token| token.is_empty()) {
        return Err("格式无效，需要包含修饰键（如 Ctrl+Shift+Space）");
    }
    let Some((key, mods)) = tokens.split_last().filter(|(_, mods)| !mods.is_empty()) else {
        return Err("需要包含修饰键（如 Ctrl+Shift+Space）");
    };
    if is_modifier(key) {
        return Err("需要指定非修饰键");
    }
    let mut modifiers = Vec::with_capacity(mods.len());
    for token in mods {
        if !is_modifier(token) {
            return Err("包含不支持的修饰键");
        }
        modifiers.push(normalize_modifier(token));
    }
    modifiers.sort_unstable();
    modifiers.dedup();
    Ok(format!("{}+{}", modifiers.join("+"), key.to_ascii_lowercase()))
}
