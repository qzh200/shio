export type AudioSourceKind = "loopback" | "microphone" | "mix" | "process";
export type AsrProviderKind = "whisper_local" | "openai" | "sherpa";
export type TranslationProviderKind = "google" | "deepl" | "microsoft" | "llm" | "libretranslate";
export type ThemeMode = "system" | "light" | "dark";
export type CloseBehavior = "tray" | "quit";
export type UiLanguage = "zh" | "en";
export type OverlayContrast = "normal" | "high";
export type OverlayStylePreset = "classic" | "cinema" | "minimal" | "high-contrast" | "custom";
export type OverlayPreset = "top-center" | "bottom-center" | "top-right";
export type ModelDownloadSource = "official" | "mirror";
export type ProxyMode = "auto" | "custom" | "off";
export type ExportFormat = "md" | "srt" | "vtt";
export type PipelinePhase = "idle" | "listening" | "paused" | "recognizing" | "translating" | "error" | "reconnecting";
export type SettingsResetSection = "audio" | "asr" | "translation" | "network" | "overlay" | "appearance" | "shortcuts";
export type SpeechModelKind = "whisper" | "sherpa_streaming" | "speaker_embedding";

export interface ShortcutSettings {
  toggleSession: string; toggleOverlay: string; toggleClickThrough: string; toggleOriginal: string; togglePause: string;
  toggleMicMute: string; toggleTranslation: string; switchTargetLanguage: string; cyclePreset: string;
}
export interface ShortcutRegistration { action: string; accelerator: string; registered: boolean; error: string | null }
export interface AudioSettings {
  source: AudioSourceKind; deviceId: string | null; micDeviceId: string | null; processName: string | null;
  silenceMs: number; minSpeechMs: number; maxSegmentMs: number; threshold: number;
  autoReconnect: boolean; queueCapacity: number; micGain: number;
}
export interface OpenAiAsrConfig { baseUrl: string; apiKey: string; model: string }
export interface LocalWhisperConfig { modelPath: string; downloadSource: ModelDownloadSource; useGpu: boolean }
export interface SherpaConfig { modelDir: string; downloadSource: ModelDownloadSource; numThreads: number }
export interface DiarizationSettings { enabled: boolean; embeddingModelId: string; maxSpeakers: number }
export interface AsrSettings { provider: AsrProviderKind; openai: OpenAiAsrConfig; local: LocalWhisperConfig; sherpa: SherpaConfig; diarization: DiarizationSettings }
export interface DeepLConfig { apiKey: string; pro: boolean }
export interface MicrosoftConfig { apiKey: string; region: string }
export interface LlmConfig { baseUrl: string; apiKey: string; model: string }
export interface LibreTranslateConfig { baseUrl: string; apiKey: string }
export interface GlossaryProfile { id: string; name: string; content: string }
export interface TranslationSettings {
  provider: TranslationProviderKind; sourceLanguage: string; targetLanguage: string; glossary: string;
  deepl: DeepLConfig; microsoft: MicrosoftConfig; llm: LlmConfig; libretranslate: LibreTranslateConfig;
  fallbackProviders: TranslationProviderKind[]; retryMaxAttempts: number; retryBaseDelayMs: number;
  cacheEnabled: boolean; glossaryCheck: boolean; glossaryProfiles: GlossaryProfile[];
  bidirectional: boolean; secondaryTargetLanguage: string;
}
export interface ProxySettings { mode: ProxyMode; url: string }
export interface OverlayPosition { x: number; y: number }
export interface OverlaySettings {
  opacity: number; fontSize: number; showOriginal: boolean; maxLines: number; width: number; height: number;
  x: number; y: number; clickThrough: boolean; locked: boolean; contrast: OverlayContrast;
  backgroundColor: string; textColor: string; showTranslation: boolean; autoFont: boolean; fontFamily: string;
  stylePreset: OverlayStylePreset; highlightTerms: boolean; speakerLabels: boolean; directionLabels: boolean;
  perMonitorPositions: Record<string, OverlayPosition>;
}
export interface ScenePreset {
  id: string; name: string; audioSource: AudioSourceKind; asrProvider: AsrProviderKind;
  translationProvider: TranslationProviderKind; targetLanguage: string; overlayStyle: OverlayStylePreset; builtin: boolean;
}
export interface GeneralSettings {
  theme: ThemeMode; shortcuts: ShortcutSettings; closeBehavior: CloseBehavior; launchAtLogin: boolean;
  mainWindowWidth: number; mainWindowHeight: number; onboarded: boolean; trayHintShown: boolean;
  language: UiLanguage; notifyOnError: boolean; presets: ScenePreset[];
}
export interface HistorySettings { enabled: boolean; retentionDays: number; retentionMaxSessions: number; encrypt: boolean; keepAudio: boolean }
export interface Settings {
  audio: AudioSettings; asr: AsrSettings; translation: TranslationSettings; proxy: ProxySettings;
  overlay: OverlaySettings; general: GeneralSettings; history: HistorySettings;
}
export interface SettingsPatch {
  audio?: Partial<AudioSettings>;
  asr?: { provider?: AsrProviderKind; openai?: Partial<OpenAiAsrConfig>; local?: Partial<LocalWhisperConfig>; sherpa?: Partial<SherpaConfig>; diarization?: Partial<DiarizationSettings> };
  translation?: {
    provider?: TranslationProviderKind; sourceLanguage?: string; targetLanguage?: string; glossary?: string;
    deepl?: Partial<DeepLConfig>; microsoft?: Partial<MicrosoftConfig>; llm?: Partial<LlmConfig>; libretranslate?: Partial<LibreTranslateConfig>;
    fallbackProviders?: TranslationProviderKind[]; retryMaxAttempts?: number; retryBaseDelayMs?: number;
    cacheEnabled?: boolean; glossaryCheck?: boolean; glossaryProfiles?: GlossaryProfile[];
    bidirectional?: boolean; secondaryTargetLanguage?: string;
  };
  proxy?: Partial<ProxySettings>;
  overlay?: Partial<OverlaySettings>;
  general?: {
    theme?: ThemeMode; shortcuts?: Partial<ShortcutSettings>; closeBehavior?: CloseBehavior; launchAtLogin?: boolean;
    mainWindowWidth?: number; mainWindowHeight?: number; onboarded?: boolean; trayHintShown?: boolean;
    language?: UiLanguage; notifyOnError?: boolean; presets?: ScenePreset[];
  };
  history?: Partial<HistorySettings>;
}
export interface SecretStatus {
  asrOpenai: boolean; translationDeepl: boolean; translationMicrosoft: boolean; translationLlm: boolean; translationLibretranslate: boolean;
}
export type ApiKeyField = keyof SecretStatus;
export interface DataStats { dbSizeBytes: number; modelSizeBytes: number; modelsDownloaded: number; sessionCount: number; segmentCount: number }
export interface SubtitleSegment {
  id: number; sessionId: number; tsMs: number; original: string; translated: string | null;
  translatedSecondary: string | null; detectedLang: string | null; targetLang: string | null; speaker: string | null;
  durationMs: number; latencyMs: number;
}
export interface SessionSummary {
  id: number; startedAt: string; endedAt: string | null; sourceLang: string; targetLang: string;
  title: string | null; favorite: boolean; segmentCount: number; preview: string | null;
}
export interface SessionPage { items: SessionSummary[]; total: number }
export interface DailyUsage { date: string; sessions: number; segments: number; chars: number }
export interface UsageStats {
  totalSessions: number; totalSegments: number; totalChars: number; totalDurationMs: number;
  avgLatencyMs: number; p95LatencyMs: number; failedSegments: number; daily: DailyUsage[];
}
export interface SessionDiagnostics {
  sessionId: number; segmentCount: number; failedCount: number; avgLatencyMs: number; p50LatencyMs: number;
  p95LatencyMs: number; maxLatencyMs: number; durationMs: number; detectedLanguages: string[];
}
export interface RuntimeStatsSnapshot {
  droppedSegments: number; retryAttempts: number; cacheHits: number; cacheMisses: number;
  cacheEntries: number; reconnects: number; micMuted: boolean;
}
export interface InterimSubtitle {
  sessionId: number; interimId: number; tsMs: number; original: string; detectedLang: string | null; durationMs: number;
}
export interface ReadinessItem { ready: boolean; detail: string }
export interface EngineReadiness { asr: ReadinessItem; translation: ReadinessItem; issues: string[] }
export interface SessionSearchResult { session: SessionSummary; matches: SubtitleSegment[]; matchCount: number }
export interface PipelineState { running: boolean; sessionId: number | null; phase: PipelinePhase; error: string | null }
export interface AudioDeviceInfo { id: string; name: string; isDefault: boolean }
export interface AudioProcessInfo { pid: number; name: string; active: boolean }
export interface ModelFileSpec { fileName: string; urlName: string; sizeMb: number; sha256: string | null }
export interface SpeechModelSpec { id: string; kind: SpeechModelKind; label: string; sizeMb: number; files: ModelFileSpec[] }
export interface SpeechModelStatus { id: string; kind: SpeechModelKind; label: string; dir: string; downloaded: boolean; sizeBytes: number; active: boolean }
export interface BenchmarkResult { modelId: string; elapsedMs: number; text: string; detectedLanguage: string | null }
export interface AsrOutput { text: string; detectedLanguage: string | null }
export interface TranslateOutput { text: string; detectedSource: string | null }
export interface PipelineErrorPayload { phase: string; message: string }
export interface PipelineDroppedPayload { sessionId: number; dropped: number }
export interface RetranslateProgressPayload { sessionId: number; done: number; total: number }
export interface AudioLevelPayload { rms: number }
export interface ModelDownloadPayload { name: string; downloaded: number; total: number; done: boolean }
export interface AppInfo { version: string; dataDir: string }
export interface UpdateInfo { version: string; currentVersion: string; date: string | null; body: string | null }
export interface UpdateProgressPayload { downloaded: number; total: number }
export interface AppErrorPayload { kind: string; message: string }
