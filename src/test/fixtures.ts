import type { PipelineState, Settings } from "@/types";
export const IDLE_PIPELINE_STATE: PipelineState = { running: false, sessionId: null, phase: "idle", error: null };
/** 与后端默认设置对齐的前端 Settings 夹具（camelCase 新结构）。 */
export function makeSettings(overrides: Partial<Settings> = {}): Settings {
  const base: Settings = {
    audio: {
      source: "loopback", deviceId: null, micDeviceId: null, processNames: [], excludeProcesses: [], silenceMs: 150, minSpeechMs: 600, maxSegmentMs: 10000, autoSegment: true, threshold: 0.012, autoReconnect: true, micGain: 1,
      noiseSuppression: true, autoGain: true, echoCancel: false, recordOriginalQuality: false, autoStartOnVoice: false,
    },
    asr: {
      provider: "whisper_local", openai: { baseUrl: "https://api.openai.com/v1", apiKey: "", model: "whisper-1" }, local: { modelPath: "~/.shio/models/ggml-large-v3-turbo-q5_0.bin", downloadSource: "official", useGpu: false, numThreads: 0 },
      sherpa: { modelDir: "~/.shio/models/sherpa/x-asr-zh-en", downloadSource: "official", numThreads: 8 },
      tinyasr: { modelDir: "~/.shio/models/tinyasr/tinyasr-zh", downloadSource: "official", numThreads: 4 },
    },
    translation: {
      provider: "google", sourceLanguage: "auto", targetLanguage: "zh-CN", deepl: { apiKey: "", pro: false },
      llm: { baseUrl: "http://localhost:11434/v1", apiKey: "", model: "qwen3:4b-instruct-2507-q4_K_M", temperature: 0.2, maxTokens: 0, contextSize: 4, promptTemplate: "", domainPreset: "general" },
      custom: { url: "", apiKey: "", headers: [] }, retryMaxAttempts: 3, retryBaseDelayMs: 500, cacheEnabled: true, bidirectional: false,
      secondaryTargetLanguage: "en", enabled: false, speculativeTranslation: true,
    },
    proxy: { mode: "auto", url: "" },
    overlay: {
      opacity: 0.86, fontSize: 22, showOriginal: true, width: 760, height: 260, x: 100, y: 100, clickThrough: false, locked: false, backgroundColor: "", textColor: "", showTranslation: true, autoFont: false, fontFamily: "",
      stylePreset: "classic", directionLabels: false, perMonitorPositions: {}, layout: "stacked", textAlign: "left", textShadow: 50, textStroke: 0, highlightCurrent: true, snapPosition: "none",
      followActiveMonitor: true, autoDirection: true,
    },
    general: {
      theme: "system", closeBehavior: "tray", launchAtLogin: false, mainWindowWidth: 980, mainWindowHeight: 680, onboarded: false, trayHintShown: false, language: "zh", notifyOnError: true,
      diagnosticsIncludeContent: false,
      shortcuts: { toggleSession: "Ctrl+Shift+Space", toggleOverlay: "Ctrl+Shift+H", toggleClickThrough: "Ctrl+Shift+L", togglePause: "Ctrl+Shift+P" },
    },
    history: { enabled: true, encrypt: false, keepAudio: false },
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
      const both = value && typeof value === "object" && !Array.isArray(value) && current && typeof current === "object" && !Array.isArray(current);
      out[key] = both ? merge(current as Record<string, unknown>, value as Record<string, unknown>) : value;
    }
    return out;
  };
  return merge(base as unknown as Record<string, unknown>, patch as Record<string, unknown>) as unknown as Settings;
}
