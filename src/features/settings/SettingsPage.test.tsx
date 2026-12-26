import {
  act,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PipelineProvider } from "@/features/live/usePipeline";
import {
  checkUpdate,
  dataStats,
  exportDiagnostics,
  installUpdate,
  openLogsDir,
  shortcutStatus,
} from "@/lib/api/app";
import { clearHistory } from "@/lib/api/history";
import { setOverlayPreset, toggleOverlay } from "@/lib/api/overlay";
import {
  deleteWhisperModel,
  downloadWhisperModel,
  listWhisperModels,
} from "@/lib/api/providers";
import {
  appInfo,
  getPipelineState,
  listAudioDevices,
  openDataDir,
  testAsr,
  testTranslation,
} from "@/lib/api/session";
import {
  clearApiKey,
  getSettings,
  patchSettings,
  resetSettings,
  resetSettingsSection,
  secretStatus,
} from "@/lib/api/settings";
import type {
  AudioDeviceInfo,
  AudioSourceKind,
  DataStats,
  ModelDownloadPayload,
  PipelineState,
  SecretStatus,
  Settings,
  SettingsPatch,
  UpdateProgressPayload,
  WhisperModelStatus,
} from "@/types";
import { SETTINGS_SECTION_LABELS, type SettingsSectionId } from "@/lib/navigation";
import { MODEL_DOWNLOADS_QUERY_KEY, SETTINGS_QUERY_KEY } from "./useSettings";
import { SettingsPage } from "./SettingsPage";

const eventMocks = vi.hoisted(() => ({
  handlers: {} as {
    pipelineState?: (payload: PipelineState) => void;
    updateProgress?: (payload: UpdateProgressPayload) => void;
  },
  unlisten: {
    settingsChanged: vi.fn(),
    modelDownload: vi.fn(),
    subtitle: vi.fn(),
    subtitleInterim: vi.fn(),
    pipelineState: vi.fn(),
    pipelineError: vi.fn(),
    audioLevel: vi.fn(),
    updateProgress: vi.fn(),
    navigate: vi.fn(),
  },
}));

vi.mock("@/lib/api/events", () => ({
  onSettingsChanged: vi.fn(() => Promise.resolve(eventMocks.unlisten.settingsChanged)),
  onModelDownload: vi.fn(() => Promise.resolve(eventMocks.unlisten.modelDownload)),
  onSubtitle: vi.fn(() => Promise.resolve(eventMocks.unlisten.subtitle)),
  onSubtitleInterim: vi.fn(() => Promise.resolve(eventMocks.unlisten.subtitleInterim)),
  onPipelineState: vi.fn((cb: (payload: PipelineState) => void) => {
    eventMocks.handlers.pipelineState = cb;
    return Promise.resolve(eventMocks.unlisten.pipelineState);
  }),
  onPipelineError: vi.fn(() => Promise.resolve(eventMocks.unlisten.pipelineError)),
  onAudioLevel: vi.fn(() => Promise.resolve(eventMocks.unlisten.audioLevel)),
  onUpdateProgress: vi.fn((cb: (payload: UpdateProgressPayload) => void) => {
    eventMocks.handlers.updateProgress = cb;
    return Promise.resolve(eventMocks.unlisten.updateProgress);
  }),
  onNavigate: vi.fn(() => Promise.resolve(eventMocks.unlisten.navigate)),
}));

