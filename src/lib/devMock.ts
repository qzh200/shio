// 仅开发预览使用的最小 Tauri IPC / 事件 mock。
// 当浏览器直接打开 Vite 页面（没有 __TAURI_INTERNALS__）时安装，供 UI 预览与 Playwright 截图；
// 真实 Tauri 环境不会安装；生产构建因 import.meta.env.DEV 为 false 被剔除。

import type {
  AsrOutput,
  ShortcutRegistration,
  SecretStatus,
  UpdateInfo,
  UpdateProgressPayload,
  AudioDeviceInfo,
  AudioSourceKind,
  DataStats,
  EngineReadiness,
  InterimSubtitle,
  PipelineState,
  ReadinessItem,
  SessionSearchResult,
  SessionSummary,
  Settings,
  SubtitleSegment,
  TranslateOutput,
  WhisperModelStatus,
} from "@/types";

type InvokeArgs = Record<string, unknown> | undefined;

interface TauriInternals {
  invoke: (cmd: string, args?: InvokeArgs, options?: unknown) => Promise<unknown>;
  transformCallback: (callback?: (payload: unknown) => void, once?: boolean) => number;
  unregisterCallback: (id: number) => void;
  convertFileSrc: (filePath: string, protocol?: string) => string;
  metadata: {
    currentWindow: { label: string };
    currentWebview: { windowLabel: string; label: string };
  };
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

const MOCK_DEFAULT_SETTINGS: Settings = {
  audio: {
    source: "loopback",
    deviceId: null,
    silenceMs: 450,
    minSpeechMs: 600,
    maxSegmentMs: 6000,
    threshold: 0.012,
  },
  asr: {
    provider: "whisper_local",
    openai: {
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      model: "whisper-1",
    },
    local: {
      modelPath: "~/.shio/models/ggml-base.bin",
      downloadSource: "official",
    },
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
    },
    libretranslate: { baseUrl: "https://libretranslate.com", apiKey: "" },
  },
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
  },
  general: {
    theme: "system",
    shortcuts: {
      toggleSession: "Ctrl+Shift+Space",
      toggleOverlay: "Ctrl+Shift+H",
      toggleClickThrough: "Ctrl+Shift+L",
      toggleOriginal: "Ctrl+Shift+O",
      togglePause: "Ctrl+Shift+P",
    },
    closeBehavior: "tray",
    launchAtLogin: false,
    onboarded: true,
    trayHintShown: false,
    mainWindowWidth: 980,
    mainWindowHeight: 680,
  },
};

const MOCK_DEVICES: Record<AudioSourceKind, AudioDeviceInfo[]> = {
  loopback: [
    { id: "loopback-speakers", name: "扬声器 (Realtek High Definition Audio)", isDefault: true },
    { id: "loopback-hdmi", name: "显示器音频 (Intel Display Audio)", isDefault: false },
  ],
  microphone: [
    { id: "mic-array", name: "麦克风阵列 (Intel Smart Sound Technology)", isDefault: true },
    { id: "mic-usb", name: "USB 麦克风 (Samson Q2U)", isDefault: false },
  ],
};

const MODEL_DIR = "C:\\Users\\demo\\.shio\\models";

let models: WhisperModelStatus[] = [
  {
    id: "tiny",
    label: "Tiny · 75 MB",
    path: `${MODEL_DIR}\\ggml-tiny.bin`,
    downloaded: true,
    sizeBytes: 75 * 1024 * 1024,
    active: false,
  },
  {
    id: "base",
    label: "Base · 142 MB",
    path: `${MODEL_DIR}\\ggml-base.bin`,
    downloaded: true,
    sizeBytes: 142 * 1024 * 1024,
    active: false,
  },
  {
    id: "small",
    label: "Small · 466 MB",
    path: `${MODEL_DIR}\\ggml-small.bin`,
    downloaded: false,
    sizeBytes: 0,
    active: false,
  },
];

