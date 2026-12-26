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
export type CloseBehavior = "tray" | "quit";
export type OverlayContrast = "normal" | "high";
export type OverlayPreset = "top-center" | "bottom-center" | "top-right";
export type ModelDownloadSource = "official" | "mirror";

/** 全局快捷键绑定；空字符串表示未绑定。 */
export interface ShortcutSettings {
  toggleSession: string;
  toggleOverlay: string;
  toggleClickThrough: string;
  toggleOriginal: string;
  togglePause: string;
}

/** 单个全局快捷键的注册结果（系统占用等失败原因在 `error` 中）。 */
export interface ShortcutRegistration {
  action: string;
  accelerator: string;
  registered: boolean;
  error: string | null;
}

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
  downloadSource: ModelDownloadSource;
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
  /** 术语表：每行一条 `原文 = 译文`，供 LLM 翻译与语音识别提示使用。 */
  glossary: string;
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
  contrast: OverlayContrast;
}

export interface GeneralSettings {
  theme: ThemeMode;
  shortcuts: ShortcutSettings;
  closeBehavior: CloseBehavior;
  launchAtLogin: boolean;
  /** 主窗口逻辑宽度（720–2400）。 */
  mainWindowWidth: number;
  /** 主窗口逻辑高度（480–1600）。 */
  mainWindowHeight: number;
  /** 首次使用引导是否已完成。 */
  onboarded: boolean;
  /** 是否已提示过「关闭到托盘」。 */
  trayHintShown: boolean;
}

export interface Settings {
  audio: AudioSettings;
  asr: AsrSettings;
  translation: TranslationSettings;
  overlay: OverlaySettings;
  general: GeneralSettings;
}

/** 局部设置补丁：仅包含需要修改的字段；`patch_settings` 在后端深度合并。 */
export interface SettingsPatch {
  audio?: Partial<AudioSettings>;
  asr?: {
    provider?: AsrProviderKind;
    openai?: Partial<OpenAiAsrConfig>;
    local?: Partial<LocalWhisperConfig>;
  };
  translation?: {
    provider?: TranslationProviderKind;
    sourceLanguage?: string;
    targetLanguage?: string;
    glossary?: string;
    deepl?: Partial<DeepLConfig>;
    microsoft?: Partial<MicrosoftConfig>;
    llm?: Partial<LlmConfig>;
    libretranslate?: Partial<LibreTranslateConfig>;
  };
  overlay?: Partial<OverlaySettings>;
  general?: {
    theme?: ThemeMode;
    shortcuts?: Partial<ShortcutSettings>;
    closeBehavior?: CloseBehavior;
    launchAtLogin?: boolean;
    mainWindowWidth?: number;
    mainWindowHeight?: number;
    onboarded?: boolean;
    trayHintShown?: boolean;
  };
}

/** 各服务商 API Key 是否已在系统凭据库配置（明文永不回传前端）。 */
export interface SecretStatus {
  asrOpenai: boolean;
  translationDeepl: boolean;
  translationMicrosoft: boolean;
  translationLlm: boolean;
  translationLibretranslate: boolean;
}

export type ApiKeyField = keyof SecretStatus;

/** 可分节恢复默认的设置分区。 */
export type SettingsResetSection =
  | "audio"
  | "asr"
  | "translation"
  | "overlay"
  | "appearance"
  | "shortcuts";

/** 数据目录占用与历史库统计（「关于与数据」分区）。 */
export interface DataStats {
  dbSizeBytes: number;
  modelSizeBytes: number;
  modelsDownloaded: number;
  sessionCount: number;
  segmentCount: number;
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
  /** 用户重命名的会话标题；未命名时为 null。 */
  title: string | null;
  favorite: boolean;
  segmentCount: number;
  preview: string | null;
}

/** 语音识别已完成、翻译尚未返回的临时字幕（`subtitle-interim` 事件）。 */
export interface InterimSubtitle {
  sessionId: number;
  interimId: number;
  tsMs: number;
  original: string;
  detectedLang: string | null;
  durationMs: number;
}

/** 单个引擎（识别或翻译）的就绪状态。 */
export interface ReadinessItem {
  ready: boolean;
  detail: string;
}

/** 「现在能不能开始翻译」的后端评估结果。 */
export interface EngineReadiness {
  asr: ReadinessItem;
  translation: ReadinessItem;
  issues: string[];
}

/** 历史全文搜索结果：命中的会话与其中命中的字幕段。 */
export interface SessionSearchResult {
  session: SessionSummary;
  matches: SubtitleSegment[];
  matchCount: number;
}

export type ExportFormat = "md" | "srt" | "vtt";

export type PipelinePhase =
  | "idle"
  | "listening"
  | "paused"
  | "recognizing"
  | "translating"
  | "error";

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
  /** 是否为当前本地 Whisper 设置指向的模型。 */
  active: boolean;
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

/** 可用更新信息（`check_update` 返回）。 */
export interface UpdateInfo {
  version: string;
  currentVersion: string;
  date: string | null;
  body: string | null;
}

/** 更新包下载进度（`update-progress` 事件）。 */
export interface UpdateProgressPayload {
  downloaded: number;
  total: number;
}

/** Rust `AppError` 序列化形状。 */
export interface AppErrorPayload {
  kind: string;
  message: string;
}