vi.mock("@/lib/api/app", () => ({
  UPDATE_INFO_QUERY_KEY: ["update-info"] as const,
  shortcutStatus: vi.fn(),
  checkUpdate: vi.fn(),
  installUpdate: vi.fn(),
  exportDiagnostics: vi.fn(),
  dataStats: vi.fn(),
  openLogsDir: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({
  getSettings: vi.fn(),
  patchSettings: vi.fn(),
  resetSettings: vi.fn(),
  resetSettingsSection: vi.fn(),
  secretStatus: vi.fn(),
  clearApiKey: vi.fn(),
}));

vi.mock("@/lib/api/session", () => ({
  listAudioDevices: vi.fn(),
  getPipelineState: vi.fn(),
  startSession: vi.fn(),
  stopSession: vi.fn(),
  testAsr: vi.fn(),
  testTranslation: vi.fn(),
  appInfo: vi.fn(),
  openDataDir: vi.fn(),
}));

vi.mock("@/lib/api/providers", () => ({
  listWhisperModels: vi.fn(),
  downloadWhisperModel: vi.fn(),
  deleteWhisperModel: vi.fn(),
}));

vi.mock("@/lib/api/overlay", () => ({
  showOverlay: vi.fn(),
  hideOverlay: vi.fn(),
  toggleOverlay: vi.fn(),
  setOverlayPreset: vi.fn(),
}));

vi.mock("@/lib/api/history", () => ({
  clearHistory: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));

const DEFAULT_SETTINGS: Settings = {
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
    openai: { baseUrl: "https://api.openai.com/v1", apiKey: "", model: "whisper-1" },
    local: { modelPath: "~/.shio/models/ggml-base.bin", downloadSource: "official" },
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

const DEVICES: Record<AudioSourceKind, AudioDeviceInfo[]> = {
  loopback: [
    { id: "spk-1", name: "扬声器 (Realtek)", isDefault: true },
    { id: "spk-2", name: "显示器音频", isDefault: false },
  ],
  microphone: [{ id: "mic-1", name: "麦克风阵列", isDefault: true }],
};

const MODELS: WhisperModelStatus[] = [
  {
    id: "tiny",
    label: "Tiny · 75 MB",
    path: "C:\\Users\\demo\\.shio\\models\\ggml-tiny.bin",
    downloaded: true,
    sizeBytes: 75 * 1024 * 1024,
    active: true,
  },
  {
    id: "base",
    label: "Base · 142 MB",
    path: "C:\\Users\\demo\\.shio\\models\\ggml-base.bin",
    downloaded: false,
    sizeBytes: 142 * 1024 * 1024,
    active: false,
  },
  {
    id: "small",
    label: "Small · 466 MB",
    path: "C:\\Users\\demo\\.shio\\models\\ggml-small.bin",
    downloaded: false,
    sizeBytes: 466 * 1024 * 1024,
    active: false,
  },
];

const IDLE_STATE: PipelineState = {
  running: false,
  sessionId: null,
  phase: "idle",
  error: null,
};

const RUNNING_STATE: PipelineState = {
  running: true,
  sessionId: 7,
  phase: "listening",
  error: null,
};

const RUNNING_NOTICE =
  "会话进行中：悬浮窗外观、主题与窗口尺寸立即生效，其余设置下次开始会话时生效";

const DATA_STATS: DataStats = {
  dbSizeBytes: 2 * 1024 * 1024,
  modelSizeBytes: 500 * 1024 * 1024,
  modelsDownloaded: 2,
  sessionCount: 5,
  segmentCount: 120,
};

function cloneSettings(value: Settings = DEFAULT_SETTINGS): Settings {
  return JSON.parse(JSON.stringify(value)) as Settings;
}

function cloneModels(): WhisperModelStatus[] {
  return MODELS.map((model) => ({ ...model }));
}

function emptySecretStatus(): SecretStatus {
  return {
    asrOpenai: false,
    translationDeepl: false,
    translationMicrosoft: false,
    translationLlm: false,
    translationLibretranslate: false,
  };
}

let serverSettings = cloneSettings();
let secretFlags = emptySecretStatus();
let queryClient: QueryClient | undefined;

function trackSecret(field: keyof SecretStatus, key: string | undefined) {
  if (key !== undefined && key.trim() !== "") secretFlags[field] = true;
}

function applyPatch(base: Settings, patch: SettingsPatch): Settings {
  const next = cloneSettings(base);
  if (patch.audio) next.audio = { ...next.audio, ...patch.audio };
  if (patch.asr) {
    next.asr.provider = patch.asr.provider ?? next.asr.provider;
    if (patch.asr.openai) {
      trackSecret("asrOpenai", patch.asr.openai.apiKey);
      next.asr.openai = { ...next.asr.openai, ...patch.asr.openai, apiKey: "" };
    }
    if (patch.asr.local) next.asr.local = { ...next.asr.local, ...patch.asr.local };
  }
  if (patch.translation) {
    next.translation.provider = patch.translation.provider ?? next.translation.provider;
    next.translation.sourceLanguage =
      patch.translation.sourceLanguage ?? next.translation.sourceLanguage;
    next.translation.targetLanguage =
      patch.translation.targetLanguage ?? next.translation.targetLanguage;
    next.translation.glossary = patch.translation.glossary ?? next.translation.glossary;
    if (patch.translation.deepl) {
      trackSecret("translationDeepl", patch.translation.deepl.apiKey);
      next.translation.deepl = {
        ...next.translation.deepl,
        ...patch.translation.deepl,
        apiKey: "",
      };
    }
    if (patch.translation.microsoft) {
      trackSecret("translationMicrosoft", patch.translation.microsoft.apiKey);
      next.translation.microsoft = {
        ...next.translation.microsoft,
        ...patch.translation.microsoft,
        apiKey: "",
      };
    }
    if (patch.translation.llm) {
      trackSecret("translationLlm", patch.translation.llm.apiKey);
      next.translation.llm = { ...next.translation.llm, ...patch.translation.llm, apiKey: "" };
    }
    if (patch.translation.libretranslate) {
      trackSecret("translationLibretranslate", patch.translation.libretranslate.apiKey);
      next.translation.libretranslate = {
        ...next.translation.libretranslate,
        ...patch.translation.libretranslate,
        apiKey: "",
      };
    }
  }
  if (patch.overlay) next.overlay = { ...next.overlay, ...patch.overlay };
  if (patch.general) {
    const { shortcuts, ...rest } = patch.general;
    next.general = {
      ...next.general,
      ...rest,
      shortcuts: { ...next.general.shortcuts, ...(shortcuts ?? {}) },
    };
  }
  return next;
}

function resetSectionState(base: Settings, section: string): Settings {
  const defaults = cloneSettings();
  const next = cloneSettings(base);
  switch (section) {
    case "audio":
      next.audio = defaults.audio;
      break;
    case "asr":
      next.asr = defaults.asr;
      secretFlags.asrOpenai = false;
      break;
    case "translation":
      next.translation = defaults.translation;
      secretFlags.translationDeepl = false;
      secretFlags.translationMicrosoft = false;
      secretFlags.translationLlm = false;
      secretFlags.translationLibretranslate = false;
      break;
    case "overlay":
      next.overlay = defaults.overlay;
      break;
    case "appearance":
      next.general = {
        ...next.general,
        theme: defaults.general.theme,
        closeBehavior: defaults.general.closeBehavior,
        launchAtLogin: defaults.general.launchAtLogin,
        mainWindowWidth: defaults.general.mainWindowWidth,
        mainWindowHeight: defaults.general.mainWindowHeight,
      };
      break;
    case "shortcuts":
      next.general = { ...next.general, shortcuts: defaults.general.shortcuts };
      break;
    default:
      break;
  }
  return next;
}

function settingsTree(section: SettingsSectionId) {
  return (
    <QueryClientProvider client={queryClient!}>
      <TooltipProvider>
        <PipelineProvider>
          <SettingsPage section={section} />
        </PipelineProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function renderPage(section: SettingsSectionId = "audio") {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return render(settingsTree(section));
}

function rerenderPage(view: RenderResult, section: SettingsSectionId) {
  view.rerender(settingsTree(section));
}

async function renderReady(section: SettingsSectionId = "audio") {
  const view = renderPage(section);
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: SETTINGS_SECTION_LABELS[section] }),
    ).toBeInTheDocument(),
  );
  await waitFor(() => {
    expect(eventMocks.handlers.pipelineState).toBeTypeOf("function");
  });
  return view;
}


beforeEach(() => {
  serverSettings = cloneSettings();
  secretFlags = emptySecretStatus();
  eventMocks.handlers.pipelineState = undefined;
  eventMocks.handlers.updateProgress = undefined;
  for (const fn of Object.values(eventMocks.unlisten)) fn.mockClear();

  vi.mocked(getSettings).mockReset().mockImplementation(async () => cloneSettings(serverSettings));
  vi.mocked(patchSettings).mockReset().mockImplementation(async (patch) => {
    serverSettings = applyPatch(serverSettings, patch);
    return cloneSettings(serverSettings);
  });
  vi.mocked(resetSettings).mockReset().mockImplementation(async () => {
    serverSettings = cloneSettings();
    secretFlags = emptySecretStatus();
    return cloneSettings(serverSettings);
  });
  vi.mocked(resetSettingsSection).mockReset().mockImplementation(async (section) => {
    serverSettings = resetSectionState(serverSettings, section);
    return cloneSettings(serverSettings);
  });
  vi.mocked(secretStatus).mockReset().mockImplementation(async () => ({ ...secretFlags }));
  vi.mocked(clearApiKey).mockReset().mockImplementation(async (field) => {
    secretFlags[field] = false;
    return cloneSettings(serverSettings);
  });
  vi.mocked(listAudioDevices)
    .mockReset()
    .mockImplementation(async (kind) => DEVICES[kind]);
  vi.mocked(getPipelineState).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(testAsr)
    .mockReset()
    .mockResolvedValue({ text: "hello world", detectedLanguage: "en" });
  vi.mocked(testTranslation)
    .mockReset()
    .mockResolvedValue({ text: "你好，你好吗？", detectedSource: "en" });
  vi.mocked(appInfo)
    .mockReset()
    .mockResolvedValue({ version: "0.1.0", dataDir: "C:\\Users\\demo\\.shio" });
  vi.mocked(openDataDir).mockReset().mockResolvedValue(undefined);
  vi.mocked(openLogsDir).mockReset().mockResolvedValue(undefined);
  vi.mocked(listWhisperModels).mockReset().mockResolvedValue(cloneModels());
  vi.mocked(downloadWhisperModel)
    .mockReset()
    .mockResolvedValue("C:\\Users\\demo\\.shio\\models\\ggml-base.bin");
  vi.mocked(deleteWhisperModel).mockReset().mockResolvedValue(undefined);
  vi.mocked(toggleOverlay).mockReset().mockResolvedValue(undefined);
  vi.mocked(setOverlayPreset).mockReset().mockImplementation(async (preset) => {
    const next = cloneSettings(serverSettings);
    if (preset === "top-center") {
      next.overlay.x = 580;
      next.overlay.y = 24;
    } else if (preset === "bottom-center") {
      next.overlay.x = 580;
      next.overlay.y = 780;
    } else {
      next.overlay.x = 1136;
      next.overlay.y = 24;
    }
    serverSettings = next;
    return cloneSettings(serverSettings);
  });
  vi.mocked(shortcutStatus).mockReset().mockResolvedValue([]);
  vi.mocked(checkUpdate).mockReset().mockResolvedValue(null);
  vi.mocked(installUpdate).mockReset().mockResolvedValue(undefined);
  vi.mocked(exportDiagnostics)
    .mockReset()
    .mockResolvedValue("C:\\Users\\demo\\.shio\\shio-diagnostics.txt");
  vi.mocked(dataStats).mockReset().mockResolvedValue({ ...DATA_STATS });
  vi.mocked(clearHistory).mockReset().mockResolvedValue(undefined);

  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.message).mockReset();
});

afterEach(() => {
  queryClient?.clear();
  queryClient = undefined;
});

test("renders only the requested section without nav, save or dirty controls", async () => {
  const view = await renderReady("audio");

  expect(screen.queryByRole("navigation", { name: "设置分区" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "保存设置" })).not.toBeInTheDocument();
  expect(screen.queryByText("未保存的更改")).not.toBeInTheDocument();

  expect(screen.getByRole("region", { name: "音频" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "翻译服务" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "恢复本节默认" })).toBeInTheDocument();

  rerenderPage(view, "translation");
  expect(await screen.findByRole("region", { name: "翻译服务" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "音频" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "恢复本节默认" })).toBeInTheDocument();

  rerenderPage(view, "about");
  expect(await screen.findByRole("region", { name: "关于与数据" })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "翻译服务" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "恢复本节默认" })).not.toBeInTheDocument();
});

