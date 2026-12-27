// 前端专用类型：Rust 侧没有对应结构（部分补丁与自定义序列化错误负载）。
import type {
  AsrProviderKind, AudioSettings, CloseBehavior, CustomConfig, DeepLConfig, HistorySettings, LlmConfig,
  LocalWhisperConfig, OpenAiAsrConfig, OverlaySettings, ProxySettings, SherpaConfig, ShortcutSettings, ThemeMode, TranslationProviderKind, UiLanguage,
} from "./generated";
/** `AppError` 自定义 Serialize 的负载形状（`{ kind, code, message }`）。 */
export interface AppErrorPayload { kind: string; code: string; message: string }
/** 悬浮窗最终解析出的对比度（高对比样式预设生效时为 `high`）。 */
export type OverlayContrast = "normal" | "high";
/** `patch_settings` 的字段级补丁：各分区可选，嵌套对象用 `Partial` 允许只传改动字段。 */
export interface SettingsPatch {
  audio?: Partial<AudioSettings>;
  asr?: { provider?: AsrProviderKind; openai?: Partial<OpenAiAsrConfig>; local?: Partial<LocalWhisperConfig>; sherpa?: Partial<SherpaConfig> };
  translation?: {
    provider?: TranslationProviderKind; sourceLanguage?: string; targetLanguage?: string;
    deepl?: Partial<DeepLConfig>; llm?: Partial<LlmConfig>; custom?: Partial<CustomConfig>; fallbackProviders?: TranslationProviderKind[];
    retryMaxAttempts?: number; retryBaseDelayMs?: number; cacheEnabled?: boolean; bidirectional?: boolean;
    secondaryTargetLanguage?: string; enabled?: boolean; extraTargetLanguages?: string[]; speculativeTranslation?: boolean; memoryEnabled?: boolean;
  };
  proxy?: Partial<ProxySettings>;
  overlay?: Partial<OverlaySettings>;
  general?: {
    theme?: ThemeMode; shortcuts?: Partial<ShortcutSettings>; closeBehavior?: CloseBehavior; launchAtLogin?: boolean; mainWindowWidth?: number; mainWindowHeight?: number;
    onboarded?: boolean; trayHintShown?: boolean; language?: UiLanguage; notifyOnError?: boolean; diagnosticsIncludeContent?: boolean;
  };
  history?: Partial<HistorySettings>;
}
