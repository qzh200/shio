//! 应用设置模型：默认值、校验与 camelCase JSON 序列化。
use crate::domain::error::{AppError, AppResult};
use crate::domain::language::{is_valid_source_language, is_valid_target_language};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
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
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub audio: AudioSettings,
    pub asr: AsrSettings,
    pub translation: TranslationSettings,
    pub proxy: ProxySettings,
    pub overlay: OverlaySettings,
    pub general: GeneralSettings,
    pub history: HistorySettings,
    pub sync: SyncSettings,
}
impl Settings {
    pub fn validate(&self) -> AppResult<()> {
        let (o, a) = (&self.overlay, &self.audio);
        ensure_range!(o.opacity, 0.2..=1.0, "悬浮窗透明度", "");
        ensure_range!(o.font_size, 14..=48, "悬浮窗字号", "");
        ensure_range!(o.max_lines, 1..=8, "悬浮窗最大行数", "");
        ensure_range!(o.width, 320..=2400, "悬浮窗宽度", "");
        ensure_range!(o.height, 120..=1200, "悬浮窗高度", "");
        ensure_range!(o.line_height, 1.0..=2.5, "悬浮窗行高", "");
        ensure_range!(o.text_shadow, 0..=100, "文字阴影强度", "");
        ensure_range!(o.text_stroke, 0..=100, "文字描边强度", "");
        ensure_range!(o.backdrop_blur, 0..=40, "背景模糊半径", "");
        if o.web_overlay_port < 1024 {
            return Err(AppError::Validation(format!("Web 悬浮窗端口必须在 1024 到 65535 之间，当前为 {}", o.web_overlay_port)));
        }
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
        if a.process_names.len() > 32 || a.exclude_processes.len() > 32 {
            return Err(AppError::Validation("进程名单最多支持 32 项".into()));
        }
        if a.process_names.iter().any(|name| name.chars().count() > 260) || a.exclude_processes.iter().any(|name| name.chars().count() > 260) {
            return Err(AppError::Validation("进程名称不能超过 260 个字符".into()));
        }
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
        ensure_range!(a.queue_capacity, 2..=32, "分段队列容量", "");
        ensure_range!(a.mic_gain, 0.0..=2.0, "麦克风增益", "");
        ensure_range!(self.asr.sherpa.num_threads, 1..=16, "Sherpa 线程数", "");
        ensure_range!(self.asr.diarization.max_speakers, 1..=8, "最大说话人数", "");
        ensure_range!(self.asr.diarization.threshold, 0.3..=0.95, "说话人聚类阈值", "");
        ensure_range!(t.retry_max_attempts, 1..=5, "翻译重试次数", "");
        ensure_range!(t.llm.temperature, 0.0..=2.0, "LLM 温度", "");
        ensure_range!(t.llm.max_tokens, 0..=32768, "LLM 最大输出长度", "");
        ensure_range!(t.llm.context_size, 0..=20, "LLM 上下文条数", "");
        ensure_range!(t.llm.price_input_per_million, 0.0..=10000.0, "LLM 输入价格", "");
        ensure_range!(t.llm.price_output_per_million, 0.0..=10000.0, "LLM 输出价格", "");
        if t.provider == TranslationProviderKind::Custom {
            ensure_base_url(&t.custom.url, "自定义翻译")?;
        }
        let mut seen_targets = std::collections::HashSet::new();
        for lang in &t.extra_target_languages {
            if !is_valid_target_language(lang) {
                return Err(AppError::Validation(format!("不支持的额外目标语言：{lang}")));
            }
            if *lang == t.target_language {
                return Err(AppError::Validation(format!("额外目标语言不能与主目标语言相同：{lang}")));
            }
            if !seen_targets.insert(lang.as_str()) {
                return Err(AppError::Validation(format!("额外目标语言重复：{lang}")));
            }
        }
        for (speaker, lang) in &t.speaker_languages {
            if speaker.trim().is_empty() {
                return Err(AppError::Validation("说话人语言映射的说话人名称不能为空".into()));
            }
            if !is_valid_target_language(lang) {
                return Err(AppError::Validation(format!("说话人「{speaker}」的目标语言无效：{lang}")));
            }
        }
        if self.sync.enabled && self.sync.dir.trim().is_empty() {
            return Err(AppError::Validation("开启同步时必须设置同步目录".into()));
        }
        ensure_range!(self.sync.auto_sync_interval_min, 0..=1440, "自动同步间隔", "分钟");
        ensure_range!(t.retry_base_delay_ms, 100..=5000, "重试基础间隔", "毫秒");
        ensure_range!(self.history.retention_days, 0..=3650, "历史保留天数", "天");
        ensure_range!(self.history.retention_max_sessions, 0..=100_000, "历史保留会话数", "");
        if !is_valid_target_language(&t.secondary_target_language) {
            return Err(AppError::Validation(format!("不支持的次要目标语言：{}", t.secondary_target_language)));
        }
        if t.bidirectional && t.secondary_target_language == t.target_language {
            return Err(AppError::Validation("双向翻译的两个目标语言不能相同".into()));
        }
        for profile in &t.glossary_profiles {
            if profile.content.chars().count() > MAX_GLOSSARY_CHARS {
                return Err(AppError::Validation(format!("术语表「{}」不能超过 {MAX_GLOSSARY_CHARS} 个字符", profile.name)));
            }
        }
        for preset in &self.general.presets {
            if let Some(silence_ms) = preset.silence_ms {
                ensure_range!(silence_ms, 150..=3000, "预设静音结束时长", "毫秒");
            }
            if let Some(max_segment_ms) = preset.max_segment_ms {
                ensure_range!(max_segment_ms, 1000..=15000, "预设最长分段时长", "毫秒");
            }
            if let Some(source_language) = preset.source_language.as_deref() {
                if !is_valid_source_language(source_language) {
                    return Err(AppError::Validation(format!("场景预设「{}」的源语言无效：{source_language}", preset.name)));
                }
            }
            if let Some(font_size) = preset.overlay_font_size {
                ensure_range!(font_size, 14..=48, "预设悬浮窗字号", "");
            }
            if let Some(opacity) = preset.overlay_opacity {
                ensure_range!(opacity, 0.2..=1.0, "预设悬浮窗透明度", "");
            }
            if let Some(font_family) = preset.overlay_font_family.as_deref() {
                if font_family.chars().count() > 120 {
                    return Err(AppError::Validation("预设悬浮窗字体名称过长".into()));
                }
            }
        }
        self.proxy.validate()?;
        ensure_range!(self.general.main_window_width, 720..=2400, "主窗口宽度", "");
        ensure_range!(self.general.main_window_height, 480..=1600, "主窗口高度", "");
        self.general.shortcuts.validate()
    }
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncSettings {
    pub enabled: bool,
    pub dir: String,
    pub auto_sync_interval_min: u32,
}
fn ensure_base_url(value: &str, label: &str) -> AppResult<()> {
    let raw = value.trim();
    if raw.is_empty() {
        return Err(AppError::Validation(format!("{label}的服务地址不能为空")));
    }
    let Some((scheme, rest)) = raw.split_once("://") else {
        return Err(AppError::Validation(format!("{label}的服务地址需要以 http:// 或 https:// 开头")));
    };
    let scheme = scheme.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https") {
        return Err(AppError::Validation(format!("{label}的服务地址仅支持 http 或 https，当前为 {scheme}")));
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("").trim();
    let host = authority.rsplit_once('@').map_or(authority, |(_, value)| value);
    if host.is_empty() || host.starts_with(':') || host.contains(char::is_whitespace) {
        return Err(AppError::Validation(format!("{label}的服务地址缺少有效主机名")));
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
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioSettings {
    pub source: AudioSourceKind,
    pub device_id: Option<String>,
    pub mic_device_id: Option<String>,
    pub process_names: Vec<String>,
    pub exclude_processes: Vec<String>,
    pub silence_ms: u32,
    pub min_speech_ms: u32,
    pub max_segment_ms: u32,
    pub threshold: f32,
    pub auto_reconnect: bool,
    pub queue_capacity: u32,
    pub mic_gain: f32,
    pub noise_suppression: bool,
    pub auto_gain: bool,
    pub echo_cancel: bool,
    pub record_original_quality: bool,
    pub auto_start_on_voice: bool,
}
impl Default for AudioSettings {
    fn default() -> Self {
        Self {
            source: AudioSourceKind::Loopback,
            device_id: None,
            mic_device_id: None,
            process_names: Vec::new(),
            exclude_processes: Vec::new(),
            silence_ms: 450,
            min_speech_ms: 600,
            max_segment_ms: 6000,
            threshold: 0.012,
            auto_reconnect: true,
            queue_capacity: 8,
            mic_gain: 1.0,
            noise_suppression: true,
            auto_gain: false,
            echo_cancel: false,
            record_original_quality: false,
            auto_start_on_voice: false,
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum AudioSourceKind { #[default] Loopback, Microphone, Mix, Process }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct AsrSettings { pub provider: AsrProviderKind, pub openai: OpenAiAsrConfig, pub local: LocalWhisperConfig, pub sherpa: SherpaConfig, pub diarization: DiarizationSettings }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "snake_case")]
pub enum AsrProviderKind { #[default] WhisperLocal, #[serde(rename = "openai")] OpenAi, Sherpa }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct SherpaConfig { pub model_dir: String, pub download_source: ModelDownloadSource, pub num_threads: u32 }
impl Default for SherpaConfig {
    fn default() -> Self {
        Self { model_dir: "~/.shio/models/sherpa/streaming-zipformer-bilingual-zh-en".into(), download_source: ModelDownloadSource::Official, num_threads: 4 }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct DiarizationSettings { pub enabled: bool, pub embedding_model_id: String, pub max_speakers: u32, pub threshold: f32, pub voiceprint_enabled: bool }
impl Default for DiarizationSettings {
    fn default() -> Self {
        Self { enabled: false, embedding_model_id: "3dspeaker-embedding".into(), max_speakers: 4, threshold: 0.55, voiceprint_enabled: false }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct OpenAiAsrConfig { pub base_url: String, pub api_key: String, pub model: String }
impl Default for OpenAiAsrConfig {
    fn default() -> Self {
        Self { base_url: "https://api.openai.com/v1".into(), api_key: String::new(), model: "whisper-1".into() }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum ModelDownloadSource { #[default] Official, Mirror }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalWhisperConfig { pub model_path: String, pub download_source: ModelDownloadSource, pub use_gpu: bool }
impl Default for LocalWhisperConfig {
    fn default() -> Self {
        Self { model_path: "~/.shio/models/ggml-base.bin".into(), download_source: ModelDownloadSource::Official, use_gpu: false }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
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
    pub fallback_providers: Vec<TranslationProviderKind>,
    pub retry_max_attempts: u32,
    pub retry_base_delay_ms: u32,
    pub cache_enabled: bool,
    pub glossary_check: bool,
    pub glossary_profiles: Vec<GlossaryProfile>,
    pub bidirectional: bool,
    pub secondary_target_language: String,
    pub enabled: bool,
    pub extra_target_languages: Vec<String>,
    pub speculative_translation: bool,
    pub memory_enabled: bool,
    pub speaker_languages: std::collections::BTreeMap<String, String>,
    pub baidu: BaiduConfig,
    pub youdao: YoudaoConfig,
    pub tencent: TencentConfig,
    pub azure: AzureConfig,
    pub volcengine: VolcengineConfig,
    pub custom: CustomConfig,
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
            fallback_providers: Vec::new(),
            retry_max_attempts: 3,
            retry_base_delay_ms: 500,
            cache_enabled: true,
            glossary_check: false,
            glossary_profiles: Vec::new(),
            bidirectional: false,
            secondary_target_language: "en".into(),
            enabled: true,
            extra_target_languages: Vec::new(),
            speculative_translation: true,
            memory_enabled: true,
            speaker_languages: std::collections::BTreeMap::new(),
            baidu: BaiduConfig::default(),
            youdao: YoudaoConfig::default(),
            tencent: TencentConfig::default(),
            azure: AzureConfig::default(),
            volcengine: VolcengineConfig::default(),
            custom: CustomConfig::default(),
        }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct GlossaryProfile { pub id: String, pub name: String, pub content: String }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum TranslationProviderKind { #[default] Google, DeepL, Microsoft, Llm, LibreTranslate, Baidu, Youdao, Tencent, Azure, Volcengine, Custom }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct DeepLConfig { pub api_key: String, pub pro: bool }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct MicrosoftConfig { pub api_key: String, pub region: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct BaiduConfig { pub app_id: String, pub secret_key: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct YoudaoConfig { pub app_key: String, pub app_secret: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct TencentConfig { pub secret_id: String, pub secret_key: String, pub region: String, pub project_id: String }
impl Default for TencentConfig {
    fn default() -> Self {
        Self { secret_id: String::new(), secret_key: String::new(), region: "ap-guangzhou".into(), project_id: "0".into() }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct AzureConfig { pub api_key: String, pub region: String }
impl Default for AzureConfig {
    fn default() -> Self {
        Self { api_key: String::new(), region: "eastasia".into() }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct VolcengineConfig { pub access_key: String, pub secret_key: String, pub app_id: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomHeader { pub name: String, pub value: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomConfig { pub url: String, pub api_key: String, pub headers: Vec<CustomHeader> }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum LlmDomainPreset { #[default] General, Game, Anime, Tech, Meeting }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub temperature: f32,
    pub max_tokens: u32,
    pub context_size: u32,
    pub prompt_template: String,
    pub domain_preset: LlmDomainPreset,
    pub price_input_per_million: f32,
    pub price_output_per_million: f32,
}
impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            base_url: "http://localhost:11434/v1".into(),
            api_key: String::new(),
            model: "qwen3:4b-instruct-2507-q4_K_M".into(),
            temperature: 0.2,
            max_tokens: 0,
            context_size: 4,
            prompt_template: String::new(),
            domain_preset: LlmDomainPreset::General,
            price_input_per_million: 0.0,
            price_output_per_million: 0.0,
        }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct LibreTranslateConfig { pub base_url: String, pub api_key: String }
impl Default for LibreTranslateConfig {
    fn default() -> Self {
        Self { base_url: "https://libretranslate.com".into(), api_key: String::new() }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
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
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode { #[default] Auto, Custom, Off }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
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
    pub show_translation: bool,
    pub auto_font: bool,
    pub font_family: String,
    pub style_preset: OverlayStylePreset,
    pub highlight_terms: bool,
    pub speaker_labels: bool,
    pub direction_labels: bool,
    pub per_monitor_positions: std::collections::BTreeMap<String, OverlayPosition>,
    pub window_mode: OverlayWindowMode,
    pub layout: OverlayLayout,
    pub line_height: f32,
    pub text_shadow: u32,
    pub text_stroke: u32,
    pub backdrop_blur: u32,
    pub highlight_current: bool,
    pub snap_position: OverlaySnap,
    pub follow_active_monitor: bool,
    pub auto_direction: bool,
    pub secondary_positions: std::collections::BTreeMap<String, OverlayPosition>,
    pub web_overlay_enabled: bool,
    pub web_overlay_port: u16,
    pub web_overlay_token: String,
    pub remote_control_enabled: bool,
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
            background_color: String::new(),
            text_color: String::new(),
            show_translation: true,
            auto_font: false,
            font_family: String::new(),
            style_preset: OverlayStylePreset::Classic,
            highlight_terms: false,
            speaker_labels: true,
            direction_labels: false,
            per_monitor_positions: std::collections::BTreeMap::new(),
            window_mode: OverlayWindowMode::Single,
            layout: OverlayLayout::Stacked,
            line_height: 1.35,
            text_shadow: 50,
            text_stroke: 0,
            backdrop_blur: 0,
            highlight_current: true,
            snap_position: OverlaySnap::None,
            follow_active_monitor: true,
            auto_direction: true,
            secondary_positions: std::collections::BTreeMap::new(),
            web_overlay_enabled: false,
            web_overlay_port: 17890,
            web_overlay_token: String::new(),
            remote_control_enabled: false,
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum OverlayContrast { #[default] Normal, High }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum OverlayStylePreset { #[default] Classic, Cinema, Minimal, #[serde(rename = "high-contrast")] HighContrast, Custom }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase")]
pub struct OverlayPosition { pub x: i32, pub y: i32 }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum OverlayWindowMode { #[default] Single, Split }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "kebab-case")]
pub enum OverlayLayout { #[default] Stacked, SideBySide }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "kebab-case")]
pub enum OverlaySnap { #[default] None, TopCenter, BottomCenter, TopLeft, TopRight, BottomLeft, BottomRight }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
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
    pub language: UiLanguage,
    pub notify_on_error: bool,
    pub presets: Vec<ScenePreset>,
    pub auto_switch_presets: bool,
    pub app_rules: Vec<AppRule>,
    pub auto_summary: bool,
    pub diagnostics_include_content: bool,
}
impl Default for GeneralSettings {
    fn default() -> Self {
        Self { theme: ThemeMode::System, shortcuts: ShortcutSettings::default(), close_behavior: CloseBehavior::Tray, launch_at_login: false, onboarded: false, tray_hint_shown: false, main_window_width: 980, main_window_height: 680, language: UiLanguage::Zh, notify_on_error: true, presets: default_presets(), auto_switch_presets: false, app_rules: Vec::new(), auto_summary: false, diagnostics_include_content: false }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct AppRule { pub process_name: String, pub preset_id: String }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum CloseBehavior { #[default] Tray, Quit }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode { #[default] System, Light, Dark }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "lowercase")]
pub enum UiLanguage { #[default] Zh, En }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct ScenePreset {
    pub id: String,
    pub name: String,
    pub audio_source: AudioSourceKind,
    pub asr_provider: AsrProviderKind,
    pub translation_provider: TranslationProviderKind,
    pub target_language: String,
    pub overlay_style: OverlayStylePreset,
    pub builtin: bool,
    pub glossary_profile_id: String,
    pub fallback_providers: Vec<TranslationProviderKind>,
    pub diarization_enabled: bool,
    pub llm_domain_preset: LlmDomainPreset,
    pub show_overlay: bool,
    pub snap_position: OverlaySnap,
    // 完整快照字段：None 表示不覆盖当前设置，保持旧预设兼容。
    pub audio_device_id: Option<String>,
    pub audio_mic_device_id: Option<String>,
    pub audio_process_names: Vec<String>,
    pub noise_suppression: Option<bool>,
    pub auto_gain: Option<bool>,
    pub echo_cancel: Option<bool>,
    pub silence_ms: Option<u32>,
    pub max_segment_ms: Option<u32>,
    pub source_language: Option<String>,
    pub asr_model_path: Option<String>,
    pub asr_use_gpu: Option<bool>,
    pub sherpa_model_dir: Option<String>,
    pub overlay_font_size: Option<u32>,
    pub overlay_opacity: Option<f32>,
    pub overlay_show_original: Option<bool>,
    pub overlay_show_translation: Option<bool>,
    pub overlay_font_family: Option<String>,
}
impl Default for ScenePreset {
    fn default() -> Self {
        Self {
            id: String::new(), name: String::new(), audio_source: AudioSourceKind::Loopback, asr_provider: AsrProviderKind::WhisperLocal, translation_provider: TranslationProviderKind::Google, target_language: "zh-CN".into(), overlay_style: OverlayStylePreset::Classic, builtin: false, glossary_profile_id: String::new(), fallback_providers: Vec::new(), diarization_enabled: false, llm_domain_preset: LlmDomainPreset::General, show_overlay: true, snap_position: OverlaySnap::None,
            audio_device_id: None, audio_mic_device_id: None, audio_process_names: Vec::new(), noise_suppression: None, auto_gain: None, echo_cancel: None, silence_ms: None, max_segment_ms: None,
            source_language: None, asr_model_path: None, asr_use_gpu: None, sherpa_model_dir: None,
            overlay_font_size: None, overlay_opacity: None, overlay_show_original: None, overlay_show_translation: None, overlay_font_family: None,
        }
    }
}
pub fn default_presets() -> Vec<ScenePreset> {
    vec![
        ScenePreset { id: "video".into(), name: "看视频".into(), audio_source: AudioSourceKind::Loopback, asr_provider: AsrProviderKind::WhisperLocal, translation_provider: TranslationProviderKind::Google, target_language: "zh-CN".into(), overlay_style: OverlayStylePreset::Classic, builtin: true, ..ScenePreset::default() },
        ScenePreset { id: "meeting".into(), name: "会议".into(), audio_source: AudioSourceKind::Mix, asr_provider: AsrProviderKind::WhisperLocal, translation_provider: TranslationProviderKind::Google, target_language: "zh-CN".into(), overlay_style: OverlayStylePreset::Classic, builtin: true, diarization_enabled: true, ..ScenePreset::default() },
        ScenePreset { id: "gaming".into(), name: "游戏".into(), audio_source: AudioSourceKind::Loopback, asr_provider: AsrProviderKind::WhisperLocal, translation_provider: TranslationProviderKind::Google, target_language: "zh-CN".into(), overlay_style: OverlayStylePreset::Minimal, builtin: true, ..ScenePreset::default() },
    ]
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct HistorySettings { pub enabled: bool, pub retention_days: u32, pub retention_max_sessions: u32, pub encrypt: bool, pub keep_audio: bool }
impl Default for HistorySettings {
    fn default() -> Self {
        Self { enabled: true, retention_days: 0, retention_max_sessions: 0, encrypt: false, keep_audio: false }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct ShortcutSettings {
    pub toggle_session: String,
    pub toggle_overlay: String,
    pub toggle_click_through: String,
    pub toggle_original: String,
    pub toggle_pause: String,
    pub toggle_mic_mute: String,
    pub toggle_translation: String,
    pub switch_target_language: String,
    pub cycle_preset: String,
}
impl Default for ShortcutSettings {
    fn default() -> Self {
        Self { toggle_session: "Ctrl+Shift+Space".into(), toggle_overlay: "Ctrl+Shift+H".into(), toggle_click_through: "Ctrl+Shift+L".into(), toggle_original: "Ctrl+Shift+O".into(), toggle_pause: "Ctrl+Shift+P".into(), toggle_mic_mute: "Ctrl+Shift+M".into(), toggle_translation: "Ctrl+Shift+T".into(), switch_target_language: "Ctrl+Shift+G".into(), cycle_preset: String::new() }
    }
}
impl ShortcutSettings {
    pub fn bindings(&self) -> [(&'static str, &'static str, &str); 9] {
        [
            ("toggleSession", "开始/停止翻译", &self.toggle_session),
            ("togglePause", "暂停/继续翻译", &self.toggle_pause),
            ("toggleOverlay", "显示/隐藏悬浮字幕窗", &self.toggle_overlay),
            ("toggleOriginal", "显示/隐藏原文", &self.toggle_original),
            ("toggleClickThrough", "切换点击穿透", &self.toggle_click_through),
            ("toggleMicMute", "麦克风静音/取消静音", &self.toggle_mic_mute),
            ("toggleTranslation", "显示/隐藏译文", &self.toggle_translation),
            ("switchTargetLanguage", "切换目标语言", &self.switch_target_language),
            ("cyclePreset", "切换场景预设", &self.cycle_preset),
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
    fn defaults_match_contract() {
        let s = Settings::default();
        assert_eq!(s.audio.source, AudioSourceKind::Loopback);
        assert_eq!((s.audio.silence_ms, s.audio.min_speech_ms, s.audio.max_segment_ms), (450, 600, 6000));
        assert!((s.audio.threshold - 0.012).abs() < 1e-6);
        assert!(s.audio.auto_reconnect);
        assert_eq!(s.audio.queue_capacity, 8);
        assert!((s.audio.mic_gain - 1.0).abs() < 1e-6);
        assert_eq!(s.asr.provider, AsrProviderKind::WhisperLocal);
        assert_eq!(s.asr.sherpa.model_dir, "~/.shio/models/sherpa/streaming-zipformer-bilingual-zh-en");
        assert_eq!(s.asr.sherpa.num_threads, 4);
        assert_eq!(s.asr.diarization.embedding_model_id, "3dspeaker-embedding");
        assert_eq!(s.asr.diarization.max_speakers, 4);
        assert!(!s.asr.diarization.enabled);
        assert_eq!(s.translation.provider, TranslationProviderKind::Google);
        assert_eq!((s.translation.source_language.as_str(), s.translation.target_language.as_str()), ("auto", "zh-CN"));
        assert_eq!(s.translation.secondary_target_language, "en");
        assert!(!s.translation.bidirectional);
        assert!(s.translation.cache_enabled);
        assert!(!s.translation.glossary_check);
        assert_eq!(s.translation.retry_max_attempts, 3);
        assert_eq!(s.translation.retry_base_delay_ms, 500);
        assert!(s.translation.fallback_providers.is_empty());
        assert!(s.translation.glossary_profiles.is_empty());
        assert_eq!(s.proxy.mode, ProxyMode::Auto);
        assert_eq!(s.general.theme, ThemeMode::System);
        assert_eq!((s.general.main_window_width, s.general.main_window_height), (980, 680));
        assert_eq!(s.general.language, UiLanguage::Zh);
        assert!(s.general.notify_on_error);
        assert_eq!(s.general.presets.len(), 3);
        assert!(s.general.presets.iter().all(|p| p.builtin));
        assert_eq!(s.general.shortcuts.toggle_mic_mute, "Ctrl+Shift+M");
        assert_eq!(s.general.shortcuts.toggle_translation, "Ctrl+Shift+T");
        assert_eq!(s.general.shortcuts.switch_target_language, "Ctrl+Shift+G");
        assert_eq!(s.general.shortcuts.cycle_preset, "");
        assert!(s.history.enabled);
        assert_eq!((s.history.retention_days, s.history.retention_max_sessions), (0, 0));
        assert!(!s.history.encrypt);
        assert!(!s.history.keep_audio);
        assert_eq!(s.overlay.style_preset, OverlayStylePreset::Classic);
        assert!(s.overlay.show_translation);
        assert!(s.overlay.speaker_labels);
        assert!(s.overlay.per_monitor_positions.is_empty());
        assert!(s.validate().is_ok());
    }

    #[test]
    fn roundtrip_uses_camel_case_and_missing_fields_default() {
        let mut s = Settings::default();
        s.translation.bidirectional = true;
        s.history.retention_days = 30;
        s.overlay.style_preset = OverlayStylePreset::HighContrast;
        s.overlay.per_monitor_positions.insert("DISPLAY1".into(), OverlayPosition { x: 12, y: 34 });
        let json = serde_json::to_string(&s).unwrap();
        for expected in [
            "\"maxSegmentMs\":6000",
            "\"queueCapacity\":8",
            "\"micGain\":1.0",
            "\"retryMaxAttempts\":3",
            "\"secondaryTargetLanguage\":\"en\"",
            "\"bidirectional\":true",
            "\"retentionDays\":30",
            "\"stylePreset\":\"high-contrast\"",
            "\"perMonitorPositions\":{\"DISPLAY1\":{\"x\":12,\"y\":34}}",
            "\"provider\":\"whisper_local\"",
        ] {
            assert!(json.contains(expected), "JSON 缺少 {expected}：{json}");
        }
        assert_eq!(serde_json::from_str::<Settings>(&json).unwrap(), s);
        assert_eq!(serde_json::from_str::<Settings>("{}").unwrap(), Settings::default());
    }

    #[test]
    fn legacy_settings_json_loads_new_fields_as_defaults() {
        let legacy = r#"{
            "audio": {"source": "microphone", "silenceMs": 500},
            "asr": {"local": {"modelPath": "C:/models/base.bin"}},
            "translation": {"targetLanguage": "en", "provider": "deepl"},
            "overlay": {"opacity": 0.5, "showOriginal": false},
            "general": {"theme": "dark"}
        }"#;
        let parsed: Settings = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.audio.source, AudioSourceKind::Microphone);
        assert_eq!(parsed.audio.silence_ms, 500);
        assert_eq!(parsed.audio.queue_capacity, 8);
        assert!(parsed.audio.auto_reconnect);
        assert_eq!(parsed.asr.local.model_path, "C:/models/base.bin");
        assert_eq!(parsed.asr.sherpa, SherpaConfig::default());
        assert_eq!(parsed.asr.diarization, DiarizationSettings::default());
        assert_eq!(parsed.translation.provider, TranslationProviderKind::DeepL);
        assert_eq!(parsed.translation.target_language, "en");
        assert_eq!(parsed.translation.secondary_target_language, "en");
        assert_eq!(parsed.translation.retry_max_attempts, 3);
        assert!(parsed.translation.cache_enabled);
        assert_eq!(parsed.overlay.opacity, 0.5);
        assert!(!parsed.overlay.show_original);
        assert_eq!(parsed.overlay.style_preset, OverlayStylePreset::Classic);
        assert!(parsed.overlay.show_translation);
        assert_eq!(parsed.general.theme, ThemeMode::Dark);
        assert_eq!(parsed.general.shortcuts, ShortcutSettings::default());
        assert_eq!(parsed.general.language, UiLanguage::Zh);
        assert_eq!(parsed.history, HistorySettings::default());
        assert!(parsed.validate().is_ok());
    }

    #[test]
    fn validates_overlay_and_window_ranges() {
        let mut s = Settings::default();
        for (opacity, ok) in [(0.19, false), (0.2, true), (1.0, true), (1.01, false)] {
            s.overlay.opacity = opacity;
            assert_eq!(s.validate().is_ok(), ok, "opacity={opacity}");
        }
        s.overlay.opacity = 0.86;
        s.overlay.font_size = 13;
        assert_invalid(&s, "悬浮窗字号");
        s.overlay.font_size = 22;
        s.overlay.max_lines = 0;
        assert_invalid(&s, "悬浮窗最大行数");
        s.overlay.max_lines = 9;
        assert_invalid(&s, "悬浮窗最大行数");
        s.overlay.max_lines = 3;
        s.overlay.width = 319;
        assert_invalid(&s, "悬浮窗宽度");
        s.overlay.width = 760;
        s.overlay.height = 1201;
        assert_invalid(&s, "悬浮窗高度");
        s.overlay.height = 260;
        s.overlay.background_color = "#12345".into();
        assert_invalid(&s, "悬浮窗背景颜色");
        s.overlay.background_color = "123456".into();
        assert_invalid(&s, "悬浮窗背景颜色");
        s.overlay.background_color = "#aAbBcC".into();
        s.overlay.text_color = "#12345g".into();
        assert_invalid(&s, "悬浮窗文字颜色");
        s.overlay.text_color = "".into();
        assert!(s.validate().is_ok());

        s.general.main_window_width = 719;
        assert_invalid(&s, "主窗口宽度");
        s.general.main_window_width = 2400;
        s.general.main_window_height = 479;
        assert_invalid(&s, "主窗口高度");
        s.general.main_window_height = 1600;
        assert!(s.validate().is_ok());
    }

    #[test]
    fn validates_audio_ranges_and_bounds() {
        let mut s = Settings::default();
        s.audio.max_segment_ms = 500;
        assert_invalid(&s, "最长分段时长");
        s.audio.max_segment_ms = 15001;
        assert_invalid(&s, "最长分段时长");
        s.audio.max_segment_ms = 6000;
        for (value, needle) in [
            (1.0, "分段队列容量"),
            (33.0, "分段队列容量"),
            (-0.01, "麦克风增益"),
            (2.01, "麦克风增益"),
            (0.0009, "语音检测阈值"),
            (0.21, "语音检测阈值"),
        ] {
            let mut bad = s.clone();
            if needle == "分段队列容量" {
                bad.audio.queue_capacity = value as u32;
            } else if needle == "麦克风增益" {
                bad.audio.mic_gain = value as f32;
            } else {
                bad.audio.threshold = value as f32;
            }
            assert_invalid(&bad, needle);
        }
        s.audio.queue_capacity = 2;
        s.audio.mic_gain = 0.0;
        assert!(s.validate().is_ok());
        s.audio.queue_capacity = 32;
        s.audio.mic_gain = 2.0;
        assert!(s.validate().is_ok());
        s.audio.silence_ms = 149;
        assert_invalid(&s, "静音结束时长");
        s.audio.silence_ms = 450;
        s.audio.min_speech_ms = 99;
        assert_invalid(&s, "最短语音时长");
    }

    #[test]
    fn validates_languages_and_bidirectional_pairing() {
        let mut s = Settings::default();
        s.translation.target_language = "xx-YY".into();
        assert_invalid(&s, "不支持的目标语言");
        s.translation.target_language = "auto".into();
        assert_invalid(&s, "不支持的目标语言");
        s.translation.target_language = "zh-CN".into();
        s.translation.source_language = "nope".into();
        assert_invalid(&s, "不支持的源语言");
        s.translation.source_language = "auto".into();
        s.translation.secondary_target_language = "auto".into();
        assert_invalid(&s, "不支持的次要目标语言");
        s.translation.secondary_target_language = "ja".into();
        s.translation.bidirectional = true;
        assert!(s.validate().is_ok());
        s.translation.secondary_target_language = "zh-CN".into();
        assert_invalid(&s, "两个目标语言不能相同");
        s.translation.bidirectional = false;
        assert!(s.validate().is_ok(), "关闭双向翻译时允许次要语言与主语言相同");
    }

    #[test]
    fn validates_retry_history_glossary_and_sherpa_ranges() {
        let mut s = Settings::default();
        s.translation.retry_max_attempts = 0;
        assert_invalid(&s, "翻译重试次数");
        s.translation.retry_max_attempts = 6;
        assert_invalid(&s, "翻译重试次数");
        s.translation.retry_max_attempts = 5;
        s.translation.retry_base_delay_ms = 99;
        assert_invalid(&s, "重试基础间隔");
        s.translation.retry_base_delay_ms = 5001;
        assert_invalid(&s, "重试基础间隔");
        s.translation.retry_base_delay_ms = 100;
        s.history.retention_days = 3651;
        assert_invalid(&s, "历史保留天数");
        s.history.retention_days = 0;
        s.history.retention_max_sessions = 100_001;
        assert_invalid(&s, "历史保留会话数");
        s.history.retention_max_sessions = 100_000;
        s.asr.sherpa.num_threads = 0;
        assert_invalid(&s, "Sherpa 线程数");
        s.asr.sherpa.num_threads = 16;
        s.asr.diarization.max_speakers = 9;
        assert_invalid(&s, "最大说话人数");
        s.asr.diarization.max_speakers = 8;
        assert!(s.validate().is_ok());

        s.translation.glossary = "术".repeat(MAX_GLOSSARY_CHARS);
        assert!(s.validate().is_ok());
        s.translation.glossary = "术".repeat(MAX_GLOSSARY_CHARS + 1);
        assert_invalid(&s, "术语表不能超过");
        s.translation.glossary.clear();
        s.translation.glossary_profiles = vec![
            GlossaryProfile { id: "a".into(), name: "短".into(), content: "a=>b".into() },
            GlossaryProfile { id: "b".into(), name: "超长术语表".into(), content: "术".repeat(MAX_GLOSSARY_CHARS + 1) },
        ];
        assert_invalid(&s, "超长术语表");
        s.translation.glossary_profiles.pop();
        assert!(s.validate().is_ok());
    }

    #[test]
    fn validates_service_base_urls() {
        for (bad, needle) in [
            ("", "不能为空"),
            ("   ", "不能为空"),
            ("api.openai.com/v1", "http:// 或 https://"),
            ("ftp://example.com/v1", "仅支持 http 或 https"),
            ("https://", "缺少有效主机名"),
            ("https://:8080/v1", "缺少有效主机名"),
            ("https://bad host/v1", "缺少有效主机名"),
        ] {
            let mut s = Settings::default();
            s.asr.openai.base_url = bad.into();
            assert_invalid(&s, needle);
            let mut s = Settings::default();
            s.translation.llm.base_url = bad.into();
            assert_invalid(&s, needle);
            let mut s = Settings::default();
            s.translation.libretranslate.base_url = bad.into();
            assert_invalid(&s, needle);
        }
        for good in ["http://localhost:11434/v1", "https://user:pass@example.com:8443/v1?x=1"] {
            let mut s = Settings::default();
            s.asr.openai.base_url = good.into();
            s.translation.llm.base_url = good.into();
            s.translation.libretranslate.base_url = good.into();
            assert!(s.validate().is_ok(), "应接受 {good}");
        }
    }

    #[test]
    fn validates_custom_proxy_urls() {
        let proxy = |url: &str| ProxySettings { mode: ProxyMode::Custom, url: url.into() };
        for (bad, needle) in [
            ("127.0.0.1:7890", "需要包含协议"),
            ("ftp://127.0.0.1:7890", "仅支持 http、https、socks4、socks5"),
            ("http://:7890", "缺少主机名"),
            ("http://user@:7890", "缺少主机名"),
            ("http://127.0.0.1:0", "端口无效"),
            ("http://127.0.0.1:70000", "端口无效"),
            ("http://127.0.0.1:abc", "端口无效"),
            ("http://[::1", "IPv6"),
            ("http://[::1]x", "格式无效"),
        ] {
            match proxy(bad).validate() {
                Err(AppError::Validation(message)) => assert!(message.contains(needle), "{bad} → {message}"),
                other => panic!("应拒绝代理地址 {bad}：{other:?}"),
            }
        }
        for good in ["", "http://127.0.0.1:7890", "https://user:pass@proxy.local:8443/path", "socks5h://127.0.0.1:1080", "socks4://proxy", "http://[::1]:8080"] {
            assert!(proxy(good).validate().is_ok(), "应接受代理地址 {good}");
        }
        assert!(ProxySettings { mode: ProxyMode::Auto, url: "bad".into() }.validate().is_ok());
        assert!(ProxySettings { mode: ProxyMode::Off, url: "bad".into() }.validate().is_ok());
    }

    #[test]
    fn shortcut_validation_requires_modifier_key_and_unique_bindings() {
        let mut s = Settings::default();
        assert_eq!(s.general.shortcuts.bindings().len(), 9);
        assert!(s.general.shortcuts.bindings().iter().any(|(action, _, _)| *action == "toggleMicMute"));
        for bad in ["Space", "Ctrl+Shift", "Hyper+H", "Ctrl+", "Ctrl+Hyper+H"] {
            let mut next = s.clone();
            next.general.shortcuts.toggle_session = bad.into();
            assert_invalid(&next, "「开始/停止翻译」");
        }
        for good in ["Ctrl+Shift+Space", "Control+Alt+X", "alt+F1", "Super+K", "CmdOrCtrl+Z", "CommandOrControl+Z", "Command+K", "   "] {
            s.general.shortcuts.toggle_session = good.into();
            assert!(s.validate().is_ok(), "应接受合法快捷键：{good}");
        }
        s.general.shortcuts.toggle_session = "Ctrl+Shift+Space".into();
        s.general.shortcuts.toggle_pause = "ctrl+shift+space".into();
        assert_invalid(&s, "快捷键冲突");
        s.general.shortcuts.toggle_pause = "Shift+Control+Space".into();
        assert_invalid(&s, "快捷键冲突");
        s.general.shortcuts.toggle_pause = "Ctrl+Shift+P".into();
        assert!(s.validate().is_ok());
    }

    #[test]
    fn canonical_accelerator_normalizes_order_and_aliases() {
        assert_eq!(canonical_accelerator("Shift+Ctrl+Space").unwrap(), "ctrl+shift+space");
        assert_eq!(canonical_accelerator("CommandOrControl+Alt+X").unwrap(), "alt+cmdorctrl+x");
        assert_eq!(canonical_accelerator("Cmd+K").unwrap(), "cmd+k");
        assert_eq!(canonical_accelerator("Control+Shift+P").unwrap(), "ctrl+shift+p");
        assert!(canonical_accelerator("Space").is_err());
        assert!(canonical_accelerator("Ctrl+Shift").is_err());
        assert!(canonical_accelerator("Ctrl++A").is_err());
        assert!(canonical_accelerator("Ctrl+").is_err());
    }
}