test("shows settings load error with retry", async () => {
  vi.mocked(getSettings).mockRejectedValueOnce({ kind: "io", message: "读取设置文件失败" });
  renderPage();

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("读取设置文件失败");
  expect(screen.queryByRole("navigation", { name: "设置分区" })).not.toBeInTheDocument();

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(getSettings).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole("region", { name: "音频" })).toBeInTheDocument();
});

test("running notice follows pipeline state events", async () => {
  vi.mocked(getPipelineState).mockResolvedValue(RUNNING_STATE);
  await renderReady();

  expect(await screen.findByText(RUNNING_NOTICE)).toBeInTheDocument();
  expect(getPipelineState).toHaveBeenCalledTimes(1);

  await act(async () => {
    eventMocks.handlers.pipelineState?.(IDLE_STATE);
  });
  expect(screen.queryByText(RUNNING_NOTICE)).not.toBeInTheDocument();

  await act(async () => {
    eventMocks.handlers.pipelineState?.(RUNNING_STATE);
  });
  expect(screen.getByText(RUNNING_NOTICE)).toBeInTheDocument();
});

test("audio source, device and VAD numeric input auto-save patches", async () => {
  await renderReady();
  const user = userEvent.setup();
  const region = () => screen.getByRole("region", { name: "音频" });

  const sourceGroup = within(region()).getByRole("group", { name: "音频来源" });
  await user.click(within(sourceGroup).getByRole("button", { name: "麦克风" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      audio: { source: "microphone", deviceId: null },
    }),
  );
  await waitFor(() => expect(listAudioDevices).toHaveBeenCalledWith("microphone"));
  await waitFor(() =>
    expect(within(sourceGroup).getByRole("button", { name: "麦克风" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );

  const device = within(region()).getByRole("combobox", { name: "输入设备" });
  await waitFor(() => expect(device).toBeEnabled());
  await user.click(device);
  await user.click(await screen.findByRole("option", { name: /麦克风阵列/ }));
  await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ audio: { deviceId: "mic-1" } }));

  const silence = within(region()).getByRole("spinbutton", { name: "静音结束时长" });
  await user.clear(silence);
  await user.type(silence, "900");
  await user.tab();
  await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ audio: { silenceMs: 900 } }));

  const threshold = within(region()).getByRole("spinbutton", { name: "语音检测阈值" });
  await user.clear(threshold);
  await user.type(threshold, "0.55");
  await user.tab();
  await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ audio: { threshold: 0.2 } }));
  expect(threshold).toHaveValue(0.2);
});

