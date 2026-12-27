import type { PipelineState, Settings } from "@/types";

export const IDLE_PIPELINE_STATE: PipelineState = { running: false, sessionId: null, phase: "idle", error: null };

/** 与后端默认设置对齐的前端 Settings 夹具（camelCase 新结构）。 */
export function makeSettings(overrides: Partial<Settings> = {}): Settings {
  const base: Settings = {
    audio: {
      source: "loopback",
      deviceId: null,
      micDeviceId: null,
      processNames: [],
      excludeProcesses: [],
      silenceMs: 450,
      minSpeechMs: 600,
      maxSegmentMs: 6000,
      threshold: 0.012,
      autoReconnect: true,
      queueCapacity: 8,
      micGain: 1,
      noiseSuppression: true,
      autoGain: false,
      echoCancel: false,
      recordOriginalQuality: false,
      autoStartOnVoice: false,
    },
    asr: {
      provider: "whisper_local",
      openai: { baseUrl: "https://api.openai.com/v1", apiKey: "", model: "whisper-1" },
      local: { modelPath: "~/.shio/models/ggml-base.bin", downloadSource: "official", useGpu: false },
      sherpa: { modelDir: "~/.shio/models/sherpa/streaming-zipformer-bilingual-zh-en", downloadSource: "official", numThreads: 4 },
      diarization: { enabled: false, embeddingModelId: "3dspeaker-embedding", maxSpeakers: 4, threshold: 0.55, voiceprintEnabled: false },
    },
    translation: {
      provider: "google",
      sourceLanguage: "auto",
      targetLanguage: "zh-CN",
      glossary: "",
      deepl: { apiKey: "", pro: false },
      microsoft: { apiKey: "", region: "" },
      llm: {
        baseUrl: "http://localhost:11434/v1",
        apiKey: "",
        model: "qwen3:4b-instruct-2507-q4_K_M",
        temperature: 0.2,
        maxTokens: 0,
        contextSize: 4,
        promptTemplate: "",
        domainPreset: "general",
        priceInputPerMillion: 0,
        priceOutputPerMillion: 0,
      },
      libretranslate: { baseUrl: "https://libretranslate.com", apiKey: "" },
      baidu: { appId: "", secretKey: "" },
      youdao: { appKey: "", appSecret: "" },
      tencent: { secretId: "", secretKey: "", region: "ap-guangzhou", projectId: "0" },
      azure: { apiKey: "", region: "eastasia" },
      volcengine: { accessKey: "", secretKey: "", appId: "" },
      custom: { url: "", apiKey: "", headers: [] },
      fallbackProviders: [],
      retryMaxAttempts: 3,
      retryBaseDelayMs: 500,
      cacheEnabled: true,
      glossaryCheck: false,
      glossaryProfiles: [],
      bidirectional: false,
      secondaryTargetLanguage: "en",
      enabled: true,
      extraTargetLanguages: [],
      speculativeTranslation: true,
      memoryEnabled: true,
      speakerLanguages: {},
    },
    proxy: { mode: "auto", url: "" },
    overlay: {
      opacity: 0.86,
      fontSize: 22,
      showOriginal: true,
      maxLines: 3,
      width: 760,
      height: 260,
      x: 100,
      y: 100,
      clickThrough: false,
      locked: false,
      contrast: "normal",
      backgroundColor: "",
      textColor: "",
      showTranslation: true,
      autoFont: false,
      fontFamily: "",
      stylePreset: "classic",
      highlightTerms: false,
      speakerLabels: true,
      directionLabels: false,
      perMonitorPositions: {},
      windowMode: "single",
      layout: "stacked",
      lineHeight: 1.35,
      textShadow: 50,
      textStroke: 0,
      backdropBlur: 0,
      highlightCurrent: true,
      snapPosition: "none",
      followActiveMonitor: true,
      autoDirection: true,
      secondaryPositions: {},
      webOverlayEnabled: false,
      webOverlayPort: 17890,
      webOverlayToken: "",
      remoteControlEnabled: false,
    },
    general: {
      theme: "system",
      shortcuts: {
        toggleSession: "Ctrl+Shift+Space",
        toggleOverlay: "Ctrl+Shift+H",
        toggleClickThrough: "Ctrl+Shift+L",
        toggleOriginal: "Ctrl+Shift+O",
        togglePause: "Ctrl+Shift+P",
        toggleMicMute: "Ctrl+Shift+M",
        toggleTranslation: "Ctrl+Shift+T",
        switchTargetLanguage: "Ctrl+Shift+G",
        cyclePreset: "",
      },
      closeBehavior: "tray",
      launchAtLogin: false,
      mainWindowWidth: 980,
      mainWindowHeight: 680,
      onboarded: false,
      trayHintShown: false,
      language: "zh",
      notifyOnError: true,
      presets: [
        { id: "video", name: "看视频", audioSource: "loopback", asrProvider: "whisper_local", translationProvider: "google", targetLanguage: "zh-CN", overlayStyle: "classic", builtin: true, glossaryProfileId: "", fallbackProviders: [], diarizationEnabled: false, llmDomainPreset: "general", showOverlay: true, snapPosition: "none", audioDeviceId: null, audioMicDeviceId: null, audioProcessNames: [], noiseSuppression: null, autoGain: null, echoCancel: null, silenceMs: null, maxSegmentMs: null, sourceLanguage: null, asrModelPath: null, asrUseGpu: null, sherpaModelDir: null, overlayFontSize: null, overlayOpacity: null, overlayShowOriginal: null, overlayShowTranslation: null, overlayFontFamily: null },
        { id: "meeting", name: "会议", audioSource: "mix", asrProvider: "whisper_local", translationProvider: "google", targetLanguage: "zh-CN", overlayStyle: "classic", builtin: true, glossaryProfileId: "", fallbackProviders: [], diarizationEnabled: true, llmDomainPreset: "general", showOverlay: true, snapPosition: "none", audioDeviceId: null, audioMicDeviceId: null, audioProcessNames: [], noiseSuppression: null, autoGain: null, echoCancel: null, silenceMs: null, maxSegmentMs: null, sourceLanguage: null, asrModelPath: null, asrUseGpu: null, sherpaModelDir: null, overlayFontSize: null, overlayOpacity: null, overlayShowOriginal: null, overlayShowTranslation: null, overlayFontFamily: null },
        { id: "gaming", name: "游戏", audioSource: "loopback", asrProvider: "whisper_local", translationProvider: "google", targetLanguage: "zh-CN", overlayStyle: "minimal", builtin: true, glossaryProfileId: "", fallbackProviders: [], diarizationEnabled: false, llmDomainPreset: "general", showOverlay: true, snapPosition: "none", audioDeviceId: null, audioMicDeviceId: null, audioProcessNames: [], noiseSuppression: null, autoGain: null, echoCancel: null, silenceMs: null, maxSegmentMs: null, sourceLanguage: null, asrModelPath: null, asrUseGpu: null, sherpaModelDir: null, overlayFontSize: null, overlayOpacity: null, overlayShowOriginal: null, overlayShowTranslation: null, overlayFontFamily: null },
      ],
      autoSwitchPresets: false,
      appRules: [],
      autoSummary: false,
      diagnosticsIncludeContent: false,
    },
    history: { enabled: true, retentionDays: 0, retentionMaxSessions: 0, encrypt: false, keepAudio: false },
    sync: { enabled: false, dir: "", autoSyncIntervalMin: 0 },
  };
  return { ...base, ...overrides };
}

/** 模拟后端 `patch_settings` 的深合并：仅覆盖补丁中出现的字段。 */
export function applySettingsPatch(base: Settings, patch: unknown): Settings {
  if (typeof patch !== "object" || patch === null) return base;
  const merge = (target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...target };
    for (const [key, value] of Object.entries(source)) {
      const current = target[key];
      out[key] = value && typeof value === "object" && !Array.isArray(value) && current && typeof current === "object" && !Array.isArray(current)
        ? merge(current as Record<string, unknown>, value as Record<string, unknown>)
        : value;
    }
    return out;
  };
  return merge(base as unknown as Record<string, unknown>, patch as Record<string, unknown>) as unknown as Settings;
}
