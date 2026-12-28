//! 应用设置模型：默认值、校验与 camelCase JSON 序列化。
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::{is_valid_source_language, is_valid_target_language};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
macro_rules! ensure_range {
    ($value:expr, $min:literal..=$max:literal, $label:expr, $unit:expr) => {
        if !($min..=$max).contains(&$value) {
            return Err(AppError::Validation(format!("{}必须在 {} 到 {} {}之间，当前为 {}", $label, stringify!($min), stringify!($max), $unit, $value)));
        }
    };
}
macro_rules! ensure_ranges {
    ($($value:expr => $min:literal..=$max:literal, $label:expr, $unit:expr;)*) => { $(ensure_range!($value, $min..=$max, $label, $unit);)* };
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings { pub audio: AudioSettings, pub asr: AsrSettings, pub translation: TranslationSettings, pub proxy: ProxySettings, pub overlay: OverlaySettings, pub general: GeneralSettings, pub history: HistorySettings }
impl Settings {
    pub fn validate(&self) -> AppResult<()> {
        let (o, a, t) = (&self.overlay, &self.audio, &self.translation);
        ensure_ranges! {
            o.opacity => 0.2..=1.0, "悬浮窗透明度", ""; o.font_size => 14..=48, "悬浮窗字号", "";
            o.width => 320..=2400, "悬浮窗宽度", ""; o.height => 120..=1200, "悬浮窗高度", "";
            o.text_shadow => 0..=100, "文字阴影强度", ""; o.text_stroke => 0..=100, "文字描边强度", "";
        }
        ensure_hex_color(&o.background_color, "悬浮窗背景颜色")?;
        ensure_hex_color(&o.text_color, "悬浮窗文字颜色")?;
        ensure_ranges! {
            a.silence_ms => 150..=3000, "静音结束时长", "毫秒"; a.min_speech_ms => 100..=3000, "最短语音时长", "毫秒"; a.max_segment_ms => 1000..=15000, "最长分段时长", "毫秒";
        }
        if !a.auto_segment && a.max_segment_ms < a.min_speech_ms { return Err(AppError::Validation(format!("最长分段时长（{} 毫秒）不能小于最短语音时长（{} 毫秒）", a.max_segment_ms, a.min_speech_ms))); }
        ensure_range!(a.threshold, 0.001..=0.2, "语音检测阈值", "");
        if a.process_names.len() > 32 || a.exclude_processes.len() > 32 { return Err(AppError::Validation("进程名单最多支持 32 项".into())); }
        if a.process_names.iter().any(|name| name.chars().count() > 260) || a.exclude_processes.iter().any(|name| name.chars().count() > 260) { return Err(AppError::Validation("进程名称不能超过 260 个字符".into())); }
        if !is_valid_source_language(&t.source_language) { return Err(AppError::Validation(format!("不支持的源语言：{}", t.source_language))); }
        if !is_valid_target_language(&t.target_language) { return Err(AppError::Validation(format!("不支持的目标语言：{}", t.target_language))); }
        ensure_base_url(&self.asr.openai.base_url, "OpenAI 兼容识别")?;
        ensure_base_url(&t.llm.base_url, "LLM 翻译")?;
        ensure_ranges! {
            a.mic_gain => 0.0..=2.0, "麦克风增益", ""; self.asr.sherpa.num_threads => 1..=16, "Sherpa 线程数", "";
            self.asr.tinyasr.num_threads => 1..=8, "TinyASR 线程数", "";
            self.asr.local.num_threads => 0..=32, "Whisper 线程数", ""; t.retry_max_attempts => 1..=5, "翻译重试次数", "";
            t.llm.temperature => 0.0..=2.0, "LLM 温度", ""; t.llm.max_tokens => 0..=32768, "LLM 最大输出长度", ""; t.llm.context_size => 0..=20, "LLM 上下文条数", "";
            t.retry_base_delay_ms => 100..=5000, "重试基础间隔", "毫秒";
        }
        // 允许先切到自定义服务再填写地址：空地址由就绪检查与测试翻译提示，非空时仍校验格式。
        if t.provider == TranslationProviderKind::Custom && !t.custom.url.trim().is_empty() { ensure_base_url(&t.custom.url, "自定义翻译")?; }
        if !is_valid_target_language(&t.secondary_target_language) { return Err(AppError::Validation(format!("不支持的次要目标语言：{}", t.secondary_target_language))); }
        if t.bidirectional && t.secondary_target_language == t.target_language { return Err(AppError::Validation("双向翻译的两个目标语言不能相同".into())); }
        self.proxy.validate()?;
        ensure_ranges! {
            self.general.main_window_width => 720..=2400, "主窗口宽度", ""; self.general.main_window_height => 480..=1600, "主窗口高度", "";
        }
        self.general.shortcuts.validate()
    }
}
fn ensure_base_url(value: &str, label: &str) -> AppResult<()> {
    let raw = value.trim();
    if raw.is_empty() { return Err(AppError::Validation(format!("{label}的服务地址不能为空"))); }
    let Some((scheme, rest)) = raw.split_once("://") else { return Err(AppError::Validation(format!("{label}的服务地址需要以 http:// 或 https:// 开头"))); };
    let scheme = scheme.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https") { return Err(AppError::Validation(format!("{label}的服务地址仅支持 http 或 https，当前为 {scheme}"))); }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("").trim();
    let host = authority.rsplit_once('@').map_or(authority, |(_, value)| value);
    if host.is_empty() || host.starts_with(':') || host.contains(char::is_whitespace) {
        return Err(AppError::Validation(format!("{label}的服务地址缺少有效主机名")));
    }
    Ok(())
}
fn ensure_hex_color(value: &str, label: &str) -> AppResult<()> {
    let raw = value.trim();
    if raw.is_empty() { return Ok(()); }
    let invalid = || AppError::Validation(format!("{label}格式无效，应为 #RRGGBB"));
    let hex = raw.strip_prefix('#').ok_or_else(invalid)?;
    if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) { return Err(invalid()); }
    Ok(())
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)]
pub struct AudioSettings {
    pub source: AudioSourceKind, pub device_id: Option<String>, pub mic_device_id: Option<String>, pub process_names: Vec<String>, pub exclude_processes: Vec<String>, pub silence_ms: u32,
    pub min_speech_ms: u32, pub max_segment_ms: u32, pub auto_segment: bool, pub threshold: f32, pub auto_reconnect: bool, pub mic_gain: f32, pub noise_suppression: bool,
    pub auto_gain: bool, pub echo_cancel: bool, pub record_original_quality: bool, pub auto_start_on_voice: bool,
}
impl Default for AudioSettings {
    fn default() -> Self {
        Self { source: AudioSourceKind::Loopback, device_id: None, mic_device_id: None, process_names: Vec::new(), exclude_processes: Vec::new(), silence_ms: 150, min_speech_ms: 600, max_segment_ms: 10000, auto_segment: true, threshold: 0.012, auto_reconnect: true, mic_gain: 1.0, noise_suppression: true, auto_gain: true, echo_cancel: false, record_original_quality: false, auto_start_on_voice: false }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum AudioSourceKind { #[default] Loopback, Microphone, Mix, Process }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "camelCase", default)] pub struct AsrSettings { pub provider: AsrProviderKind, pub openai: OpenAiAsrConfig, pub local: LocalWhisperConfig, pub sherpa: SherpaConfig, pub tinyasr: TinyAsrConfig }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "snake_case")] pub enum AsrProviderKind { #[default] WhisperLocal, #[serde(rename = "openai")] OpenAi, Sherpa, #[serde(rename = "tinyasr")] TinyAsr }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)] pub struct SherpaConfig { pub model_dir: String, pub download_source: ModelDownloadSource, pub num_threads: u32 }
impl Default for SherpaConfig { fn default() -> Self { Self { model_dir: "~/.shio/models/sherpa/x-asr-zh-en".into(), download_source: ModelDownloadSource::Official, num_threads: 8 } } }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)] pub struct TinyAsrConfig { pub model_dir: String, pub download_source: ModelDownloadSource, pub num_threads: u32 }
impl Default for TinyAsrConfig { fn default() -> Self { Self { model_dir: "~/.shio/models/tinyasr/tinyasr-zh".into(), download_source: ModelDownloadSource::Official, num_threads: 4 } } }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)] pub struct OpenAiAsrConfig { pub base_url: String, pub api_key: String, pub model: String }
impl Default for OpenAiAsrConfig { fn default() -> Self { Self { base_url: "https://api.openai.com/v1".into(), api_key: String::new(), model: "whisper-1".into() } } }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum ModelDownloadSource { #[default] Official, Mirror }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)] pub struct LocalWhisperConfig { pub model_path: String, pub download_source: ModelDownloadSource, pub use_gpu: bool, pub num_threads: u32 }
impl Default for LocalWhisperConfig { fn default() -> Self { Self { model_path: "~/.shio/models/ggml-large-v3-turbo-q5_0.bin".into(), download_source: ModelDownloadSource::Official, use_gpu: false, num_threads: 0 } } }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)]
pub struct TranslationSettings {
    pub provider: TranslationProviderKind, pub source_language: String, pub target_language: String, pub deepl: DeepLConfig, pub llm: LlmConfig,
    pub retry_max_attempts: u32, pub retry_base_delay_ms: u32, pub cache_enabled: bool,
    pub bidirectional: bool, pub secondary_target_language: String, pub enabled: bool, pub speculative_translation: bool,
    pub custom: CustomConfig,
}
impl Default for TranslationSettings {
    fn default() -> Self {
        Self {
            provider: TranslationProviderKind::Google, source_language: "auto".into(), target_language: "zh-CN".into(), deepl: DeepLConfig::default(),
            llm: LlmConfig::default(), retry_max_attempts: 3, retry_base_delay_ms: 500, cache_enabled: true,
            bidirectional: false, secondary_target_language: "en".into(), enabled: false, speculative_translation: true,
            custom: CustomConfig::default(),
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum TranslationProviderKind { #[default] Google, DeepL, Llm, Custom }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "camelCase", default)] pub struct DeepLConfig { pub api_key: String, pub pro: bool }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "camelCase", default)] pub struct CustomHeader { pub name: String, pub value: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "camelCase", default)] pub struct CustomConfig { pub url: String, pub api_key: String, pub headers: Vec<CustomHeader> }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum LlmDomainPreset { #[default] General, Game, Anime, Tech, Meeting }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)]
pub struct LlmConfig { pub base_url: String, pub api_key: String, pub model: String, pub temperature: f32, pub max_tokens: u32, pub context_size: u32, pub prompt_template: String, pub domain_preset: LlmDomainPreset }
impl Default for LlmConfig { fn default() -> Self { Self { base_url: "http://localhost:11434/v1".into(), api_key: String::new(), model: "qwen3:4b-instruct-2507-q4_K_M".into(), temperature: 0.2, max_tokens: 0, context_size: 4, prompt_template: String::new(), domain_preset: LlmDomainPreset::General } } }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)] pub struct ProxySettings { pub mode: ProxyMode, pub url: String }
impl Default for ProxySettings { fn default() -> Self { Self { mode: ProxyMode::Auto, url: String::new() } } }
impl ProxySettings {
    pub fn validate(&self) -> AppResult<()> {
        if self.mode != ProxyMode::Custom { return Ok(()); }
        let raw = self.url.trim();
        if raw.is_empty() { return Ok(()); }
        let Some((scheme, rest)) = raw.split_once("://") else { return Err(AppError::Validation("自定义代理地址需要包含协议，例如 http://127.0.0.1:7890".into())); };
        let scheme = scheme.to_ascii_lowercase();
        if !matches!(scheme.as_str(), "http" | "https" | "socks4" | "socks4a" | "socks5" | "socks5h") {
            return Err(AppError::Validation(format!("自定义代理仅支持 http、https、socks4、socks5 协议，当前为 {scheme}")));
        }
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("").trim();
        let host_port = authority.rsplit_once('@').map_or(authority, |(_, value)| value);
        if host_port.is_empty() || host_port.starts_with(':') { return Err(AppError::Validation("自定义代理地址缺少主机名".into())); }
        let (host, port) = if let Some(tail) = host_port.strip_prefix('[') {
            let Some((host, rest)) = tail.split_once(']') else { return Err(AppError::Validation("自定义代理地址的 IPv6 主机格式无效".into())); };
            let port = match rest {
                "" => None,
                value => Some(value.strip_prefix(':').ok_or_else(|| AppError::Validation("自定义代理地址格式无效".into()))?),
            };
            (host, port)
        } else if let Some((host, port)) = host_port.rsplit_once(':') { (host, Some(port)) } else { (host_port, None) };
        if host.is_empty() { return Err(AppError::Validation("自定义代理地址缺少主机名".into())); }
        if let Some(port) = port {
            let valid = !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) && port.parse::<u16>().map(|value| value > 0).unwrap_or(false);
            if !valid { return Err(AppError::Validation(format!("自定义代理端口无效：{port}"))); }
        }
        Ok(())
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum ProxyMode { #[default] Auto, Custom, Off }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)]
pub struct OverlaySettings {
    pub opacity: f32, pub font_size: u32, pub show_original: bool, pub width: u32, pub height: u32, pub x: i32, pub y: i32, pub click_through: bool, pub locked: bool,
    pub background_color: String, pub text_color: String, pub show_translation: bool, pub auto_font: bool, pub font_family: String, pub style_preset: OverlayStylePreset,
    pub direction_labels: bool, pub per_monitor_positions: std::collections::BTreeMap<String, OverlayPosition>,
    pub layout: OverlayLayout, pub text_align: OverlayTextAlign, pub text_shadow: u32, pub text_stroke: u32, pub highlight_current: bool, pub snap_position: OverlaySnap,
    pub follow_active_monitor: bool, pub auto_direction: bool,
}
impl Default for OverlaySettings {
    fn default() -> Self {
        Self {
            opacity: 0.86, font_size: 22, show_original: true, width: 760, height: 260, x: 100, y: 100, click_through: false, locked: false,
            background_color: String::new(), text_color: String::new(), show_translation: true, auto_font: false, font_family: String::new(), style_preset: OverlayStylePreset::Classic,
            direction_labels: false, per_monitor_positions: std::collections::BTreeMap::new(), layout: OverlayLayout::Stacked, text_align: OverlayTextAlign::Left,
            text_shadow: 50, text_stroke: 0, highlight_current: true, snap_position: OverlaySnap::None, follow_active_monitor: true, auto_direction: true,
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum OverlayStylePreset { #[default] Classic, Cinema, Minimal, #[serde(rename = "high-contrast")] HighContrast, Custom }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "camelCase")] pub struct OverlayPosition { pub x: i32, pub y: i32 }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "kebab-case")] pub enum OverlayLayout { #[default] Stacked, SideBySide }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum OverlayTextAlign { #[default] Left, Center, Right }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "kebab-case")] pub enum OverlaySnap { #[default] None, TopCenter, BottomCenter, TopLeft, TopRight, BottomLeft, BottomRight }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)]
pub struct GeneralSettings {
    pub theme: ThemeMode, pub shortcuts: ShortcutSettings, pub close_behavior: CloseBehavior, pub launch_at_login: bool, pub onboarded: bool, pub tray_hint_shown: bool, pub main_window_width: u32,
    pub main_window_height: u32, pub language: UiLanguage, pub notify_on_error: bool, pub diagnostics_include_content: bool,
}
impl Default for GeneralSettings {
    fn default() -> Self {
        Self { theme: ThemeMode::System, shortcuts: ShortcutSettings::default(), close_behavior: CloseBehavior::Tray, launch_at_login: false, onboarded: false, tray_hint_shown: false, main_window_width: 980, main_window_height: 680, language: UiLanguage::Zh, notify_on_error: true, diagnostics_include_content: false }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum CloseBehavior { #[default] Tray, Quit }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum ThemeMode { #[default] System, Light, Dark }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)] #[serde(rename_all = "lowercase")] pub enum UiLanguage { #[default] Zh, En }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)] pub struct HistorySettings { pub enabled: bool, pub encrypt: bool, pub keep_audio: bool }
impl Default for HistorySettings { fn default() -> Self { Self { enabled: true, encrypt: false, keep_audio: false } } }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all = "camelCase", default)]
pub struct ShortcutSettings {
    pub toggle_session: String, pub toggle_overlay: String, pub toggle_click_through: String, pub toggle_pause: String,
}
impl Default for ShortcutSettings {
    fn default() -> Self {
        Self { toggle_session: "Ctrl+Shift+Space".into(), toggle_overlay: "Ctrl+Shift+H".into(), toggle_click_through: "Ctrl+Shift+L".into(), toggle_pause: "Ctrl+Shift+P".into() }
    }
}
impl ShortcutSettings {
    pub fn bindings(&self) -> [(&'static str, &'static str, &str); 4] {
        [
            ("toggleSession", "开始/停止翻译", &self.toggle_session), ("togglePause", "暂停/继续翻译", &self.toggle_pause), ("toggleOverlay", "显示/隐藏悬浮字幕窗", &self.toggle_overlay),
            ("toggleClickThrough", "切换点击穿透", &self.toggle_click_through),
        ]
    }
    pub fn validate(&self) -> AppResult<()> {
        let mut seen: Vec<(String, &'static str)> = Vec::new();
        for (_, label, accelerator) in self.bindings() {
            let raw = accelerator.trim();
            if raw.is_empty() { continue; }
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
    match token.to_ascii_lowercase().as_str() { "ctrl" | "control" => "ctrl", "alt" => "alt", "shift" => "shift", "super" => "super", "cmd" | "command" => "cmd", _ => "cmdorctrl" }
}
pub fn canonical_accelerator(raw: &str) -> Result<String, &'static str> {
    let tokens: Vec<&str> = raw.split('+').map(str::trim).collect();
    if tokens.iter().any(|token| token.is_empty()) { return Err("格式无效，需要包含修饰键（如 Ctrl+Shift+Space）"); }
    let Some((key, mods)) = tokens.split_last().filter(|(_, mods)| !mods.is_empty()) else { return Err("需要包含修饰键（如 Ctrl+Shift+Space）"); };
    if is_modifier(key) { return Err("需要指定非修饰键"); }
    let mut modifiers = Vec::with_capacity(mods.len());
    for token in mods {
        if !is_modifier(token) { return Err("包含不支持的修饰键"); }
        modifiers.push(normalize_modifier(token));
    }
    modifiers.sort_unstable();
    modifiers.dedup();
    Ok(format!("{}+{}", modifiers.join("+"), key.to_ascii_lowercase()))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn assert_invalid(s: &Settings, needle: &str) {
        match s.validate() {
            Err(AppError::Validation(message)) => assert!(message.contains(needle), "期望包含「{needle}」，实际：{message}"),
            other => panic!("应拒绝设置（期望包含「{needle}」）：{other:?}"),
        }
    }
    #[test]
    fn defaults_roundtrip_and_legacy_load() {
        let s = Settings::default();
        assert_eq!((s.audio.silence_ms, s.audio.auto_gain, s.audio.min_speech_ms, s.audio.max_segment_ms, s.audio.auto_segment, s.audio.auto_reconnect, s.asr.sherpa.num_threads, s.asr.local.num_threads), (150, true, 600, 10000, true, true, 8, 0));
        assert!(!s.asr.local.use_gpu);
        assert_eq!((s.asr.tinyasr.model_dir.as_str(), s.asr.tinyasr.num_threads), ("~/.shio/models/tinyasr/tinyasr-zh", 4));
        assert_eq!((s.asr.sherpa.model_dir.as_str(), s.asr.local.model_path.as_str(), s.translation.source_language.as_str(), s.translation.target_language.as_str(), s.translation.secondary_target_language.as_str(), s.translation.retry_max_attempts), ("~/.shio/models/sherpa/x-asr-zh-en", "~/.shio/models/ggml-large-v3-turbo-q5_0.bin", "auto", "zh-CN", "en", 3));
        assert_eq!((s.general.main_window_width, s.general.main_window_height, s.general.theme, s.general.shortcuts.toggle_pause.as_str(), s.general.shortcuts.toggle_click_through.as_str()), (980, 680, ThemeMode::System, "Ctrl+Shift+P", "Ctrl+Shift+L"));
        assert_eq!((s.history.enabled, s.history.encrypt, s.overlay.style_preset), (true, false, OverlayStylePreset::Classic));
        assert!(s.validate().is_ok());
        let mut m = Settings::default();
        m.translation.bidirectional = true; m.overlay.style_preset = OverlayStylePreset::HighContrast; m.overlay.per_monitor_positions.insert("DISPLAY1".into(), OverlayPosition { x: 12, y: 34 });
        let json = serde_json::to_string(&m).unwrap();
        for expected in ["\"maxSegmentMs\":10000", "\"autoSegment\":true", "\"numThreads\":8", "\"micGain\":1.0", "\"retryMaxAttempts\":3", "\"secondaryTargetLanguage\":\"en\"", "\"bidirectional\":true", "\"stylePreset\":\"high-contrast\"", "\"perMonitorPositions\":{\"DISPLAY1\":{\"x\":12,\"y\":34}}", "\"provider\":\"whisper_local\""] { assert!(json.contains(expected), "JSON 缺少 {expected}：{json}"); }
        assert_eq!(serde_json::from_str::<Settings>(&json).unwrap(), m);
        assert_eq!(serde_json::from_str::<Settings>("{}").unwrap(), Settings::default());
        let legacy = r#"{"audio":{"source":"microphone","silenceMs":500,"queueCapacity":1},"asr":{"local":{"modelPath":"C:/models/base.bin"}},"translation":{"targetLanguage":"en","provider":"deepl","glossary":"a = b","glossaryCheck":true,"glossaryProfiles":[{"id":"p","name":"n","content":"c"}],"fallbackProviders":["deepl"],"extraTargetLanguages":["ja"],"memoryEnabled":true},"overlay":{"opacity":0.5,"showOriginal":false,"highlightTerms":true,"windowMode":"split","webOverlayEnabled":true},"general":{"theme":"dark","presets":[{"id":"x"}],"autoSwitchPresets":true},"history":{"retentionDays":30},"sync":{"enabled":true}}"#;
        let p: Settings = serde_json::from_str(legacy).unwrap();
        assert_eq!((p.audio.source, p.audio.silence_ms, p.audio.auto_reconnect, p.audio.auto_segment, p.asr.local.model_path.as_str()), (AudioSourceKind::Microphone, 500, true, true, "C:/models/base.bin"));
        let value = serde_json::to_value(&p).unwrap();
        assert!(value["audio"].get("queueCapacity").is_none());
        assert!(value["translation"].get("glossary").is_none() && value["translation"].get("glossaryCheck").is_none() && value["translation"].get("glossaryProfiles").is_none());
        assert!(value["translation"].get("fallbackProviders").is_none() && value["translation"].get("extraTargetLanguages").is_none() && value["translation"].get("memoryEnabled").is_none());
        assert!(value["overlay"].get("highlightTerms").is_none());
        assert_eq!((p.asr.sherpa.clone(), p.translation.provider, p.translation.target_language.as_str()), (SherpaConfig::default(), TranslationProviderKind::DeepL, "en"));
        assert_eq!((p.overlay.opacity, p.overlay.show_original, p.overlay.style_preset, p.overlay.text_align, p.general.theme, p.general.language), (0.5, false, OverlayStylePreset::Classic, OverlayTextAlign::Left, ThemeMode::Dark, UiLanguage::Zh));
        assert_eq!((p.general.shortcuts.clone(), p.history.clone()), (ShortcutSettings::default(), HistorySettings::default()));
        assert!(p.validate().is_ok());
    }
    #[test]
    fn validates_ranges_and_languages() {
        let mut s = Settings::default();
        for (opacity, ok) in [(0.19, false), (0.2, true), (1.0, true), (1.01, false)] { s.overlay.opacity = opacity; assert_eq!(s.validate().is_ok(), ok, "opacity={opacity}"); }
        s.overlay.opacity = 0.86;
        #[allow(clippy::type_complexity)]
        let cases: [(&str, fn(&mut Settings)); 22] = [
            ("悬浮窗字号", |s| s.overlay.font_size = 13), ("悬浮窗宽度", |s| s.overlay.width = 319),
            ("悬浮窗高度", |s| s.overlay.height = 1201), ("悬浮窗背景颜色", |s| s.overlay.background_color = "#12345".into()), ("悬浮窗背景颜色", |s| s.overlay.background_color = "123456".into()),
            ("悬浮窗文字颜色", |s| s.overlay.text_color = "#12345g".into()), ("主窗口宽度", |s| s.general.main_window_width = 719), ("主窗口高度", |s| s.general.main_window_height = 479),
            ("最长分段时长", |s| s.audio.max_segment_ms = 500), ("麦克风增益", |s| s.audio.mic_gain = 2.01), ("语音检测阈值", |s| s.audio.threshold = 0.0009),
            ("静音结束时长", |s| s.audio.silence_ms = 149), ("最短语音时长", |s| s.audio.min_speech_ms = 99), ("不支持的目标语言", |s| s.translation.target_language = "xx-YY".into()),
            ("不支持的目标语言", |s| s.translation.target_language = "auto".into()), ("不支持的源语言", |s| s.translation.source_language = "nope".into()),
            ("不支持的次要目标语言", |s| s.translation.secondary_target_language = "auto".into()), ("翻译重试次数", |s| s.translation.retry_max_attempts = 0), ("重试基础间隔", |s| s.translation.retry_base_delay_ms = 99),
            ("Sherpa 线程数", |s| s.asr.sherpa.num_threads = 0), ("TinyASR 线程数", |s| s.asr.tinyasr.num_threads = 9), ("Whisper 线程数", |s| s.asr.local.num_threads = 33),
        ];
        for (needle, apply) in cases { let mut bad = s.clone(); apply(&mut bad); assert_invalid(&bad, needle); }
        s.translation.secondary_target_language = "zh-CN".into(); s.translation.bidirectional = true;
        assert_invalid(&s, "两个目标语言不能相同");
        s.translation.bidirectional = false;
        assert!(s.validate().is_ok(), "关闭双向翻译时允许次要语言与主语言相同");
        let mut auto = Settings::default();
        auto.audio.max_segment_ms = 1000; auto.audio.min_speech_ms = 2000;
        assert!(auto.validate().is_ok(), "自动分段开启时最长分段时长不生效，不限制其与最短语音时长的关系");
        auto.audio.auto_segment = false;
        assert_invalid(&auto, "不能小于最短语音时长");
        s.overlay.background_color = "#aAbBcC".into(); s.overlay.text_color = String::new(); s.general.main_window_width = 2400; s.general.main_window_height = 1600; s.audio.max_segment_ms = 6000; s.audio.mic_gain = 2.0;
        s.asr.local.num_threads = 32;
        assert!(s.validate().is_ok());
        s.asr.local.num_threads = 0;
        assert!(s.validate().is_ok());
    }
    #[test]
    fn validates_urls_proxy_and_shortcuts() {
        for (bad, needle) in [("", "不能为空"), ("   ", "不能为空"), ("api.openai.com/v1", "http:// 或 https://"), ("ftp://example.com/v1", "仅支持 http 或 https"), ("https://", "缺少有效主机名"), ("https://:8080/v1", "缺少有效主机名"), ("https://bad host/v1", "缺少有效主机名")] {
            for which in 0..2 { let mut s = Settings::default(); match which { 0 => s.asr.openai.base_url = bad.into(), _ => s.translation.llm.base_url = bad.into() } assert_invalid(&s, needle); }
        }
        let mut good = Settings::default();
        for url in ["http://localhost:11434/v1", "https://user:pass@example.com:8443/v1?x=1"] {
            good.asr.openai.base_url = url.into(); good.translation.llm.base_url = url.into();
            assert!(good.validate().is_ok(), "应接受 {url}");
        }
        let mut custom = Settings::default();
        custom.translation.provider = TranslationProviderKind::Custom;
        for empty in ["", "   "] { custom.translation.custom.url = empty.into(); assert!(custom.validate().is_ok(), "自定义服务地址留空时允许保存：{empty:?}"); }
        for (bad, needle) in [("api.example.com/translate", "http:// 或 https://"), ("ftp://example.com/translate", "仅支持 http 或 https"), ("https://", "缺少有效主机名")] {
            custom.translation.custom.url = bad.into(); assert_invalid(&custom, needle);
        }
        custom.translation.custom.url = "https://example.com/translate".into();
        assert!(custom.validate().is_ok());
        let proxy = |url: &str| ProxySettings { mode: ProxyMode::Custom, url: url.into() };
        for (bad, needle) in [("127.0.0.1:7890", "需要包含协议"), ("ftp://127.0.0.1:7890", "仅支持 http、https、socks4、socks5"), ("http://:7890", "缺少主机名"), ("http://user@:7890", "缺少主机名"), ("http://127.0.0.1:0", "端口无效"), ("http://127.0.0.1:70000", "端口无效"), ("http://127.0.0.1:abc", "端口无效"), ("http://[::1", "IPv6"), ("http://[::1]x", "格式无效")] {
            match proxy(bad).validate() { Err(AppError::Validation(message)) => assert!(message.contains(needle), "{bad} → {message}"), other => panic!("应拒绝代理地址 {bad}：{other:?}") }
        }
        for ok in ["", "http://127.0.0.1:7890", "https://user:pass@proxy.local:8443/path", "socks5h://127.0.0.1:1080", "socks4://proxy", "http://[::1]:8080"] { assert!(proxy(ok).validate().is_ok(), "应接受代理地址 {ok}"); }
        assert!(ProxySettings { mode: ProxyMode::Auto, url: "bad".into() }.validate().is_ok() && ProxySettings { mode: ProxyMode::Off, url: "bad".into() }.validate().is_ok());
        let mut s = Settings::default();
        assert_eq!(s.general.shortcuts.bindings().len(), 4);
        for bad in ["Space", "Ctrl+Shift", "Hyper+H", "Ctrl+", "Ctrl+Hyper+H"] { let mut next = s.clone(); next.general.shortcuts.toggle_session = bad.into(); assert_invalid(&next, "「开始/停止翻译」"); }
        for ok in ["Ctrl+Shift+Space", "Control+Alt+X", "alt+F1", "Super+K", "CmdOrCtrl+Z", "CommandOrControl+Z", "Command+K", "   "] { s.general.shortcuts.toggle_session = ok.into(); assert!(s.validate().is_ok(), "应接受合法快捷键：{ok}"); }
        s.general.shortcuts.toggle_session = "Ctrl+Shift+Space".into(); s.general.shortcuts.toggle_pause = "ctrl+shift+space".into(); assert_invalid(&s, "快捷键冲突");
        s.general.shortcuts.toggle_pause = "Shift+Control+Space".into(); assert_invalid(&s, "快捷键冲突");
        s.general.shortcuts.toggle_pause = "Ctrl+Shift+P".into(); assert!(s.validate().is_ok());
        assert_eq!((canonical_accelerator("Shift+Ctrl+Space").unwrap(), canonical_accelerator("CommandOrControl+Alt+X").unwrap(), canonical_accelerator("Cmd+K").unwrap(), canonical_accelerator("Control+Shift+P").unwrap()), ("ctrl+shift+space".into(), "alt+cmdorctrl+x".into(), "cmd+k".into(), "ctrl+shift+p".into()));
        for bad in ["Space", "Ctrl+Shift", "Ctrl++A", "Ctrl+"] { assert!(canonical_accelerator(bad).is_err()); }
    }
}