test("asr provider, download source and model selection auto-save with ModelManager", async () => {
  vi.mocked(listWhisperModels).mockResolvedValue(
    cloneModels().map((model) => (model.id === "base" ? { ...model, downloaded: true } : model)),
  );
  await renderReady("asr");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "语音识别" });

  await screen.findByRole("listitem", { name: "Base · 142 MB" });
  const sourceGroup = within(region).getByRole("group", { name: "模型下载源" });
  await user.click(within(sourceGroup).getByRole("button", { name: "国内镜像 hf-mirror" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      asr: { local: { downloadSource: "mirror" } },
    }),
  );

  await user.click(screen.getByRole("button", { name: "设为当前 Base · 142 MB" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      asr: { local: { modelPath: "C:\\Users\\demo\\.shio\\models\\ggml-base.bin" } },
    }),
  );
  await waitFor(() =>
    expect(within(region).getByLabelText("当前模型路径")).toHaveValue(
      "C:\\Users\\demo\\.shio\\models\\ggml-base.bin",
    ),
  );

  const providerGroup = within(region).getByRole("group", { name: "识别后端" });
  await user.click(within(providerGroup).getByRole("button", { name: "OpenAI 兼容" }));
  await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ asr: { provider: "openai" } }));
  expect(await within(region).findByLabelText("Base URL")).toBeInTheDocument();
  expect(within(region).getByLabelText("API Key")).toBeInTheDocument();
  expect(within(region).getByLabelText("模型")).toBeInTheDocument();
});

test("asr secret field commits new key, shows configured state, clears key, and tests merged settings", async () => {
  await renderReady("asr");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "语音识别" });
  const providerGroup = within(region).getByRole("group", { name: "识别后端" });
  await user.click(within(providerGroup).getByRole("button", { name: "OpenAI 兼容" }));
  await within(region).findByLabelText("API Key");
  await waitFor(() => expect(within(region).getByText("未配置")).toBeInTheDocument());

  const baseUrl = within(region).getByLabelText("Base URL");
  await user.clear(baseUrl);
  await user.type(baseUrl, "https://asr.example.test/v1");
  await user.tab();
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      asr: { openai: { baseUrl: "https://asr.example.test/v1" } },
    }),
  );

  const apiKey = within(region).getByLabelText("API Key");
  await user.type(apiKey, "sk-secret");
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ asr: { openai: { apiKey: "sk-secret" } } }),
  );
  await waitFor(() => expect(apiKey).toHaveValue(""));
  await waitFor(() => expect(within(region).getByText("已保存")).toBeInTheDocument());

  vi.mocked(testAsr).mockResolvedValueOnce({ text: "merged result", detectedLanguage: "en" });
  await user.click(screen.getByRole("button", { name: "测试识别" }));
  await waitFor(() => expect(testAsr).toHaveBeenCalledTimes(1));
  const passed = vi.mocked(testAsr).mock.calls[0][0];
  expect(passed?.asr.openai.baseUrl).toBe("https://asr.example.test/v1");
  expect(passed?.asr.openai.apiKey).toBe("");
  expect(await within(region).findByText("merged result")).toBeInTheDocument();

  await user.click(within(region).getByRole("button", { name: "清除" }));
  await waitFor(() => expect(clearApiKey).toHaveBeenCalledWith("asrOpenai"));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已清除 API Key"));
  await waitFor(() => expect(within(region).getByText("未配置")).toBeInTheDocument());

  await user.click(within(providerGroup).getByRole("button", { name: "本地 Whisper" }));
  expect(within(region).queryByText("merged result")).not.toBeInTheDocument();
});

