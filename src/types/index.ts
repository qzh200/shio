export type AudioSourceKind = "loopback" | "microphone" | "mix" | "process";
export type AsrProviderKind = "whisper_local" | "openai" | "sherpa";
export type TranslationProviderKind = "google" | "deepl" | "microsoft" | "llm" | "libretranslate" | "baidu" | "youdao" | "tencent" | "azure" | "volcengine" | "custom";
export type ThemeMode = "system" | "light" | "dark";
export type CloseBehavior = "tray" | "quit";
export type UiLanguage = "zh" | "en";
export type OverlayContrast = "normal" | "high";
export type OverlayStylePreset = "classic" | "cinema" | "minimal" | "high-contrast" | "custom";
export type OverlayPreset = "top-center" | "bottom-center" | "top-right";
export type OverlayWindowMode = "single" | "split";
export type OverlayLayout = "stacked" | "side-by-side";
export type OverlaySnap = "none" | "top-center" | "bottom-center" | "top-left" | "top-right" | "bottom-left" | "bottom-right";
export type ModelDownloadSource = "official" | "mirror";
export type ProxyMode = "auto" | "custom" | "off";
export type ExportFormat = "md" | "srt" | "vtt" | "ass" | "txt" | "json";
export type ExportVariant = "bilingual" | "original" | "translated" | "side-by-side";
export type LlmDomainPreset = "general" | "game" | "anime" | "tech" | "meeting";
export type PipelinePhase = "idle" | "listening" | "paused" | "recognizing" | "translating" | "error" | "reconnecting";
export type SettingsResetSection = "audio" | "asr" | "translation" | "network" | "overlay" | "appearance" | "shortcuts";
export type SpeechModelKind = "whisper" | "sherpa_streaming" | "speaker_embedding";