const SAMPLE_SEGMENTS: Record<number, SubtitleSegment[]> = {
  2: [
    {
      id: 12,
      sessionId: 2,
      tsMs: Date.parse("2026-12-25T14:02:00.000Z") + 1200,
      original: "Good morning everyone, thanks for joining the call.",
      translated: "大家早上好，感谢参加这次电话会议。",
      detectedLang: "en",
      durationMs: 2600,
      latencyMs: 1180,
    },
    {
      id: 13,
      sessionId: 2,
      tsMs: Date.parse("2026-12-25T14:02:00.000Z") + 6400,
      original: "Today we are going to walk through the new real-time translation pipeline.",
      translated: "今天我们将一起了解新的实时翻译管线。",
      detectedLang: "en",
      durationMs: 4200,
      latencyMs: 1420,
    },
    {
      id: 14,
      sessionId: 2,
      tsMs: Date.parse("2026-12-25T14:02:00.000Z") + 12800,
      original: "Let us know if anything is unclear.",
      translated: null,
      detectedLang: "en",
      durationMs: 1500,
      latencyMs: 990,
    },
  ],
  1: [
    {
      id: 21,
      sessionId: 1,
      tsMs: Date.parse("2026-12-24T09:30:00.000Z") + 900,
      original: "今日は新しい機能について説明します。",
      translated: "今天我来介绍一下新功能。",
      detectedLang: "ja",
      durationMs: 2400,
      latencyMs: 1310,
    },
    {
      id: 22,
      sessionId: 1,
      tsMs: Date.parse("2026-12-24T09:30:00.000Z") + 5200,
      original: "まずは音声の入力を確認しましょう。",
      translated: "首先确认一下音频输入。",
      detectedLang: "ja",
      durationMs: 1900,
      latencyMs: 1100,
    },
  ],
};

let sessions: SessionSummary[] = [
  {
    id: 2,
    startedAt: "2026-12-25T14:02:00.000Z",
    endedAt: "2026-12-25T14:18:42.000Z",
    sourceLang: "en",
    targetLang: "zh-CN",
    title: "产品晨会",
    favorite: true,
    segmentCount: 3,
    preview: "Good morning everyone, thanks for joining the call.",
  },
  {
    id: 1,
    startedAt: "2026-12-24T09:30:00.000Z",
    endedAt: "2026-12-24T09:52:18.000Z",
    sourceLang: "ja",
    targetLang: "zh-CN",
    title: null,
    favorite: false,
    segmentCount: 2,
    preview: "今日は新しい機能について説明します。",
  },
];

const segmentsBySession = new Map<number, SubtitleSegment[]>(
  Object.entries(SAMPLE_SEGMENTS).map(([id, list]) => [Number(id), clone(list)]),
);

const LIVE_SCRIPT: Array<
  Pick<SubtitleSegment, "original" | "translated" | "detectedLang" | "durationMs" | "latencyMs">
> = [
  {
    original: "Welcome back to the live demo.",
    translated: "欢迎回到现场演示。",
    detectedLang: "en",
    durationMs: 1900,
    latencyMs: 980,
  },
  {
    original: "Let's listen to how the system captures audio in real time.",
    translated: "让我们听听系统如何实时捕获音频。",
    detectedLang: "en",
    durationMs: 3200,
    latencyMs: 1240,
  },
  {
    original: "Translation will appear in the floating overlay window.",
    translated: "译文将显示在悬浮字幕窗口中。",
    detectedLang: "en",
    durationMs: 2800,
    latencyMs: 1160,
  },
  {
    original: "You can adjust opacity and font size at any time.",
    translated: null,
    detectedLang: "en",
    durationMs: 2400,
    latencyMs: 1050,
  },
  {
    original: "Thanks for watching, see you next time.",
    translated: "感谢观看，下次再见。",
    detectedLang: "en",
    durationMs: 2000,
    latencyMs: 930,
  },
];

const SAMPLE_TRANSLATIONS: Record<string, string> = {
  "Hello, world!": "你好，世界！",
  "Hello world": "你好，世界",
  "Good morning": "早上好",
  "The quick brown fox jumps over the lazy dog.": "敏捷的棕色狐狸跃过懒狗。",
};

const callbacks = new Map<number, (payload: unknown) => void>();
const eventListeners = new Map<string, Set<number>>();

let nextCallbackId = 1;
let nextSessionId = 3;
let nextSubtitleId = 100;
let nextInterimId = 1;