test("model download uses current source, reads progress from cache, disables duplicates and survives navigation", async () => {
  const view = await renderReady("asr");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "语音识别" });
  await screen.findByRole("listitem", { name: "Base · 142 MB" });

  const sourceGroup = within(region).getByRole("group", { name: "模型下载源" });
  await user.click(within(sourceGroup).getByRole("button", { name: "国内镜像 hf-mirror" }));
  await waitFor(() =>
    expect(within(sourceGroup).getByRole("button", { name: "国内镜像 hf-mirror" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );

  let resolveDownload!: (path: string) => void;
  vi.mocked(downloadWhisperModel).mockReturnValueOnce(
    new Promise<string>((resolve) => {
      resolveDownload = resolve;
    }),
  );

  await user.click(screen.getByRole("button", { name: "下载 Base · 142 MB" }));
  await waitFor(() =>
    expect(downloadWhisperModel).toHaveBeenCalledWith("base", "mirror"),
  );
  expect(screen.getByRole("button", { name: "下载 Small · 466 MB" })).toBeDisabled();

  await act(async () => {
    queryClient!.setQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY, {
      base: { name: "base", downloaded: 50 * 1024 * 1024, total: 142 * 1024 * 1024, done: false },
    });
  });

  const progress = await screen.findByRole("progressbar", { name: "Base · 142 MB 下载进度" });
  await waitFor(() => expect(progress).toHaveAttribute("aria-valuenow", "35"));
  expect(screen.getByText("该模型正在下载中")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "下载 Small · 466 MB" })).toBeDisabled();

  // 切换分区后再回来，进度仍来自查询缓存。
  rerenderPage(view, "audio");
  expect(await screen.findByRole("region", { name: "音频" })).toBeInTheDocument();
  rerenderPage(view, "asr");
  expect(await screen.findByRole("region", { name: "语音识别" })).toBeInTheDocument();
  expect(screen.getByRole("progressbar", { name: "Base · 142 MB 下载进度" })).toHaveAttribute(
    "aria-valuenow",
    "35",
  );
  expect(screen.getByRole("button", { name: "下载 Small · 466 MB" })).toBeDisabled();

  vi.mocked(listWhisperModels).mockResolvedValue(
    cloneModels().map((model) => (model.id === "base" ? { ...model, downloaded: true } : model)),
  );
  await act(async () => {
    resolveDownload("C:\\Users\\demo\\.shio\\models\\ggml-base.bin");
  });
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("Base · 142 MB")),
  );
  await waitFor(() =>
    expect(
      queryClient!.getQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY),
    ).toEqual({}),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "下载 Small · 466 MB" })).toBeEnabled(),
  );
});

test("download failure shows toast and re-enables download; delete model confirms", async () => {
  vi.mocked(downloadWhisperModel).mockRejectedValueOnce({
    kind: "provider",
    message: "whisper_download: HTTP 503",
  });
  await renderReady("asr");
  const user = userEvent.setup();
  await screen.findByRole("listitem", { name: "Base · 142 MB" });

  await user.click(screen.getByRole("button", { name: "下载 Base · 142 MB" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("whisper_download: HTTP 503")),
  );
  expect(screen.getByRole("button", { name: "下载 Base · 142 MB" })).toBeEnabled();

  await user.click(screen.getByRole("button", { name: "删除 Tiny · 75 MB" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("删除模型")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
  await waitFor(() => expect(deleteWhisperModel).toHaveBeenCalledWith("tiny"));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("translation provider, target language, glossary and test translation auto-save", async () => {
  await renderReady("translation");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "翻译服务" });

  expect(within(region).getByRole("combobox", { name: "翻译服务" })).toHaveTextContent(
    "Google 翻译",
  );
  expect(within(region).queryByLabelText("API Key")).not.toBeInTheDocument();

  await user.click(within(region).getByRole("combobox", { name: "目标语言" }));
  await user.click(await screen.findByRole("option", { name: "日本語" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ translation: { targetLanguage: "ja" } }),
  );

  await user.click(within(region).getByRole("combobox", { name: "翻译服务" }));
  await user.click(await screen.findByRole("option", { name: "DeepL" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ translation: { provider: "deepl" } }),
  );
  expect(await within(region).findByLabelText("DeepL API Key")).toBeInTheDocument();
  expect(within(region).getByRole("switch", { name: "使用 DeepL Pro" })).toBeInTheDocument();
  expect(within(region).queryByText(/DeepL 不支持当前目标语言/)).not.toBeInTheDocument();

  await user.click(within(region).getByRole("combobox", { name: "目标语言" }));
  await user.click(await screen.findByRole("option", { name: "ไทย" }));
  await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ translation: { targetLanguage: "th" } }));
  expect(await within(region).findByText(/DeepL 不支持当前目标语言/)).toBeInTheDocument();

  const key = within(region).getByLabelText("DeepL API Key");
  await user.type(key, "deepl-secret");
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      translation: { deepl: { apiKey: "deepl-secret" } },
    }),
  );
  await waitFor(() => expect(key).toHaveValue(""));
  await waitFor(() => expect(within(region).getByText("已保存")).toBeInTheDocument());

  const glossary = within(region).getByLabelText("术语表");
  await user.type(glossary, "Hello = 你好");
  vi.mocked(testTranslation).mockResolvedValueOnce({ text: "你好世界", detectedSource: "en" });
  await user.click(screen.getByRole("button", { name: "测试翻译" }));
  await waitFor(() => expect(testTranslation).toHaveBeenCalledTimes(1));
  const [text, passed] = vi.mocked(testTranslation).mock.calls[0];
  expect(text).toBe("Hello, how are you?");
  expect(passed?.translation.glossary).toBe("Hello = 你好");
  expect(passed?.translation.provider).toBe("deepl");
  expect(passed?.translation.targetLanguage).toBe("th");
  expect(await within(region).findByText("你好世界")).toBeInTheDocument();

  await user.click(within(region).getByRole("combobox", { name: "翻译服务" }));
  await user.click(await screen.findByRole("option", { name: "Google 翻译" }));
  await waitFor(() =>
    expect(within(region).queryByText("你好世界")).not.toBeInTheDocument(),
  );

  vi.mocked(testTranslation).mockRejectedValueOnce({ kind: "provider", message: "deepl: HTTP 403" });
  await user.click(screen.getByRole("button", { name: "测试翻译" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("deepl: HTTP 403")),
  );
  expect(await within(region).findByText(/deepl: HTTP 403/)).toBeInTheDocument();
});

