export type AudioSourceKind = "loopback" | "microphone";
export type AsrProviderKind = "whisper_local" | "openai";
export type TranslationProviderKind = "google" | "deepl" | "microsoft" | "llm" | "libretranslate";
export type ThemeMode = "system" | "light" | "dark";
export type CloseBehavior = "tray" | "quit";
export type OverlayContrast = "normal" | "high";
export type OverlayPreset = "top-center" | "bottom-center" | "top-right";
export type ModelDownloadSource = "official" | "mirror";
export type ProxyMode = "auto" | "custom" | "off";
export type ExportFormat = "md" | "srt" | "vtt";
export type PipelinePhase = "idle" | "listening" | "paused" | "recognizing" | "translating" | "error";
export type SettingsResetSection = "audio" | "asr" | "translation" | "network" | "overlay" | "appearance" | "shortcuts";

export interface ShortcutSettings {
  toggleSession: string; toggleOverlay: string; toggleClickThrough: string; toggleOriginal: string; togglePause: string;
}
export interface ShortcutRegistration { action: string; accelerator: string; registered: boolean; error: string | null }
export interface AudioSettings {
  source: AudioSourceKind; deviceId: string | null; silenceMs: number; minSpeechMs: number; maxSegmentMs: number; threshold: number;
}
export interface OpenAiAsrConfig { baseUrl: string; apiKey: string; model: string }
export interface LocalWhisperConfig { modelPath: string; downloadSource: ModelDownloadSource }
export interface AsrSettings { provider: AsrProviderKind; openai: OpenAiAsrConfig; local: LocalWhisperConfig }
export interface DeepLConfig { apiKey: string; pro: boolean }
export interface MicrosoftConfig { apiKey: string; region: string }
export interface LlmConfig { baseUrl: string; apiKey: string; model: string }
export interface LibreTranslateConfig { baseUrl: string; apiKey: string }
export interface TranslationSettings {
  provider: TranslationProviderKind; sourceLanguage: string; targetLanguage: string; glossary: string;
  deepl: DeepLConfig; microsoft: MicrosoftConfig; llm: LlmConfig; libretranslate: LibreTranslateConfig;
}
export interface ProxySettings { mode: ProxyMode; url: string }
export interface OverlaySettings {
  opacity: number; fontSize: number; showOriginal: boolean; maxLines: number; width: number; height: number;
  x: number; y: number; clickThrough: boolean; locked: boolean; contrast: OverlayContrast;
  backgroundColor: string; textColor: string;
}
export interface GeneralSettings {
  theme: ThemeMode; shortcuts: ShortcutSettings; closeBehavior: CloseBehavior; launchAtLogin: boolean;
  mainWindowWidth: number; mainWindowHeight: number; onboarded: boolean; trayHintShown: boolean;
}
export interface Settings { audio: AudioSettings; asr: AsrSettings; translation: TranslationSettings; proxy: ProxySettings; overlay: OverlaySettings; general: GeneralSettings }
export interface SettingsPatch {
  audio?: Partial<AudioSettings>;
  asr?: { provider?: AsrProviderKind; openai?: Partial<OpenAiAsrConfig>; local?: Partial<LocalWhisperConfig> };
  translation?: {
    provider?: TranslationProviderKind; sourceLanguage?: string; targetLanguage?: string; glossary?: string;
    deepl?: Partial<DeepLConfig>; microsoft?: Partial<MicrosoftConfig>; llm?: Partial<LlmConfig>; libretranslate?: Partial<LibreTranslateConfig>;
  };
  proxy?: Partial<ProxySettings>;
  overlay?: Partial<OverlaySettings>;
  general?: {
    theme?: ThemeMode; shortcuts?: Partial<ShortcutSettings>; closeBehavior?: CloseBehavior; launchAtLogin?: boolean;
    mainWindowWidth?: number; mainWindowHeight?: number; onboarded?: boolean; trayHintShown?: boolean;
  };
}
export interface SecretStatus {
  asrOpenai: boolean; translationDeepl: boolean; translationMicrosoft: boolean; translationLlm: boolean; translationLibretranslate: boolean;
}
export type ApiKeyField = keyof SecretStatus;
export interface DataStats { dbSizeBytes: number; modelSizeBytes: number; modelsDownloaded: number; sessionCount: number; segmentCount: number }
export interface SubtitleSegment {
  id: number; sessionId: number; tsMs: number; original: string; translated: string | null;
  detectedLang: string | null; durationMs: number; latencyMs: number;
}
export interface SessionSummary {
  id: number; startedAt: string; endedAt: string | null; sourceLang: string; targetLang: string;
  title: string | null; favorite: boolean; segmentCount: number; preview: string | null;
}
export interface InterimSubtitle {
  sessionId: number; interimId: number; tsMs: number; original: string; detectedLang: string | null; durationMs: number;
}
export interface ReadinessItem { ready: boolean; detail: string }
export interface EngineReadiness { asr: ReadinessItem; translation: ReadinessItem; issues: string[] }
export interface SessionSearchResult { session: SessionSummary; matches: SubtitleSegment[]; matchCount: number }
export interface PipelineState { running: boolean; sessionId: number | null; phase: PipelinePhase; error: string | null }
export interface AudioDeviceInfo { id: string; name: string; isDefault: boolean }
export interface WhisperModelStatus { id: string; label: string; path: string; downloaded: boolean; sizeBytes: number; active: boolean }
export interface AsrOutput { text: string; detectedLanguage: string | null }
export interface TranslateOutput { text: string; detectedSource: string | null }
export interface PipelineErrorPayload { phase: string; message: string }
export interface AudioLevelPayload { rms: number }
export interface ModelDownloadPayload { name: string; downloaded: number; total: number; done: boolean }
export interface AppInfo { version: string; dataDir: string }
export interface UpdateInfo { version: string; currentVersion: string; date: string | null; body: string | null }
export interface UpdateProgressPayload { downloaded: number; total: number }
export interface AppErrorPayload { kind: string; message: string }
