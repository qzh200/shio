// 前端专用类型：Rust 侧没有对应结构（部分补丁与自定义序列化错误负载）。
import type {
  AppRule,
  AsrProviderKind,
  AudioSettings,
  AzureConfig,
  BaiduConfig,
  CloseBehavior,
  CustomConfig,
  DeepLConfig,
  DiarizationSettings,
  GlossaryProfile,
  HistorySettings,
  LibreTranslateConfig,
  LlmConfig,
  LocalWhisperConfig,
  MicrosoftConfig,
  OpenAiAsrConfig,
  OverlaySettings,
  ProxySettings,
  ScenePreset,
  SherpaConfig,
  ShortcutSettings,
  SyncSettings,
  TencentConfig,
  ThemeMode,
  TranslationProviderKind,
  UiLanguage,
  VolcengineConfig,
  YoudaoConfig,
} from "./generated";

/** `AppError` 自定义 Serialize 的负载形状（`{ kind, code, message }`）。 */
export interface AppErrorPayload { kind: string; code: string; message: string }

/** `patch_settings` 的字段级补丁：各分区可选，嵌套对象用 `Partial` 允许只传改动字段。 */
export interface SettingsPatch {
  audio?: Partial<AudioSettings>;
  asr?: { provider?: AsrProviderKind; openai?: Partial<OpenAiAsrConfig>; local?: Partial<LocalWhisperConfig>; sherpa?: Partial<SherpaConfig>; diarization?: Partial<DiarizationSettings> };
  translation?: {
    provider?: TranslationProviderKind; sourceLanguage?: string; targetLanguage?: string; glossary?: string;
    deepl?: Partial<DeepLConfig>; microsoft?: Partial<MicrosoftConfig>; llm?: Partial<LlmConfig>; libretranslate?: Partial<LibreTranslateConfig>;
    baidu?: Partial<BaiduConfig>; youdao?: Partial<YoudaoConfig>; tencent?: Partial<TencentConfig>; azure?: Partial<AzureConfig>; volcengine?: Partial<VolcengineConfig>; custom?: Partial<CustomConfig>;
    fallbackProviders?: TranslationProviderKind[]; retryMaxAttempts?: number; retryBaseDelayMs?: number;
    cacheEnabled?: boolean; glossaryCheck?: boolean; glossaryProfiles?: GlossaryProfile[];
    bidirectional?: boolean; secondaryTargetLanguage?: string;
    enabled?: boolean; extraTargetLanguages?: string[]; speculativeTranslation?: boolean; memoryEnabled?: boolean; speakerLanguages?: Record<string, string>;
  };
  proxy?: Partial<ProxySettings>;
  overlay?: Partial<OverlaySettings>;
  general?: {
    theme?: ThemeMode; shortcuts?: Partial<ShortcutSettings>; closeBehavior?: CloseBehavior; launchAtLogin?: boolean;
    mainWindowWidth?: number; mainWindowHeight?: number; onboarded?: boolean; trayHintShown?: boolean;
    language?: UiLanguage; notifyOnError?: boolean; presets?: ScenePreset[];
    autoSwitchPresets?: boolean; appRules?: AppRule[]; autoSummary?: boolean; diagnosticsIncludeContent?: boolean;
  };
  history?: Partial<HistorySettings>;
  sync?: Partial<SyncSettings>;
}