test("overlay numeric input, sliders, contrast, switches, presets and toggle auto-save", async () => {
  await renderReady("overlay");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "悬浮窗" });

  const width = within(region).getByRole("spinbutton", { name: "宽度" });
  await user.clear(width);
  await user.type(width, "900");
  await user.tab();
  await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ overlay: { width: 900 } }));
  await waitFor(() =>
    expect(within(region).getByRole("slider", { name: "宽度" })).toHaveAttribute(
      "aria-valuenow",
      "900",
    ),
  );

  const heightSlider = within(region).getByRole("slider", { name: "高度" });
  expect(heightSlider).toHaveAttribute("aria-valuenow", "260");
  heightSlider.focus();
  await user.keyboard("{ArrowRight}");
  expect(heightSlider).toHaveAttribute("aria-valuenow", "270");
  await waitFor(
    () => expect(patchSettings).toHaveBeenCalledWith({ overlay: { height: 270 } }),
    { timeout: 1500 },
  );

  const contrastGroup = within(region).getByRole("group", { name: "对比度" });
  await user.click(within(contrastGroup).getByRole("button", { name: "高对比" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ overlay: { contrast: "high" } }),
  );

  const showOriginal = within(region).getByRole("switch", { name: "显示原文" });
  expect(showOriginal).toBeChecked();
  await user.click(showOriginal);
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ overlay: { showOriginal: false } }),
  );
  await waitFor(() => expect(showOriginal).not.toBeChecked());

  const presetGroup = within(region).getByRole("group", { name: "位置预设" });
  for (const name of ["顶部居中", "底部居中", "右上角"]) {
    expect(within(presetGroup).getByRole("button", { name })).toBeEnabled();
  }
  await user.click(within(presetGroup).getByRole("button", { name: "顶部居中" }));
  await waitFor(() => expect(setOverlayPreset).toHaveBeenCalledWith("top-center"));
  await waitFor(() =>
    expect(queryClient!.getQueryData<Settings>(SETTINGS_QUERY_KEY)?.overlay.x).toBe(580),
  );

  await user.click(within(region).getByRole("button", { name: "显示/隐藏悬浮窗" }));
  await waitFor(() => expect(toggleOverlay).toHaveBeenCalledTimes(1));
});

test("appearance theme, main window size external sync, close behavior and launch at login auto-save", async () => {
  await renderReady("appearance");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "外观与行为" });

  const themeGroup = within(region).getByRole("group", { name: "外观主题" });
  expect(screen.getAllByRole("group", { name: "外观主题" })).toHaveLength(1);
  await user.click(within(themeGroup).getByRole("button", { name: "深色" }));
  await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ general: { theme: "dark" } }));
  await waitFor(() =>
    expect(within(themeGroup).getByRole("button", { name: "深色" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );

  const closeGroup = within(region).getByRole("group", { name: "关闭主窗口时" });
  await user.click(within(closeGroup).getByRole("button", { name: "退出程序" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ general: { closeBehavior: "quit" } }),
  );

  const launchSwitch = within(region).getByRole("switch", { name: "开机自动启动" });
  expect(launchSwitch).not.toBeChecked();
  await user.click(launchSwitch);
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ general: { launchAtLogin: true } }),
  );
  await waitFor(() => expect(launchSwitch).toBeChecked());

  const widthSlider = within(region).getByRole("slider", { name: "主窗口宽度" });
  const heightSlider = within(region).getByRole("slider", { name: "主窗口高度" });
  expect(within(region).getByText(/立即调整主窗口尺寸/)).toBeInTheDocument();

  // 外部 settings-changed 写入缓存（非编辑状态）：同步本地显示。
  const external = cloneSettings();
  external.general.mainWindowWidth = 1200;
  external.general.mainWindowHeight = 760;
  act(() => {
    queryClient!.setQueryData(SETTINGS_QUERY_KEY, external);
  });
  await waitFor(() => expect(widthSlider).toHaveAttribute("aria-valuenow", "1200"));
  expect(heightSlider).toHaveAttribute("aria-valuenow", "760");

  // 本地编辑进行中：外部尺寸变化不覆盖本地编辑。
  widthSlider.focus();
  await user.keyboard("{ArrowRight}");
  expect(widthSlider).toHaveAttribute("aria-valuenow", "1220");
  const externalWhileEditing = cloneSettings(external);
  externalWhileEditing.general.mainWindowWidth = 1400;
  externalWhileEditing.general.mainWindowHeight = 800;
  await act(async () => {
    queryClient!.setQueryData(SETTINGS_QUERY_KEY, externalWhileEditing);
  });
  expect(widthSlider).toHaveAttribute("aria-valuenow", "1220");
  await waitFor(() => expect(heightSlider).toHaveAttribute("aria-valuenow", "800"));
  await waitFor(
    () => expect(patchSettings).toHaveBeenCalledWith({ general: { mainWindowWidth: 1220 } }),
    { timeout: 1500 },
  );

  const heightInput = within(region).getByRole("spinbutton", { name: "主窗口高度" });
  await user.clear(heightInput);
  await user.type(heightInput, "700");
  await user.tab();
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ general: { mainWindowHeight: 700 } }),
  );
});

