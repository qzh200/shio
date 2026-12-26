// 与 Rust 后端 serde(camelCase) 一一对齐的共享类型。

export type AudioSourceKind = "loopback" | "microphone";
export type AsrProviderKind = "whisper_local" | "openai";
export type TranslationProviderKind =
  | "google"
  | "deepl"
  | "microsoft"
  | "llm"
  | "libretranslate";
export type ThemeMode = "system" | "light" | "dark";

export interface AudioSettings {
  source: AudioSourceKind;
  deviceId: string | null;
  silenceMs: number;
  minSpeechMs: number;
  maxSegmentMs: number;
  threshold: number;
}

export interface OpenAiAsrConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface LocalWhisperConfig {
  modelPath: string;
}

export interface AsrSettings {
  provider: AsrProviderKind;
  openai: OpenAiAsrConfig;
  local: LocalWhisperConfig;
}

export interface DeepLConfig {
  apiKey: string;
  pro: boolean;
}

export interface MicrosoftConfig {
  apiKey: string;
  region: string;
}

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface LibreTranslateConfig {
  baseUrl: string;
  apiKey: string;
}

export interface TranslationSettings {
  provider: TranslationProviderKind;
  sourceLanguage: string;
  targetLanguage: string;
  deepl: DeepLConfig;
  microsoft: MicrosoftConfig;
  llm: LlmConfig;
  libretranslate: LibreTranslateConfig;
}

export interface OverlaySettings {
  opacity: number;
  fontSize: number;
  showOriginal: boolean;
  maxLines: number;
  width: number;
  height: number;
  x: number;
  y: number;
  clickThrough: boolean;
  locked: boolean;
}

export interface GeneralSettings {
  theme: ThemeMode;
}

export interface Settings {
  audio: AudioSettings;
  asr: AsrSettings;
  translation: TranslationSettings;
  overlay: OverlaySettings;
  general: GeneralSettings;
}

export interface SubtitleSegment {
  id: number;
  sessionId: number;
  tsMs: number;
  original: string;
  /** 翻译失败时为 `null`（界面需保留原文并显示失败徽标）。 */
  translated: string | null;
  detectedLang: string | null;
  durationMs: number;
  latencyMs: number;
}

export interface SessionSummary {
  id: number;
  startedAt: string;
  endedAt: string | null;
  sourceLang: string;
  targetLang: string;
  segmentCount: number;
  preview: string | null;
}

export type PipelinePhase = "idle" | "listening" | "recognizing" | "translating" | "error";

export interface PipelineState {
  running: boolean;
  sessionId: number | null;
  phase: PipelinePhase;
  error: string | null;
}

export interface AudioDeviceInfo {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface WhisperModelStatus {
  id: string;
  label: string;
  path: string;
  downloaded: boolean;
  sizeBytes: number;
}

/** `test_asr` 返回（Rust `AsrTestOutput`）。 */
export interface AsrOutput {
  text: string;
  detectedLanguage: string | null;
}

/** `test_translation` 返回（Rust `TranslationTestOutput`）。 */
export interface TranslateOutput {
  text: string;
  detectedSource: string | null;
}

export interface PipelineErrorPayload {
  phase: string;
  message: string;
}

export interface AudioLevelPayload {
  rms: number;
}

export interface ModelDownloadPayload {
  name: string;
  downloaded: number;
  total: number;
  done: boolean;
}

export interface AppInfo {
  version: string;
  dataDir: string;
}

/** Rust `AppError` 序列化形状。 */
export interface AppErrorPayload {
  kind: string;
  message: string;
}