export interface ShortcutSettings {
  toggleSession: string; toggleOverlay: string; toggleClickThrough: string; toggleOriginal: string; togglePause: string;
  toggleMicMute: string; toggleTranslation: string; switchTargetLanguage: string; cyclePreset: string;
}
export interface ShortcutRegistration { action: string; accelerator: string; registered: boolean; error: string | null }
export interface AudioSettings {
  source: AudioSourceKind; deviceId: string | null; micDeviceId: string | null;
  processNames: string[]; excludeProcesses: string[];
  silenceMs: number; minSpeechMs: number; maxSegmentMs: number; threshold: number;
  autoReconnect: boolean; queueCapacity: number; micGain: number;
  noiseSuppression: boolean; autoGain: boolean; echoCancel: boolean;
  recordOriginalQuality: boolean; autoStartOnVoice: boolean;
}
export interface OpenAiAsrConfig { baseUrl: string; apiKey: string; model: string }
export interface LocalWhisperConfig { modelPath: string; downloadSource: ModelDownloadSource; useGpu: boolean }
export interface SherpaConfig { modelDir: string; downloadSource: ModelDownloadSource; numThreads: number }
export interface DiarizationSettings { enabled: boolean; embeddingModelId: string; maxSpeakers: number; threshold: number; voiceprintEnabled: boolean }
export interface AsrSettings { provider: AsrProviderKind; openai: OpenAiAsrConfig; local: LocalWhisperConfig; sherpa: SherpaConfig; diarization: DiarizationSettings }
export interface DeepLConfig { apiKey: string; pro: boolean }
export interface MicrosoftConfig { apiKey: string; region: string }
export interface LlmConfig {
  baseUrl: string; apiKey: string; model: string;
  temperature: number; maxTokens: number; contextSize: number;
  promptTemplate: string; domainPreset: LlmDomainPreset;
  priceInputPerMillion: number; priceOutputPerMillion: number;
}
export interface LibreTranslateConfig { baseUrl: string; apiKey: string }
export interface BaiduConfig { appId: string; secretKey: string }
export interface YoudaoConfig { appKey: string; appSecret: string }
export interface TencentConfig { secretId: string; secretKey: string; region: string; projectId: string }
export interface AzureConfig { apiKey: string; region: string }
export interface VolcengineConfig { accessKey: string; secretKey: string; appId: string }
export interface CustomHeader { name: string; value: string }
export interface CustomConfig { url: string; apiKey: string; headers: CustomHeader[] }
export interface GlossaryProfile { id: string; name: string; content: string }
export interface TranslationSettings {
  provider: TranslationProviderKind; sourceLanguage: string; targetLanguage: string; glossary: string;
  deepl: DeepLConfig; microsoft: MicrosoftConfig; llm: LlmConfig; libretranslate: LibreTranslateConfig;
  baidu: BaiduConfig; youdao: YoudaoConfig; tencent: TencentConfig; azure: AzureConfig; volcengine: VolcengineConfig; custom: CustomConfig;
  fallbackProviders: TranslationProviderKind[]; retryMaxAttempts: number; retryBaseDelayMs: number;
  cacheEnabled: boolean; glossaryCheck: boolean; glossaryProfiles: GlossaryProfile[];
  bidirectional: boolean; secondaryTargetLanguage: string;
  enabled: boolean; extraTargetLanguages: string[]; speculativeTranslation: boolean;
  speakerLanguages: Record<string, string>;
}
export interface ProxySettings { mode: ProxyMode; url: string }
export interface OverlayPosition { x: number; y: number }
export interface OverlaySettings {
  opacity: number; fontSize: number; showOriginal: boolean; maxLines: number; width: number; height: number;
  x: number; y: number; clickThrough: boolean; locked: boolean; contrast: OverlayContrast;
  backgroundColor: string; textColor: string; showTranslation: boolean; autoFont: boolean; fontFamily: string;
  stylePreset: OverlayStylePreset; highlightTerms: boolean; speakerLabels: boolean; directionLabels: boolean;
  perMonitorPositions: Record<string, OverlayPosition>;
  windowMode: OverlayWindowMode; layout: OverlayLayout; lineHeight: number; textShadow: number; textStroke: number;
  backdropBlur: number; highlightCurrent: boolean; snapPosition: OverlaySnap; followActiveMonitor: boolean;
  autoDirection: boolean; secondaryPositions: Record<string, OverlayPosition>;
  webOverlayEnabled: boolean; webOverlayPort: number; webOverlayToken: string; remoteControlEnabled: boolean;
}
export interface ScenePreset {
  id: string; name: string; audioSource: AudioSourceKind; asrProvider: AsrProviderKind;
  translationProvider: TranslationProviderKind; targetLanguage: string; overlayStyle: OverlayStylePreset; builtin: boolean;
  glossaryProfileId: string; fallbackProviders: TranslationProviderKind[]; diarizationEnabled: boolean;
  llmDomainPreset: LlmDomainPreset; showOverlay: boolean; snapPosition: OverlaySnap;
}
export interface AppRule { processName: string; presetId: string }
export interface GeneralSettings {
  theme: ThemeMode; shortcuts: ShortcutSettings; closeBehavior: CloseBehavior; launchAtLogin: boolean;
  mainWindowWidth: number; mainWindowHeight: number; onboarded: boolean; trayHintShown: boolean;
  language: UiLanguage; notifyOnError: boolean; presets: ScenePreset[];
  autoSwitchPresets: boolean; appRules: AppRule[]; autoSummary: boolean; diagnosticsIncludeContent: boolean;
}
export interface HistorySettings { enabled: boolean; retentionDays: number; retentionMaxSessions: number; encrypt: boolean; keepAudio: boolean }
export interface SyncSettings { enabled: boolean; dir: string }
export interface Settings {
  audio: AudioSettings; asr: AsrSettings; translation: TranslationSettings; proxy: ProxySettings;
  overlay: OverlaySettings; general: GeneralSettings; history: HistorySettings; sync: SyncSettings;
}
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
    enabled?: boolean; extraTargetLanguages?: string[]; speculativeTranslation?: boolean; speakerLanguages?: Record<string, string>;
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
export interface SecretStatus {
  asrOpenai: boolean; translationDeepl: boolean; translationMicrosoft: boolean; translationLlm: boolean; translationLibretranslate: boolean;
  translationBaidu: boolean; translationYoudao: boolean; translationTencent: boolean; translationAzure: boolean; translationVolcengine: boolean; translationCustom: boolean;
  keyringAvailable: boolean;
}
export type ApiKeyField = keyof Omit<SecretStatus, "keyringAvailable">;
export interface DataStats { dbSizeBytes: number; modelSizeBytes: number; modelsDownloaded: number; sessionCount: number; segmentCount: number }
export interface SubtitleSegment {
  id: number; sessionId: number; tsMs: number; original: string; translated: string | null;
  translatedSecondary: string | null; detectedLang: string | null; targetLang: string | null; speaker: string | null;
  durationMs: number; latencyMs: number;
  translatedExtra: string[]; edited: boolean; translationSkipped: boolean; asrMs: number; translateMs: number;
}
export interface SessionSummary {
  id: number; startedAt: string; endedAt: string | null; sourceLang: string; targetLang: string;
  title: string | null; favorite: boolean; segmentCount: number; preview: string | null;
  tags: string[]; summary: string | null;
}
export interface SessionPage { items: SessionSummary[]; total: number }
export interface HistoryFilter { tags: string[]; from: string | null; to: string | null; language: string | null; speaker: string | null }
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
  fallbacks: number; providerFailures: number; lastProvider: string | null;
}
export interface InterimSubtitle {
  sessionId: number; interimId: number; tsMs: number; original: string; detectedLang: string | null; durationMs: number;
  translated: string | null; targetLang: string | null;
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
export interface ModelRecommendation { recommendedId: string; reason: string; alternatives: string[] }
export interface AsrOutput { text: string; detectedLanguage: string | null }
export interface TranslateOutput { text: string; detectedSource: string | null; provider: string | null; tokensIn: number | null; tokensOut: number | null }
export interface PipelineErrorPayload { phase: string; message: string }
export interface PipelineDroppedPayload { sessionId: number; dropped: number }
export interface RetranslateProgressPayload { sessionId: number; done: number; total: number }
export interface AudioLevelPayload { rms: number }
export interface ModelDownloadPayload { name: string; downloaded: number; total: number; done: boolean }
export interface AppInfo { version: string; dataDir: string }
export interface UpdateInfo { version: string; currentVersion: string; date: string | null; body: string | null }
export interface UpdateProgressPayload { downloaded: number; total: number }
export interface AppErrorPayload { kind: string; code: string; message: string }
export interface Bookmark { id: number; sessionId: number; tsMs: number; label: string; createdAt: string }
export interface GlossaryCandidate { source: string; target: string; count: number }
export interface VoiceprintInfo { id: number; name: string; createdAt: string; samples: number }
export interface SummaryResult { summary: string; actionItems: string[]; keywords: string[] }
export interface ProviderUsage {
  provider: string; requests: number; failures: number; chars: number; tokensIn: number; tokensOut: number;
  avgLatencyMs: number; estimatedCost: number;
}
export interface UsageDay { date: string; requests: number; chars: number; cost: number }
export interface UsageReport {
  days: number; totalRequests: number; totalFailures: number; totalChars: number;
  totalTokensIn: number; totalTokensOut: number; estimatedCost: number;
  providers: ProviderUsage[]; daily: UsageDay[];
}
export interface MediaImportTask { taskId: string; sessionId: number; fileName: string }
export interface MediaProgressPayload { taskId: string; stage: string; done: number; total: number; finished: boolean }
export interface SyncResult { importedSessions: number; skippedSessions: number; importedSegments: number; exportedSessions: number; path: string }
export interface WebOverlayInfo { enabled: boolean; port: number; token: string; url: string; remoteUrl: string }
export interface ProviderStatus { asr: string; translation: string; lastProvider: string | null; fallbacks: number; failures: number }
export interface PresetAutoSwitchedPayload { presetId: string; processName: string }
export interface OverlayPinPayload { segment: SubtitleSegment | null }