test("shortcuts record, Esc cancel, Backspace clear, clear button, duplicate validation and window shortcuts", async () => {
  await renderReady("shortcuts");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "快捷键" });

  expect(within(region).getByRole("group", { name: "开始/停止翻译" })).toBeInTheDocument();
  expect(within(region).getByRole("group", { name: "暂停/继续翻译" })).toBeInTheDocument();
  expect(within(region).getByRole("group", { name: "显示/隐藏悬浮字幕窗" })).toBeInTheDocument();
  expect(within(region).getByRole("group", { name: "显示/隐藏原文" })).toBeInTheDocument();
  expect(within(region).getByRole("group", { name: "切换点击穿透" })).toBeInTheDocument();
  expect(within(region).getByText("Ctrl+K")).toBeInTheDocument();
  expect(within(region).getByText("Ctrl+1")).toBeInTheDocument();
  expect(within(region).getByText("Ctrl+2")).toBeInTheDocument();
  expect(within(region).getByText("Ctrl+3")).toBeInTheDocument();

  const pauseRow = () => within(region).getByRole("group", { name: "暂停/继续翻译" });
  await user.click(within(pauseRow()).getByRole("button", { name: "修改" }));
  expect(within(pauseRow()).getByText(/请按下新的快捷键/)).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(within(pauseRow()).queryByText(/请按下新的快捷键/)).not.toBeInTheDocument();
  expect(patchSettings).not.toHaveBeenCalled();

  await user.click(within(pauseRow()).getByRole("button", { name: "修改" }));
  await user.keyboard("{Control>}{Shift>}h{/Shift}{/Control}");
  const validation = await within(region).findByRole("alert");
  expect(validation).toHaveTextContent("暂停/继续翻译");
  expect(validation).toHaveTextContent("显示/隐藏悬浮字幕窗");
  expect(validation).toHaveTextContent("快捷键冲突");
  expect(patchSettings).not.toHaveBeenCalled();

  await user.click(within(pauseRow()).getByRole("button", { name: "修改" }));
  await user.keyboard("{Control>}{Shift>}k{/Shift}{/Control}");
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      general: { shortcuts: { togglePause: "Ctrl+Shift+K" } },
    }),
  );
  await waitFor(() => expect(within(pauseRow()).getByText("K")).toBeInTheDocument());

  const originalRow = () => within(region).getByRole("group", { name: "显示/隐藏原文" });
  await user.click(within(originalRow()).getByRole("button", { name: "修改" }));
  await user.keyboard("{Backspace}");
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      general: { shortcuts: { toggleOriginal: "" } },
    }),
  );
  await waitFor(() => expect(within(originalRow()).getByText("未绑定")).toBeInTheDocument());

  const sessionRow = () => within(region).getByRole("group", { name: "开始/停止翻译" });
  await user.click(within(sessionRow()).getByRole("button", { name: "清除" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      general: { shortcuts: { toggleSession: "" } },
    }),
  );
  await waitFor(() => expect(within(sessionRow()).getByText("未绑定")).toBeInTheDocument());
});

test("shortcut registration failures show warning with accelerator and error", async () => {
  vi.mocked(shortcutStatus).mockResolvedValue([
    {
      action: "toggleSession",
      accelerator: "Ctrl+Shift+Space",
      registered: false,
      error: "HotKey already registered",
    },
    { action: "toggleOverlay", accelerator: "Ctrl+Shift+H", registered: false, error: null },
    { action: "togglePause", accelerator: "Ctrl+Shift+P", registered: true, error: null },
  ]);
  await renderReady("shortcuts");
  const region = screen.getByRole("region", { name: "快捷键" });

  const alert = await within(region).findByRole("alert");
  expect(alert).toHaveTextContent("Ctrl+Shift+Space");
  expect(alert).toHaveTextContent("HotKey already registered");
  expect(alert).toHaveTextContent("可能被其他程序占用");
  expect(alert).not.toHaveTextContent("Ctrl+Shift+H");
  expect(alert).not.toHaveTextContent("Ctrl+Shift+P");
});

test("per-section reset confirms in dialog and calls resetSettingsSection for the active section", async () => {
  const view = await renderReady("translation");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "翻译服务" });

  await user.click(screen.getByRole("combobox", { name: "翻译服务" }));
  await user.click(await screen.findByRole("option", { name: "DeepL" }));
  await waitFor(() =>
    expect(within(region).getByRole("combobox", { name: "翻译服务" })).toHaveTextContent("DeepL"),
  );

  await user.click(screen.getByRole("button", { name: "恢复本节默认" }));
  let dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("恢复本节默认")).toBeInTheDocument();
  expect(within(dialog).getByText(/翻译服务/)).toBeInTheDocument();
  expect(resetSettingsSection).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(resetSettingsSection).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "恢复本节默认" }));
  dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认恢复" }));
  await waitFor(() => expect(resetSettingsSection).toHaveBeenCalledWith("translation"));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("翻译服务")),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() =>
    expect(within(region).getByRole("combobox", { name: "翻译服务" })).toHaveTextContent(
      "Google 翻译",
    ),
  );

  rerenderPage(view, "appearance");
  expect(await screen.findByRole("region", { name: "外观与行为" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "恢复本节默认" }));
  dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认恢复" }));
  await waitFor(() => expect(resetSettingsSection).toHaveBeenCalledWith("appearance"));
});