let settings: Settings = clone(MOCK_DEFAULT_SETTINGS);
let running = false;
let paused = false;
let liveSessionId: number | null = null;
let liveScriptIndex = 0;
let levelTick = 0;
let liveIntervals: number[] = [];
const liveTimeouts = new Set<number>();

function clone<T>(value: T): T {
  return structuredClone(value);
}

/** 公开给前端的设置快照：所有 API Key 置空（与后端脱敏契约一致）。 */
function publicSettings(): Settings {
  const next = clone(settings);
  next.asr.openai.apiKey = "";
  next.translation.deepl.apiKey = "";
  next.translation.microsoft.apiKey = "";
  next.translation.llm.apiKey = "";
  next.translation.libretranslate.apiKey = "";
  return next;
}

function secretStatusMock(): SecretStatus {
  return {
    asrOpenai: settings.asr.openai.apiKey.trim() !== "",
    translationDeepl: settings.translation.deepl.apiKey.trim() !== "",
    translationMicrosoft: settings.translation.microsoft.apiKey.trim() !== "",
    translationLlm: settings.translation.llm.apiKey.trim() !== "",
    translationLibretranslate: settings.translation.libretranslate.apiKey.trim() !== "",
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 深度合并补丁：对象递归合并，其余值直接替换（与后端 patch_settings 一致）。 */
function mergePatch<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return clone(patch) as T;
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const current = result[key];
    result[key] = isPlainObject(current) && isPlainObject(value) ? mergePatch(current, value) : clone(value);
  }
  return result as T;
}

/** 应用设置变更：保留空 API Key 字段的已存值，广播并返回脱敏快照。 */
function applySettings(next: Settings): Settings {
  const previous = settings;
  next.asr.openai.apiKey = next.asr.openai.apiKey.trim() === "" ? previous.asr.openai.apiKey : next.asr.openai.apiKey;
  next.translation.deepl.apiKey =
    next.translation.deepl.apiKey.trim() === "" ? previous.translation.deepl.apiKey : next.translation.deepl.apiKey;
  next.translation.microsoft.apiKey =
    next.translation.microsoft.apiKey.trim() === "" ? previous.translation.microsoft.apiKey : next.translation.microsoft.apiKey;
  next.translation.llm.apiKey =
    next.translation.llm.apiKey.trim() === "" ? previous.translation.llm.apiKey : next.translation.llm.apiKey;
  next.translation.libretranslate.apiKey =
    next.translation.libretranslate.apiKey.trim() === ""
      ? previous.translation.libretranslate.apiKey
      : next.translation.libretranslate.apiKey;
  settings = next;
  const pub = publicSettings();
  emitEvent("settings-changed", clone(pub));
  return clone(pub);
}

function clearSecret(account: string): void {
  switch (account) {
    case "asrOpenai":
      settings.asr.openai.apiKey = "";
      break;
    case "translationDeepl":
      settings.translation.deepl.apiKey = "";
      break;
    case "translationMicrosoft":
      settings.translation.microsoft.apiKey = "";
      break;
    case "translationLlm":
      settings.translation.llm.apiKey = "";
      break;
    case "translationLibretranslate":
      settings.translation.libretranslate.apiKey = "";
      break;
    default:
      throw appError("validation", `未知的密钥字段：${account}`);
  }
}

function appError(kind: string, message: string): { kind: string; message: string } {
  return { kind, message };
}

function argString(args: InvokeArgs, key: string): string {
  const value = args?.[key];
  return typeof value === "string" ? value : "";
}

function argNumber(args: InvokeArgs, key: string): number {
  const value = args?.[key];
  return typeof value === "number" ? value : 0;
}

function isSettings(value: unknown): value is Settings {
  return (
    typeof value === "object" &&
    value !== null &&
    "audio" in value &&
    "asr" in value &&
    "translation" in value &&
    "overlay" in value &&
    "general" in value
  );
}

function emitEvent(event: string, payload: unknown): void {
  const ids = eventListeners.get(event);
  if (!ids) return;
  for (const id of [...ids]) {
    const callback = callbacks.get(id);
    callback?.({ event, id, payload });
  }
}

function handleListen(args: InvokeArgs): number {
  const event = argString(args, "event");
  const handler = args?.handler;
  if (typeof handler !== "number" || !event) return 0;
  let ids = eventListeners.get(event);
  if (!ids) {
    ids = new Set<number>();
    eventListeners.set(event, ids);
  }
  ids.add(handler);
  return handler;
}