test("about section shows app info, data stats, opens directories, exports diagnostics and reopens onboarding", async () => {
  await renderReady("about");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "关于与数据" });

  expect(await within(region).findByText("v0.1.0")).toBeInTheDocument();
  expect(within(region).getByText("C:\\Users\\demo\\.shio")).toBeInTheDocument();

  const stats = await within(region).findByTestId("data-stats");
  expect(within(stats).getByText("2.0 MB")).toBeInTheDocument();
  expect(within(stats).getByText("500.0 MB")).toBeInTheDocument();
  expect(within(stats).getByText("5")).toBeInTheDocument();
  expect(within(stats).getByText("120")).toBeInTheDocument();

  await user.click(within(region).getByRole("button", { name: "打开数据目录" }));
  await waitFor(() => expect(openDataDir).toHaveBeenCalledTimes(1));

  await user.click(within(region).getByRole("button", { name: "打开日志目录" }));
  await waitFor(() => expect(openLogsDir).toHaveBeenCalledTimes(1));

  await user.click(within(region).getByRole("button", { name: "导出诊断信息" }));
  await waitFor(() => expect(exportDiagnostics).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining("C:\\Users\\demo\\.shio\\shio-diagnostics.txt"),
    ),
  );
  vi.mocked(exportDiagnostics).mockResolvedValueOnce(null);
  await user.click(within(region).getByRole("button", { name: "导出诊断信息" }));
  await waitFor(() => expect(toast.message).toHaveBeenCalledWith(expect.stringContaining("取消")));

  await user.click(within(region).getByRole("button", { name: "重新打开使用引导" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ general: { onboarded: false } }),
  );
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith("已重新打开使用引导"),
  );
  await waitFor(() =>
    expect(queryClient!.getQueryData<Settings>(SETTINGS_QUERY_KEY)?.general.onboarded).toBe(false),
  );
});

test("about section checks and installs updates with progress", async () => {
  vi.mocked(checkUpdate).mockResolvedValueOnce({
    version: "0.2.0",
    currentVersion: "0.1.0",
    date: "2026-12-26",
    body: "修复若干问题",
  });
  await renderReady("about");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "关于与数据" });
  await within(region).findByText("v0.1.0");

  await user.click(within(region).getByRole("button", { name: "检查更新" }));
  const panel = await within(region).findByTestId("update-panel");
  expect(within(panel).getByText("发现新版本 v0.2.0")).toBeInTheDocument();
  expect(within(panel).getByText(/2026-12-26/)).toBeInTheDocument();
  expect(within(panel).getByText("修复若干问题")).toBeInTheDocument();

  let resolveInstall!: () => void;
  vi.mocked(installUpdate).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      resolveInstall = resolve;
    }),
  );
  await user.click(within(panel).getByRole("button", { name: "立即更新" }));
  await waitFor(() => expect(installUpdate).toHaveBeenCalledTimes(1));
  expect(within(panel).getByRole("button", { name: "立即更新" })).toBeDisabled();

  await act(async () => {
    eventMocks.handlers.updateProgress?.({ downloaded: 50, total: 100 });
  });
  expect(within(panel).getByRole("progressbar", { name: "更新下载进度" })).toHaveAttribute(
    "aria-valuenow",
    "50",
  );

  await act(async () => {
    resolveInstall();
  });
  await waitFor(() => expect(within(panel).getByText(/更新已安装/)).toBeInTheDocument());

  vi.mocked(checkUpdate).mockRejectedValueOnce({ kind: "network", message: "无法连接更新服务" });
  await user.click(within(region).getByRole("button", { name: "检查更新" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("无法连接更新服务")),
  );
  vi.mocked(checkUpdate).mockResolvedValueOnce(null);
  await user.click(within(region).getByRole("button", { name: "检查更新" }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已是最新版本"));
  expect(within(region).queryByTestId("update-panel")).not.toBeInTheDocument();
});

test("about section clears history with confirm, disabled while running, and global reset confirms", async () => {
  await renderReady("about");
  const user = userEvent.setup();
  const region = screen.getByRole("region", { name: "关于与数据" });

  const invalidateSpy = vi.spyOn(queryClient!, "invalidateQueries");
  await user.click(within(region).getByRole("button", { name: "清空历史" }));
  let dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("清空历史记录")).toBeInTheDocument();
  expect(clearHistory).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

  await user.click(within(region).getByRole("button", { name: "清空历史" }));
  dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
  await waitFor(() => expect(clearHistory).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("历史记录已清空"));
  expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["sessions"] });
  expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["history-search"] });
  expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["session-segments"] });

  await act(async () => {
    eventMocks.handlers.pipelineState?.(RUNNING_STATE);
  });
  await waitFor(() =>
    expect(within(region).getByRole("button", { name: "清空历史" })).toBeDisabled(),
  );
  await act(async () => {
    eventMocks.handlers.pipelineState?.(IDLE_STATE);
  });
  await waitFor(() =>
    expect(within(region).getByRole("button", { name: "清空历史" })).toBeEnabled(),
  );

  await user.click(within(region).getByRole("button", { name: "恢复默认设置" }));
  dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("恢复默认设置")).toBeInTheDocument();
  expect(within(dialog).getByText(/API 密钥/)).toBeInTheDocument();
  expect(within(dialog).getByText(/模型路径/)).toBeInTheDocument();
  expect(within(dialog).getByText(/悬浮窗位置/)).toBeInTheDocument();
  expect(within(dialog).getByText(/主窗口尺寸/)).toBeInTheDocument();
  expect(within(dialog).getByText(/快捷键/)).toBeInTheDocument();
  expect(resetSettings).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

  await user.click(within(region).getByRole("button", { name: "恢复默认设置" }));
  dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认恢复" }));
  await waitFor(() => expect(resetSettings).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已恢复默认设置"));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() =>
    expect(queryClient!.getQueryData<Settings>(SETTINGS_QUERY_KEY)?.general.theme).toBe("system"),
  );
});