function handleUnlisten(args: InvokeArgs): null {
  const event = argString(args, "event");
  const id = argNumber(args, "eventId");
  eventListeners.get(event)?.delete(id);
  callbacks.delete(id);
  return null;
}

function transformCallback(callback?: (payload: unknown) => void, once = false): number {
  const id = nextCallbackId++;
  callbacks.set(id, (payload) => {
    if (once) callbacks.delete(id);
    callback?.(payload);
  });
  return id;
}

function currentPipelineState(): PipelineState {
  if (!running) {
    return { running: false, sessionId: null, phase: "idle", error: null };
  }
  return {
    running: true,
    sessionId: liveSessionId,
    phase: paused ? "paused" : "listening",
    error: null,
  };
}

function scheduleLive(fn: () => void, delay: number): void {
  const id = window.setTimeout(() => {
    liveTimeouts.delete(id);
    if (running) fn();
  }, delay);
  liveTimeouts.add(id);
}

function emitLiveSubtitle(): void {
  const sessionId = liveSessionId;
  if (!running || paused || sessionId === null) return;
  const template = LIVE_SCRIPT[liveScriptIndex % LIVE_SCRIPT.length];
  liveScriptIndex += 1;

  emitEvent("pipeline-state", {
    running: true,
    sessionId,
    phase: "recognizing",
    error: null,
  } satisfies PipelineState);

  const segmentId = ++nextSubtitleId;
  const tsMs = Date.now();

  scheduleLive(() => {
    emitEvent("subtitle-interim", {
      sessionId,
      interimId: nextInterimId++,
      tsMs,
      original: template.original,
      detectedLang: template.detectedLang,
      durationMs: template.durationMs,
    } satisfies InterimSubtitle);
    emitEvent("pipeline-state", {
      running: true,
      sessionId,
      phase: "translating",
      error: null,
    } satisfies PipelineState);

    scheduleLive(() => {
      if (!running || liveSessionId !== sessionId) return;
      const segment: SubtitleSegment = {
        id: segmentId,
        sessionId,
        tsMs,
        original: template.original,
        translated: template.translated,
        detectedLang: template.detectedLang,
        durationMs: template.durationMs,
        latencyMs: template.latencyMs,
      };
      const list = segmentsBySession.get(sessionId);
      if (list) list.push(segment);
      const summary = sessions.find((item) => item.id === sessionId);
      if (summary) {
        summary.segmentCount = list?.length ?? 0;
        summary.preview = summary.preview ?? template.original;
      }
      emitEvent("subtitle", segment);
      if (template.translated === null) {
        emitEvent("pipeline-error", {
          phase: "翻译",
          message: "翻译服务暂时不可用（演示数据）",
        });
      }
      emitEvent("pipeline-state", currentPipelineState());
    }, 260);
  }, 180);
}

function startLiveSession(): PipelineState {
  if (running && liveSessionId !== null) return currentPipelineState();

  const sessionId = nextSessionId++;
  liveSessionId = sessionId;
  liveScriptIndex = 0;
  running = true;

  sessions = [
    {
      id: sessionId,
      startedAt: new Date().toISOString(),
      endedAt: null,
      sourceLang: settings.translation.sourceLanguage === "auto" ? "en" : settings.translation.sourceLanguage,
      targetLang: settings.translation.targetLanguage,
      title: null,
      favorite: false,
      segmentCount: 0,
      preview: null,
    },
    ...sessions,
  ];
  segmentsBySession.set(sessionId, []);

  const state = currentPipelineState();
  emitEvent("pipeline-state", state);

  const levelTimer = window.setInterval(() => {
    if (paused) return;
    levelTick += 1;
    const base = 0.12 + 0.28 * Math.abs(Math.sin(levelTick / 3.2));
    const rms = Math.min(0.95, base + 0.06 * Math.abs(Math.sin(levelTick / 1.7)));
    emitEvent("audio-level", { rms: Number(rms.toFixed(3)) });
  }, 100);
  liveIntervals.push(levelTimer);

  scheduleLive(emitLiveSubtitle, 700);
  const subtitleTimer = window.setInterval(emitLiveSubtitle, 2600);
  liveIntervals.push(subtitleTimer);

  return state;
}

function stopLiveSession(): PipelineState {
  if (!running) return currentPipelineState();

  running = false;
  paused = false;
  for (const id of liveIntervals) window.clearInterval(id);
  liveIntervals = [];
  for (const id of liveTimeouts) window.clearTimeout(id);
  liveTimeouts.clear();

  if (liveSessionId !== null) {
    const summary = sessions.find((item) => item.id === liveSessionId);
    if (summary) summary.endedAt = new Date().toISOString();
  }
  liveSessionId = null;

  const state = currentPipelineState();
  emitEvent("pipeline-state", state);
  return state;
}

function activeModelPath(): string {
  return settings.asr.local.modelPath
    .replace(/^~[/\\]\.shio/, "C:\\Users\\demo\\.shio")
    .replace(/\//g, "\\")
    .toLowerCase();
}

function modelsWithActive(): WhisperModelStatus[] {
  const activePath = activeModelPath();
  return models.map((model) => ({ ...model, active: model.path.toLowerCase() === activePath }));
}

function resolveDraft(input: Settings): Settings {
  const draft = clone(input);
  const current = secretStatusMock();
  if (draft.asr.openai.apiKey.trim() === "" && current.asrOpenai) {
    draft.asr.openai.apiKey = settings.asr.openai.apiKey;
  }
  if (draft.translation.deepl.apiKey.trim() === "" && current.translationDeepl) {
    draft.translation.deepl.apiKey = settings.translation.deepl.apiKey;
  }
  if (draft.translation.microsoft.apiKey.trim() === "" && current.translationMicrosoft) {
    draft.translation.microsoft.apiKey = settings.translation.microsoft.apiKey;
  }
  if (draft.translation.llm.apiKey.trim() === "" && current.translationLlm) {
    draft.translation.llm.apiKey = settings.translation.llm.apiKey;
  }
  if (draft.translation.libretranslate.apiKey.trim() === "" && current.translationLibretranslate) {
    draft.translation.libretranslate.apiKey = settings.translation.libretranslate.apiKey;
  }
  return draft;
}

function readinessMock(source: Settings = settings): EngineReadiness {
  const issues: string[] = [];

  let asr: ReadinessItem;
  if (source.asr.provider === "whisper_local") {
    const active = models.find((model) => model.path.toLowerCase() === activeModelPath());
    const ready = Boolean(active?.downloaded);
    const detail = ready ? "本地 Whisper 模型已就绪" : "缺少本地 Whisper 模型，请在设置中下载";
    if (!ready) issues.push(`语音识别：${detail}`);
    asr = { ready, detail };
  } else {
    const ready =
      source.asr.openai.baseUrl.trim() !== "" && source.asr.openai.apiKey.trim() !== "";
    const detail = ready ? "OpenAI 兼容识别已配置" : "请填写 Base URL 与 API Key";
    if (!ready) issues.push(`语音识别：${detail}`);
    asr = { ready, detail };
  }

  let translation: ReadinessItem;
  switch (source.translation.provider) {
    case "google":
      translation = { ready: true, detail: "Google 翻译（免费端点）" };
      break;
    case "deepl": {
      const ready = source.translation.deepl.apiKey.trim() !== "";
      translation = { ready, detail: ready ? "DeepL 已配置" : "请填写 DeepL API Key" };
      break;
    }
    case "microsoft": {
      const ready =
        source.translation.microsoft.apiKey.trim() !== "" &&
        source.translation.microsoft.region.trim() !== "";
      translation = { ready, detail: ready ? "Microsoft Translator 已配置" : "请填写 API Key 与区域" };
      break;
    }
    case "llm": {
      const ready =
        source.translation.llm.baseUrl.trim() !== "" &&
        source.translation.llm.model.trim() !== "";
      translation = { ready, detail: ready ? "LLM 翻译已配置" : "请填写 Base URL 与模型" };
      break;
    }
    case "libretranslate": {
      const ready = source.translation.libretranslate.baseUrl.trim() !== "";
      translation = { ready, detail: ready ? "LibreTranslate 已配置" : "请填写 Base URL" };
      break;
    }
  }
  if (!translation.ready) issues.push(`翻译服务：${translation.detail}`);
  return { asr, translation, issues };
}

function searchHistoryMock(query: string): SessionSearchResult[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  const results: SessionSearchResult[] = [];
  for (const session of sessions) {
    const rows = segmentsBySession.get(session.id) ?? [];
    const matches = rows.filter(
      (segment) =>
        segment.original.toLowerCase().includes(needle) ||
        (segment.translated ?? "").toLowerCase().includes(needle),
    );
    const metaHit = `${session.title ?? ""} ${session.preview ?? ""} ${session.startedAt} ${session.sourceLang} ${session.targetLang}`
      .toLowerCase()
      .includes(needle);
    if (matches.length > 0 || metaHit) {
      results.push({ session, matches, matchCount: matches.length });
    }
  }
  return clone(results);
}

function translateMock(text: string): string {
  const known = SAMPLE_TRANSLATIONS[text.trim()];
  return known ?? `【模拟译文】${text}`;
}

function downloadModel(name: string): Promise<string> {
  const model = models.find((item) => item.id === name);
  if (!model) {
    return Promise.reject(appError("validation", `未知的 Whisper 模型：${name}`));
  }
  // 构建目标 chrome105 不支持 Promise.withResolvers，保留构造函数写法。
  return new Promise<string>((resolve) => {
    let downloaded = 0;
    const total = model.sizeBytes;
    const timer = window.setInterval(() => {
      downloaded = Math.min(total, downloaded + Math.ceil(total / 8));
      const done = downloaded >= total;
      emitEvent("model-download", { name, downloaded, total, done });
      if (done) {
        window.clearInterval(timer);
        model.downloaded = true;
        resolve(model.path);
      }
    }, 180);
  });
}

async function invoke(cmd: string, args?: InvokeArgs): Promise<unknown> {
  switch (cmd) {
    case "plugin:event|listen":
      return handleListen(args);
    case "plugin:event|unlisten":
      return handleUnlisten(args);
    case "plugin:event|emit":
    case "plugin:event|emit_to":
      emitEvent(argString(args, "event"), args?.payload);
      return null;

    case "get_settings":
      return publicSettings();
    case "patch_settings": {
      const patch = args?.patch;
      if (!isPlainObject(patch)) {
        throw appError("validation", "设置格式无效");
      }
      return applySettings(mergePatch(settings, patch));
    }
    case "reset_settings": {
      settings = clone(MOCK_DEFAULT_SETTINGS);
      const pub = publicSettings();
      emitEvent("settings-changed", clone(pub));
      return clone(pub);
    }
    case "reset_settings_section": {
      const section = argString(args, "section");
      const defaults = MOCK_DEFAULT_SETTINGS;
      if (section === "audio") return applySettings({ ...settings, audio: clone(defaults.audio) });
      if (section === "asr") {
        clearSecret("asrOpenai");
        return applySettings({ ...settings, asr: clone(defaults.asr) });
      }
      if (section === "translation") {
        for (const field of [
          "translationDeepl",
          "translationMicrosoft",
          "translationLlm",
          "translationLibretranslate",
        ]) {
          clearSecret(field);
        }
        return applySettings({ ...settings, translation: clone(defaults.translation) });
      }
      if (section === "overlay") {
        return applySettings({ ...settings, overlay: clone(defaults.overlay) });
      }
      if (section === "appearance") {
        return applySettings({
          ...settings,
          general: {
            ...settings.general,
            theme: defaults.general.theme,
            closeBehavior: defaults.general.closeBehavior,
            launchAtLogin: defaults.general.launchAtLogin,
            mainWindowWidth: defaults.general.mainWindowWidth,
            mainWindowHeight: defaults.general.mainWindowHeight,
          },
        });
      }
      if (section === "shortcuts") {
        return applySettings({
          ...settings,
          general: { ...settings.general, shortcuts: clone(defaults.general.shortcuts) },
        });
      }
      throw appError("validation", `未知的设置分区：${section}`);
    }
    case "secret_status":
      return secretStatusMock();
    case "clear_api_key": {
      clearSecret(argString(args, "field"));
      const pub = publicSettings();
      emitEvent("settings-changed", clone(pub));
      return clone(pub);
    }

    case "list_audio_devices": {
      const kind: AudioSourceKind = argString(args, "kind") === "microphone" ? "microphone" : "loopback";
      return clone(MOCK_DEVICES[kind]);
    }

    case "start_session":
      return startLiveSession();
    case "stop_session":
      return stopLiveSession();
    case "pause_session": {
      if (running && !paused) {
        paused = true;
        emitEvent("pipeline-state", currentPipelineState());
      }
      return currentPipelineState();
    }
    case "resume_session": {
      if (running && paused) {
        paused = false;
        emitEvent("pipeline-state", currentPipelineState());
      }
      return currentPipelineState();
    }
    case "pipeline_state":
      return currentPipelineState();
    case "test_asr":
      return {
        text: "The quick brown fox jumps over the lazy dog.",
        detectedLanguage: "en",
      } satisfies AsrOutput;
    case "test_translation": {
      const text = argString(args, "text");
      return {
        text: translateMock(text),
        detectedSource: "en",
      } satisfies TranslateOutput;
    }
    case "app_info":
      return { version: "0.1.0", dataDir: "C:\\Users\\demo\\.shio" };
    case "data_stats": {
      const segmentCount = [...segmentsBySession.values()].reduce((sum, rows) => sum + rows.length, 0);
      const downloadedModels = models.filter((model) => model.downloaded);
      return {
        dbSizeBytes: 1024 * 1024 * 2 + segmentCount * 1024,
        modelSizeBytes: downloadedModels.reduce((sum, model) => sum + model.sizeBytes, 0),
        modelsDownloaded: downloadedModels.length,
        sessionCount: sessions.length,
        segmentCount,
      } satisfies DataStats;
    }
    case "open_logs_dir":
      return null;
    case "shortcut_status": {
      const bindings: Array<[string, string]> = [
        ["toggleSession", settings.general.shortcuts.toggleSession],
        ["toggleOverlay", settings.general.shortcuts.toggleOverlay],
        ["toggleClickThrough", settings.general.shortcuts.toggleClickThrough],
        ["toggleOriginal", settings.general.shortcuts.toggleOriginal],
        ["togglePause", settings.general.shortcuts.togglePause],
      ];
      return bindings.map<ShortcutRegistration>(([action, accelerator]) => ({
        action,
        accelerator,
        registered: accelerator.trim() !== "",
        error: null,
      }));
    }
    case "check_update":
      return null as UpdateInfo | null;
    case "install_update": {
      const payload: UpdateProgressPayload = { downloaded: 100, total: 100 };
      emitEvent("update-progress", payload);
      return null;
    }
    case "export_diagnostics":
      return "C:\\Users\\demo\\.shio\\shio-diagnostics-20261226-120000.txt";

    case "list_whisper_models":
      return clone(modelsWithActive());
    case "download_whisper_model":
      return downloadModel(argString(args, "name"));
    case "delete_whisper_model": {
      const name = argString(args, "name");
      const model = modelsWithActive().find((item) => item.id === name);
      if (!model) {
        throw appError("validation", `未知的 Whisper 模型：${name}`);
      }
      if (model.active) {
        throw appError("validation", "当前正在使用该模型，请先切换其他模型");
      }
      const target = models.find((item) => item.id === name);
      if (target) {
        target.downloaded = false;
        target.sizeBytes = 0;
      }
      return null;
    }
    case "engine_readiness": {
      const draft = args?.settings;
      return isSettings(draft) ? readinessMock(resolveDraft(draft)) : readinessMock();
    }

    case "list_sessions":
      return clone(sessions);
    case "search_history":
      return searchHistoryMock(argString(args, "query"));
    case "rename_session": {
      const sessionId = argNumber(args, "sessionId");
      const raw = args?.title;
      const title = typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
      const target = sessions.find((item) => item.id === sessionId);
      if (!target) {
        throw appError("not_found", `会话 ${sessionId} 不存在`);
      }
      target.title = title;
      return null;
    }
    case "session_segments": {
      const sessionId = argNumber(args, "sessionId");
      const rows = segmentsBySession.get(sessionId) ?? [];
      const limit = typeof args?.limit === "number" ? args.limit : undefined;
      if (limit === undefined) return clone(rows);
      const offset = argNumber(args, "offset");
      return clone(rows.slice(offset, offset + limit));
    }
    case "retranslate_segment": {
      const segmentId = argNumber(args, "segmentId");
      let found: SubtitleSegment | undefined;
      for (const rows of segmentsBySession.values()) {
        const row = rows.find((item) => item.id === segmentId);
        if (row) {
          found = row;
          break;
        }
      }
      if (!found) {
        throw appError("not_found", `字幕段 ${segmentId} 不存在`);
      }
      found.translated = translateMock(found.original);
      return clone(found);
    }
    case "delete_session": {
      const sessionId = argNumber(args, "sessionId");
      sessions = sessions.filter((item) => item.id !== sessionId);
      segmentsBySession.delete(sessionId);
      return null;
    }
    case "set_session_favorite": {
      const sessionId = argNumber(args, "sessionId");
      const target = sessions.find((item) => item.id === sessionId);
      if (!target) {
        throw appError("not_found", `会话 ${sessionId} 不存在`);
      }
      target.favorite = args?.favorite === true;
      return null;
    }
    case "delete_segment": {
      const segmentId = argNumber(args, "segmentId");
      let removed = false;
      for (const [sessionId, rows] of segmentsBySession.entries()) {
        const index = rows.findIndex((item) => item.id === segmentId);
        if (index >= 0) {
          rows.splice(index, 1);
          removed = true;
          const summary = sessions.find((item) => item.id === sessionId);
          if (summary) {
            summary.segmentCount = rows.length;
            summary.preview = rows[0]?.original ?? null;
          }
          break;
        }
      }
      if (!removed) {
        throw appError("not_found", `字幕段 ${segmentId} 不存在`);
      }
      return null;
    }
    case "clear_history":
      sessions = [];
      segmentsBySession.clear();
      return null;
    case "export_session": {
      const sessionId = argNumber(args, "sessionId");
      const format = argString(args, "format") || "md";
      return `C:\\Users\\demo\\Documents\\shio-session-${sessionId}.${format}`;
    }

    case "show_overlay":
    case "hide_overlay":
    case "toggle_overlay":
    case "show_main_window":
      return null;
    case "set_overlay_click_through": {
      const enabled = args?.enabled === true;
      return applySettings({
        ...settings,
        overlay: { ...settings.overlay, clickThrough: enabled },
      });
    }
    case "reset_overlay_position":
      return applySettings({ ...settings, overlay: { ...settings.overlay, x: 100, y: 100 } });
    case "set_overlay_preset": {
      const preset = argString(args, "preset");
      const { width, height } = settings.overlay;
      let x = 100;
      let y = 24;
      if (preset === "top-center") {
        x = Math.round((1920 - width) / 2);
        y = 24;
      } else if (preset === "bottom-center") {
        x = Math.round((1920 - width) / 2);
        y = Math.max(0, 1040 - height);
      } else if (preset === "top-right") {
        x = Math.max(0, 1920 - width - 24);
        y = 24;
      } else {
        throw appError("validation", `未知的悬浮窗位置预设：${preset}`);
      }
      return applySettings({ ...settings, overlay: { ...settings.overlay, x, y } });
    }
    case "toggle_overlay_show_original":
      return applySettings({
        ...settings,
        overlay: { ...settings.overlay, showOriginal: !settings.overlay.showOriginal },
      });
    case "open_data_dir":
      return null;

    default:
      throw appError("not_found", `devMock 未实现命令：${cmd}`);
  }
}

function installDevMock(): void {
  const label =
    new URLSearchParams(window.location.search).get("window") === "overlay" ? "overlay" : "main";

  window.__TAURI_INTERNALS__ = {
    invoke,
    transformCallback,
    unregisterCallback: (id) => {
      callbacks.delete(id);
    },
    convertFileSrc: (filePath, protocol = "asset") =>
      `http://${protocol}.localhost/${encodeURIComponent(filePath)}`,
    metadata: {
      currentWindow: { label },
      currentWebview: { windowLabel: label, label },
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (event, id) => {
      eventListeners.get(event)?.delete(id);
      callbacks.delete(id);
    },
  };
}

if (import.meta.env.DEV && !window.__TAURI_INTERNALS__) {
  installDevMock();
}
