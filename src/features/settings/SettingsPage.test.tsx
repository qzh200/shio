import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PipelineProvider } from "@/features/live/usePipeline";
import {
  checkUpdate,
  exportDiagnostics,
  installUpdate,
  shortcutStatus,
} from "@/lib/api/app";
import { setOverlayPreset, toggleOverlay } from "@/lib/api/overlay";
import {
  deleteWhisperModel,
  downloadWhisperModel,
  engineReadiness,
  listWhisperModels,
} from "@/lib/api/providers";
import {
  appInfo,
  getPipelineState,
  listAudioDevices,
  openDataDir,
  startSession,
  stopSession,
  testAsr,
  testTranslation,
} from "@/lib/api/session";
import { getSettings, resetSettings, saveSettings } from "@/lib/api/settings";
import type {
  AudioDeviceInfo,
  AudioSourceKind,
  EngineReadiness,
  ModelDownloadPayload,
  PipelineState,
  Settings,
  UpdateProgressPayload,
  WhisperModelStatus,
} from "@/types";
import { SettingsPage, type SettingsFocusRequest } from "./SettingsPage";

const eventMocks = vi.hoisted(() => ({
  handlers: {} as {
    settingsChanged?: (payload: Settings) => void;
    modelDownload?: (payload: ModelDownloadPayload) => void;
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
  },
}));

vi.mock("@/lib/api/events", () => ({
  onSettingsChanged: vi.fn((cb: (payload: Settings) => void) => {
    eventMocks.handlers.settingsChanged = cb;
    return Promise.resolve(eventMocks.unlisten.settingsChanged);
  }),
  onModelDownload: vi.fn((cb: (payload: ModelDownloadPayload) => void) => {
    eventMocks.handlers.modelDownload = cb;
    return Promise.resolve(eventMocks.unlisten.modelDownload);
  }),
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
}));

vi.mock("@/lib/api/app", () => ({
  shortcutStatus: vi.fn(),
  checkUpdate: vi.fn(),
  installUpdate: vi.fn(),
  exportDiagnostics: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  resetSettings: vi.fn(),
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
  engineReadiness: vi.fn(),
}));

vi.mock("@/lib/api/overlay", () => ({
  showOverlay: vi.fn(),
  hideOverlay: vi.fn(),
  toggleOverlay: vi.fn(),
  setOverlayPreset: vi.fn(),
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
    llm: { baseUrl: "http://localhost:11434/v1", apiKey: "", model: "qwen3:4b-instruct-2507-q4_K_M" },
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

const READY_READINESS: EngineReadiness = {
  asr: { ready: true, detail: "本地 Whisper 模型已就绪" },
  translation: { ready: true, detail: "Google 翻译（免费端点）" },
  issues: [],
};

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

const RUNNING_NOTICE = "会话进行中：悬浮窗外观立即生效，其余设置下次开始会话时生效";

function cloneSettings(): Settings {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Settings;
}

function cloneModels(): WhisperModelStatus[] {
  return MODELS.map((model) => ({ ...model }));
}

let queryClient: QueryClient | undefined;

function renderPage(focusSection?: SettingsFocusRequest | null) {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <PipelineProvider>
          <SettingsPage focusSection={focusSection} />
        </PipelineProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

async function renderReady(focusSection?: SettingsFocusRequest | null) {
  const view = renderPage(focusSection);
  await waitFor(() => {
    expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled();
  });
  await waitFor(() => {
    expect(screen.getByRole("combobox", { name: "输入设备" })).toBeEnabled();
  });
  await waitFor(() => {
    expect(screen.getByRole("listitem", { name: "Base · 142 MB" })).toBeInTheDocument();
  });
  await waitFor(() => {
    expect(eventMocks.handlers.settingsChanged).toBeTypeOf("function");
    expect(eventMocks.handlers.modelDownload).toBeTypeOf("function");
    expect(eventMocks.handlers.pipelineState).toBeTypeOf("function");
    expect(eventMocks.handlers.updateProgress).toBeTypeOf("function");
  });
  return view;
}

function translationRegion() {
  return screen.getByRole("region", { name: "翻译服务" });
}

beforeEach(() => {
  eventMocks.handlers.settingsChanged = undefined;
  eventMocks.handlers.modelDownload = undefined;
  eventMocks.handlers.pipelineState = undefined;
  eventMocks.handlers.updateProgress = undefined;
  for (const fn of Object.values(eventMocks.unlisten)) fn.mockClear();

  vi.mocked(getSettings).mockReset().mockResolvedValue(cloneSettings());
  vi.mocked(saveSettings)
    .mockReset()
    .mockImplementation(async (next) => next);
  vi.mocked(resetSettings).mockReset().mockResolvedValue(cloneSettings());
  vi.mocked(listAudioDevices)
    .mockReset()
    .mockImplementation(async (kind) => DEVICES[kind]);
  vi.mocked(getPipelineState).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(startSession).mockReset().mockResolvedValue(RUNNING_STATE);
  vi.mocked(stopSession).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(testAsr)
    .mockReset()
    .mockResolvedValue({ text: "hello world", detectedLanguage: "en" });
  vi.mocked(testTranslation)
    .mockReset()
    .mockResolvedValue({ text: "你好，你好吗？", detectedSource: "en" });
  vi.mocked(appInfo)
    .mockReset()
    .mockResolvedValue({ version: "0.1.0", dataDir: "C:\\Users\\demo\\.shio" });
  vi.mocked(listWhisperModels).mockReset().mockResolvedValue(cloneModels());
  vi.mocked(downloadWhisperModel)
    .mockReset()
    .mockResolvedValue("C:\\Users\\demo\\.shio\\models\\ggml-base.bin");
  vi.mocked(deleteWhisperModel).mockReset().mockResolvedValue(undefined);
  vi.mocked(engineReadiness).mockReset().mockResolvedValue({ ...READY_READINESS });
  vi.mocked(openDataDir).mockReset().mockResolvedValue(undefined);
  vi.mocked(toggleOverlay).mockReset().mockResolvedValue(undefined);
  vi.mocked(setOverlayPreset).mockReset().mockImplementation(async (preset) => {
    const next = cloneSettings();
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
    return next;
  });
  vi.mocked(shortcutStatus).mockReset().mockResolvedValue([]);
  vi.mocked(checkUpdate).mockReset().mockResolvedValue(null);
  vi.mocked(installUpdate).mockReset().mockResolvedValue(undefined);
  vi.mocked(exportDiagnostics)
    .mockReset()
    .mockResolvedValue("C:\\Users\\demo\\.shio\\shio-diagnostics.txt");

  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.message).mockReset();
});

afterEach(() => {
  queryClient?.clear();
  queryClient = undefined;
});

test("renders google provider by default without api key field", async () => {
  await renderReady();
  const translation = translationRegion();

  expect(within(translation).getByRole("combobox", { name: "翻译服务" })).toHaveTextContent(
    "Google 翻译",
  );
  expect(within(translation).getByRole("combobox", { name: "源语言" })).toHaveTextContent(
    "自动检测",
  );
  expect(within(translation).getByRole("combobox", { name: "目标语言" })).toHaveTextContent(
    "简体中文",
  );
  expect(within(translation).queryByLabelText("API Key")).not.toBeInTheDocument();
  expect(screen.queryByText(RUNNING_NOTICE)).not.toBeInTheDocument();
});

test("switching translation provider reveals its fields", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(within(translationRegion()).getByRole("combobox", { name: "翻译服务" }));
  await user.click(await screen.findByRole("option", { name: "DeepL" }));

  expect(within(translationRegion()).getByLabelText("DeepL API Key")).toBeInTheDocument();
  expect(within(translationRegion()).getByRole("switch", { name: "使用 DeepL Pro" })).toBeInTheDocument();
  expect(within(translationRegion()).queryByLabelText("API Key")).not.toBeInTheDocument();

  await user.click(within(translationRegion()).getByRole("combobox", { name: "翻译服务" }));
  await user.click(await screen.findByRole("option", { name: "Microsoft Translator" }));
  expect(within(translationRegion()).getByLabelText("API Key")).toBeInTheDocument();
  expect(within(translationRegion()).getByLabelText("区域")).toBeInTheDocument();
  expect(within(translationRegion()).queryByLabelText("DeepL API Key")).not.toBeInTheDocument();

  await user.click(within(translationRegion()).getByRole("combobox", { name: "翻译服务" }));
  await user.click(await screen.findByRole("option", { name: "LLM (OpenAI 兼容)" }));
  expect(within(translationRegion()).getByLabelText("Base URL")).toBeInTheDocument();
  expect(within(translationRegion()).getByLabelText("模型")).toBeInTheDocument();
  expect(within(translationRegion()).getByLabelText("API Key")).toBeInTheDocument();

  await user.click(within(translationRegion()).getByRole("combobox", { name: "翻译服务" }));
  await user.click(await screen.findByRole("option", { name: "LibreTranslate" }));
  expect(within(translationRegion()).getByLabelText("Base URL")).toBeInTheDocument();
  expect(within(translationRegion()).getByLabelText("API Key")).toBeInTheDocument();
  expect(within(translationRegion()).queryByLabelText("模型")).not.toBeInTheDocument();
});

test("save sends updated provider and target language", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(within(translationRegion()).getByRole("combobox", { name: "目标语言" }));
  await user.click(await screen.findByRole("option", { name: "日本語" }));

  await user.click(within(translationRegion()).getByRole("combobox", { name: "翻译服务" }));
  await user.click(await screen.findByRole("option", { name: "DeepL" }));

  await user.click(screen.getByRole("button", { name: "保存设置" }));

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.translation.provider).toBe("deepl");
  expect(next.translation.targetLanguage).toBe("ja");
  expect(next.translation.sourceLanguage).toBe("auto");
  expect(next.audio).toEqual(DEFAULT_SETTINGS.audio);
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("设置已保存")),
  );
});

test("save button is disabled while clean and re-disables after saving", async () => {
  await renderReady();
  const user = userEvent.setup();
  const saveButton = () => screen.getByRole("button", { name: "保存设置" });
  const nav = screen.getByRole("navigation", { name: "设置分区" });
  const generalNav = within(nav).getByRole("button", { name: "通用" });
  const translationNav = within(nav).getByRole("button", { name: "翻译服务" });

  expect(saveButton()).toBeDisabled();
  expect(generalNav).not.toHaveAttribute("data-dirty", "true");

  const themeGroup = screen.getByRole("group", { name: "外观主题" });
  await user.click(within(themeGroup).getByRole("button", { name: "深色" }));
  expect(saveButton()).toBeEnabled();
  expect(generalNav).toHaveAttribute("data-dirty", "true");
  expect(translationNav).not.toHaveAttribute("data-dirty", "true");

  await user.click(saveButton());
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(saveButton()).toBeDisabled());
  expect(generalNav).not.toHaveAttribute("data-dirty", "true");
});

test("shows notice when session is running and follows pipeline-state events", async () => {
  vi.mocked(getPipelineState).mockResolvedValue(RUNNING_STATE);
  await renderReady();

  await waitFor(() => expect(screen.getByText(RUNNING_NOTICE)).toBeInTheDocument());
  // 初始状态由共享 PipelineProvider 同步一次，SettingsPage 不再额外调用 pipeline_state。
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

test("renders settings when initial pipeline_state sync fails", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getPipelineState).mockRejectedValueOnce({ kind: "io", message: "状态读取失败" });
  try {
    await renderReady();

    expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled();
    expect(screen.queryByText(RUNNING_NOTICE)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(getPipelineState).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalled();
  } finally {
    consoleError.mockRestore();
  }
});

test("save validation error surfaces message", async () => {
  await renderReady();
  vi.mocked(saveSettings).mockRejectedValueOnce({
    kind: "validation",
    message: "不透明度必须在 0.2 到 1.0 之间",
  });
  const user = userEvent.setup();

  const themeGroup = screen.getByRole("group", { name: "外观主题" });
  await user.click(within(themeGroup).getByRole("button", { name: "深色" }));
  await user.click(screen.getByRole("button", { name: "保存设置" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("不透明度必须在 0.2 到 1.0 之间"),
    ),
  );
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("不透明度必须在 0.2 到 1.0 之间");
  expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
});

test("test translation button shows result", async () => {
  await renderReady();
  const user = userEvent.setup();
  const glossary = within(translationRegion()).getByLabelText("术语表");
  await user.type(glossary, "Hello = 你好");
  vi.mocked(testTranslation).mockResolvedValueOnce({ text: "你好世界", detectedSource: "en" });

  await user.click(screen.getByRole("button", { name: "测试翻译" }));

  await waitFor(() => expect(testTranslation).toHaveBeenCalledTimes(1));
  const [text, passed] = vi.mocked(testTranslation).mock.calls[0];
  expect(text).toBe("Hello, how are you?");
  expect(passed?.translation.glossary).toBe("Hello = 你好");
  expect(passed?.translation.provider).toBe("google");
  expect(await screen.findByText("你好世界")).toBeInTheDocument();
});

test("test translation failure shows toast and inline error", async () => {
  await renderReady();
  vi.mocked(testTranslation).mockRejectedValueOnce({
    kind: "provider",
    message: "deepl: HTTP 403",
  });
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "测试翻译" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("deepl: HTTP 403")),
  );
  expect(await screen.findByText(/deepl: HTTP 403/)).toBeInTheDocument();
});

test("reset defaults confirms in dialog before calling resetSettings", async () => {
  await renderReady();
  await waitFor(() => expect(shortcutStatus).toHaveBeenCalledTimes(1));
  const user = userEvent.setup();

  const themeGroup = screen.getByRole("group", { name: "外观主题" });
  await user.click(within(themeGroup).getByRole("button", { name: "深色" }));
  expect(within(themeGroup).getByRole("button", { name: "深色" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await user.click(screen.getByRole("button", { name: "恢复默认" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("恢复默认设置")).toBeInTheDocument();
  expect(within(dialog).getByText(/API 密钥/)).toBeInTheDocument();
  expect(within(dialog).getByText(/模型路径/)).toBeInTheDocument();
  expect(within(dialog).getByText(/悬浮窗位置/)).toBeInTheDocument();
  expect(within(dialog).getByText(/快捷键/)).toBeInTheDocument();
  expect(resetSettings).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(resetSettings).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "恢复默认" }));
  const confirmDialog = await screen.findByRole("dialog");
  await user.click(within(confirmDialog).getByRole("button", { name: "确认恢复" }));

  await waitFor(() => expect(resetSettings).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("恢复默认")),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(shortcutStatus).toHaveBeenCalledTimes(2));
  expect(
    within(screen.getByRole("group", { name: "外观主题" })).getByRole("button", {
      name: "跟随系统",
    }),
  ).toHaveAttribute("aria-pressed", "true");

  expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled();
});

test("shows error state with retry when settings fail to load", async () => {
  vi.mocked(getSettings).mockRejectedValueOnce({ kind: "io", message: "读取设置文件失败" });
  renderPage();

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("读取设置文件失败");
  expect(screen.queryByRole("button", { name: "保存设置" })).not.toBeInTheDocument();

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "重试" }));

  await waitFor(() => expect(getSettings).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole("button", { name: "保存设置" })).toBeDisabled();
});

test("external settings-changed event updates draft", async () => {
  await renderReady();
  const next = cloneSettings();
  next.general.theme = "dark";

  await act(async () => {
    eventMocks.handlers.settingsChanged?.(next);
  });

  const themeGroup = screen.getByRole("group", { name: "外观主题" });
  await waitFor(() =>
    expect(within(themeGroup).getByRole("button", { name: "深色" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );

  expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled();
  expect(screen.queryByText("未保存的更改")).not.toBeInTheDocument();
});

test("external main-window resize updates draft sizes without losing other unsaved edits", async () => {
  await renderReady();
  const user = userEvent.setup();
  const themeGroup = screen.getByRole("group", { name: "外观主题" });
  await user.click(within(themeGroup).getByRole("button", { name: "深色" }));

  const next = cloneSettings();
  next.general.mainWindowWidth = 1200;
  next.general.mainWindowHeight = 760;

  await act(async () => {
    eventMocks.handlers.settingsChanged?.(next);
  });

  expect(within(themeGroup).getByRole("button", { name: "深色" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const width = screen.getByRole("slider", { name: "主窗口宽度" });
  const height = screen.getByRole("slider", { name: "主窗口高度" });
  expect(width).toHaveAttribute("aria-valuenow", "1200");
  expect(height).toHaveAttribute("aria-valuenow", "760");
  expect(queryClient!.getQueryData<Settings>(["settings"])?.general.mainWindowWidth).toBe(1200);

  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const saved = vi.mocked(saveSettings).mock.calls[0][0];
  expect(saved.general.theme).toBe("dark");
  expect(saved.general.mainWindowWidth).toBe(1200);
  expect(saved.general.mainWindowHeight).toBe(760);
});

test("external main-window resize keeps locally edited size sliders", async () => {
  await renderReady();
  const user = userEvent.setup();
  const width = screen.getByRole("slider", { name: "主窗口宽度" });
  const height = screen.getByRole("slider", { name: "主窗口高度" });
  width.focus();
  await user.keyboard("{ArrowRight}");

  const next = cloneSettings();
  next.general.mainWindowWidth = 1200;
  next.general.mainWindowHeight = 760;

  await act(async () => {
    eventMocks.handlers.settingsChanged?.(next);
  });

  expect(width).toHaveAttribute("aria-valuenow", "1000");
  expect(height).toHaveAttribute("aria-valuenow", "680");
});

test("downloads whisper model with progress, refreshes list and toasts", async () => {
  await renderReady();
  const user = userEvent.setup();

  let resolveDownload!: (path: string) => void;
  vi.mocked(downloadWhisperModel).mockReturnValueOnce(
    new Promise<string>((resolve) => {
      resolveDownload = resolve;
    }),
  );

  const tinyRow = screen.getByRole("listitem", { name: "Tiny · 75 MB" });
  expect(within(tinyRow).getByText("已下载", { exact: true })).toBeInTheDocument();
  expect(within(tinyRow).queryByRole("button", { name: /下载/ })).not.toBeInTheDocument();

  const downloadButton = screen.getByRole("button", { name: "下载 Base · 142 MB" });
  await user.click(downloadButton);

  await waitFor(() => expect(downloadWhisperModel).toHaveBeenCalledWith("base"));
  expect(screen.getByRole("button", { name: "下载 Small · 466 MB" })).toBeDisabled();

  await act(async () => {
    eventMocks.handlers.modelDownload?.({
      name: "base",
      downloaded: 50 * 1024 * 1024,
      total: 142 * 1024 * 1024,
      done: false,
    });
  });

  const progress = screen.getByRole("progressbar", { name: "Base · 142 MB 下载进度" });
  expect(progress).toHaveAttribute("aria-valuenow", "35");

  vi.mocked(listWhisperModels).mockResolvedValue(
    cloneModels().map((model) =>
      model.id === "base"
        ? { ...model, downloaded: true, sizeBytes: 142 * 1024 * 1024 }
        : model,
    ),
  );
  await act(async () => {
    resolveDownload("C:\\Users\\demo\\.shio\\models\\ggml-base.bin");
  });

  await waitFor(() => expect(listWhisperModels).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("Base · 142 MB")),
  );
  await waitFor(() => {
    const updatedRow = screen.getByRole("listitem", { name: "Base · 142 MB" });
    expect(within(updatedRow).queryByRole("button", { name: /下载/ })).not.toBeInTheDocument();
  });
  expect(screen.getByRole("button", { name: "下载 Small · 466 MB" })).toBeEnabled();
});

test("download failure shows toast and re-enables download", async () => {
  await renderReady();
  vi.mocked(downloadWhisperModel).mockRejectedValueOnce({
    kind: "provider",
    message: "whisper_download: HTTP 503",
  });
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "下载 Base · 142 MB" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("whisper_download: HTTP 503")),
  );
  expect(screen.getByRole("button", { name: "下载 Base · 142 MB" })).toBeEnabled();
});

test("overlay toggle button calls toggleOverlay", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "显示/隐藏悬浮窗" }));

  await waitFor(() => expect(toggleOverlay).toHaveBeenCalledTimes(1));
});

test("test asr button shows recognized text and passes draft settings", async () => {
  await renderReady();
  const user = userEvent.setup();
  const asrRegion = () => screen.getByRole("region", { name: "语音识别" });
  const sourceGroup = within(asrRegion()).getByRole("group", { name: "模型下载源" });
  await user.click(within(sourceGroup).getByRole("button", { name: "国内镜像 hf-mirror" }));
  expect(
    within(sourceGroup).getByRole("button", { name: "国内镜像 hf-mirror" }),
  ).toHaveAttribute("aria-pressed", "true");
  vi.mocked(testAsr).mockResolvedValueOnce({ text: "nice to meet you", detectedLanguage: "en" });

  await user.click(screen.getByRole("button", { name: "测试识别" }));

  await waitFor(() => expect(testAsr).toHaveBeenCalledTimes(1));
  const passed = vi.mocked(testAsr).mock.calls[0][0];
  expect(passed?.asr.local.downloadSource).toBe("mirror");
  expect(passed?.translation.glossary).toBe("");
  expect(await screen.findByText("nice to meet you")).toBeInTheDocument();
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("nice to meet you")),
  );
});

test("switching asr provider clears previous test result", async () => {
  await renderReady();
  vi.mocked(testAsr)
    .mockResolvedValueOnce({ text: "nice to meet you", detectedLanguage: "en" })
    .mockRejectedValueOnce({ kind: "provider", message: "openai: HTTP 401" });
  const user = userEvent.setup();
  const asrRegion = () => screen.getByRole("region", { name: "语音识别" });

  await user.click(screen.getByRole("button", { name: "测试识别" }));
  expect(await screen.findByText("nice to meet you")).toBeInTheDocument();

  await user.click(within(asrRegion()).getByRole("button", { name: "OpenAI 兼容" }));
  expect(screen.queryByText("nice to meet you")).not.toBeInTheDocument();
  expect(screen.queryByText(/识别结果/)).not.toBeInTheDocument();
  expect(within(asrRegion()).queryByRole("alert")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "测试识别" }));
  expect(await within(asrRegion()).findByText(/openai: HTTP 401/)).toBeInTheDocument();

  await user.click(within(asrRegion()).getByRole("button", { name: "本地 Whisper" }));
  expect(within(asrRegion()).queryByText(/openai: HTTP 401/)).not.toBeInTheDocument();
  expect(within(asrRegion()).queryByRole("alert")).not.toBeInTheDocument();
});

test("readiness card shows engine status and issues and refetches on refresh", async () => {
  vi.mocked(engineReadiness)
    .mockResolvedValueOnce({
      asr: { ready: false, detail: "缺少本地 Whisper 模型，请在设置中下载" },
      translation: { ready: true, detail: "Google 翻译（免费端点）" },
      issues: ["语音识别：缺少本地 Whisper 模型，请在设置中下载"],
    })
    .mockResolvedValueOnce({
      asr: { ready: true, detail: "本地 Whisper 模型已就绪" },
      translation: { ready: true, detail: "Google 翻译（免费端点）" },
      issues: [],
    });
  await renderReady();

  const card = screen.getByTestId("readiness-card");
  expect(card).not.toContainElement(screen.getByRole("heading", { name: "引擎就绪" }));
  expect(within(card).getByText("本地 Whisper")).toBeInTheDocument();
  expect(within(card).getByText("Google 翻译")).toBeInTheDocument();
  await waitFor(() =>
    expect(within(card).getByText("缺少本地 Whisper 模型，请在设置中下载")).toBeInTheDocument(),
  );
  expect(
    within(card).getByText("语音识别：缺少本地 Whisper 模型，请在设置中下载"),
  ).toBeInTheDocument();
  expect(within(card).getByText("缺少本地 Whisper 模型，请在设置中下载")).toHaveClass(
    "text-warning-text",
  );

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "重新检测" }));

  await waitFor(() => expect(engineReadiness).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(within(card).getByText("本地 Whisper 模型已就绪")).toBeInTheDocument(),
  );
  expect(
    within(card).queryByText("语音识别：缺少本地 Whisper 模型，请在设置中下载"),
  ).not.toBeInTheDocument();
});

test("save invalidates readiness, model and shortcut status queries", async () => {
  await renderReady();
  await waitFor(() => expect(engineReadiness).toHaveBeenCalledTimes(1));
  expect(listWhisperModels).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(shortcutStatus).toHaveBeenCalledTimes(1));
  const user = userEvent.setup();

  const themeGroup = screen.getByRole("group", { name: "外观主题" });
  await user.click(within(themeGroup).getByRole("button", { name: "深色" }));
  await user.click(screen.getByRole("button", { name: "保存设置" }));

  await waitFor(() => expect(engineReadiness).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(listWhisperModels).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(shortcutStatus).toHaveBeenCalledTimes(2));
});

test("set active model updates draft model path and saves it", async () => {
  vi.mocked(listWhisperModels).mockResolvedValue(
    cloneModels().map((model) =>
      model.id === "base" ? { ...model, downloaded: true } : model,
    ),
  );
  await renderReady();
  const user = userEvent.setup();

  const tinyRow = screen.getByRole("listitem", { name: "Tiny · 75 MB" });
  expect(within(tinyRow).getByText("当前使用")).toBeInTheDocument();
  expect(
    within(tinyRow).queryByRole("button", { name: /设为当前/ }),
  ).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "设为当前 Base · 142 MB" }));

  expect(screen.getByLabelText("当前模型路径")).toHaveValue(
    "C:\\Users\\demo\\.shio\\models\\ggml-base.bin",
  );
  expect(screen.getByText("未保存的更改")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].asr.local.modelPath).toBe(
    "C:\\Users\\demo\\.shio\\models\\ggml-base.bin",
  );
});

test("delete model confirms in dialog, calls deleteWhisperModel and refreshes queries", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "删除 Tiny · 75 MB" }));

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("删除模型")).toBeInTheDocument();
  expect(within(dialog).getByText(/Tiny · 75 MB/)).toBeInTheDocument();
  expect(deleteWhisperModel).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "确认删除" }));

  await waitFor(() => expect(deleteWhisperModel).toHaveBeenCalledWith("tiny"));
  await waitFor(() => expect(listWhisperModels).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(engineReadiness).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("Tiny · 75 MB")),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("delete failure keeps dialog open with inline error", async () => {
  vi.mocked(deleteWhisperModel).mockRejectedValueOnce({
    kind: "validation",
    message: "当前正在使用该模型，请先切换其他模型",
  });
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "删除 Tiny · 75 MB" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认删除" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("当前正在使用该模型，请先切换其他模型"),
    ),
  );
  expect(within(dialog).getByRole("alert")).toHaveTextContent(
    "当前正在使用该模型，请先切换其他模型",
  );
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("general section lists shortcuts and opens data directory", async () => {
  await renderReady();
  const user = userEvent.setup();

  expect(screen.getByText("快捷键")).toBeInTheDocument();
  const toggleSessionRow = screen.getByRole("group", { name: "开始/停止翻译" });
  expect(within(toggleSessionRow).getByText("Ctrl")).toBeInTheDocument();
  expect(within(toggleSessionRow).getByText("Shift")).toBeInTheDocument();
  expect(within(toggleSessionRow).getByText("Space")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "暂停/继续翻译" })).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "显示/隐藏悬浮字幕窗" })).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "显示/隐藏原文" })).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "切换点击穿透" })).toBeInTheDocument();
  expect(screen.getByText("Ctrl+K")).toBeInTheDocument();
  expect(screen.getByText("Ctrl+1")).toBeInTheDocument();
  expect(screen.getByText("Ctrl+2")).toBeInTheDocument();
  expect(screen.getByText("Ctrl+3")).toBeInTheDocument();
  expect(screen.getByText("C:\\Users\\demo\\.shio")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "打开数据目录" }));
  await waitFor(() => expect(openDataDir).toHaveBeenCalledTimes(1));

  vi.mocked(openDataDir).mockRejectedValueOnce({ kind: "io", message: "无法打开文件管理器" });
  await user.click(screen.getByRole("button", { name: "打开数据目录" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("无法打开文件管理器")),
  );
});

test("readiness labels follow persisted providers until save", async () => {
  await renderReady();
  const card = screen.getByTestId("readiness-card");
  const user = userEvent.setup();

  expect(within(card).getByText("本地 Whisper")).toBeInTheDocument();
  expect(within(card).getByText("Google 翻译")).toBeInTheDocument();

  await user.click(within(translationRegion()).getByRole("combobox", { name: "翻译服务" }));
  await user.click(await screen.findByRole("option", { name: "DeepL" }));
  const asrRegion = screen.getByRole("region", { name: "语音识别" });
  await user.click(within(asrRegion).getByRole("button", { name: "OpenAI 兼容" }));

  expect(within(card).getByText("Google 翻译")).toBeInTheDocument();
  expect(within(card).queryByText("DeepL")).not.toBeInTheDocument();
  expect(within(card).getByText("本地 Whisper")).toBeInTheDocument();
  expect(within(card).queryByText("OpenAI 兼容")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(within(card).getByText("DeepL")).toBeInTheDocument());
  expect(within(card).getByText("OpenAI 兼容")).toBeInTheDocument();
});

test("focusSection activates and scrolls the target settings section", async () => {
  const scrollSpy = vi.spyOn(Element.prototype, "scrollIntoView");
  try {
    await renderReady({ section: "translation", nonce: 1 });

    const nav = screen.getByRole("navigation", { name: "设置分区" });
    await waitFor(() =>
      expect(within(nav).getByRole("button", { name: "翻译服务" })).toHaveAttribute(
        "aria-current",
        "true",
      ),
    );
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(scrollSpy).toHaveBeenCalledWith({ block: "start" });
  } finally {
    scrollSpy.mockRestore();
  }
});

test("repeating the same section jump scrolls again when the nonce changes", async () => {
  const scrollSpy = vi.spyOn(Element.prototype, "scrollIntoView");
  try {
    const view = await renderReady({ section: "general", nonce: 1 });
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledTimes(1));
    scrollSpy.mockClear();

    view.rerender(
      <QueryClientProvider client={queryClient!}>
        <TooltipProvider>
          <PipelineProvider>
            <SettingsPage focusSection={{ section: "general", nonce: 2 }} />
          </PipelineProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(scrollSpy).toHaveBeenCalledTimes(1));
    expect(scrollSpy).toHaveBeenCalledWith({ block: "start" });
    const nav = screen.getByRole("navigation", { name: "设置分区" });
    expect(within(nav).getByRole("button", { name: "通用" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  } finally {
    scrollSpy.mockRestore();
  }
});

test("shortcut editor records, cancels and clears bindings", async () => {
  await renderReady();
  const user = userEvent.setup();
  const pauseRow = () => screen.getByRole("group", { name: "暂停/继续翻译" });
  const originalRow = () => screen.getByRole("group", { name: "显示/隐藏原文" });

  await user.click(within(pauseRow()).getByRole("button", { name: "修改" }));
  expect(within(pauseRow()).getByText(/请按下新的快捷键/)).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(within(pauseRow()).queryByText(/请按下新的快捷键/)).not.toBeInTheDocument();
  expect(within(pauseRow()).getByText("P")).toBeInTheDocument();

  await user.click(within(pauseRow()).getByRole("button", { name: "修改" }));
  await user.keyboard("{Backspace}");
  expect(within(pauseRow()).getByText("未绑定")).toBeInTheDocument();

  await user.click(within(pauseRow()).getByRole("button", { name: "修改" }));
  await user.keyboard("{Control>}{Shift>}k{/Shift}{/Control}");
  expect(within(pauseRow()).getByText("Ctrl")).toBeInTheDocument();
  expect(within(pauseRow()).getByText("Shift")).toBeInTheDocument();
  expect(within(pauseRow()).getByText("K")).toBeInTheDocument();
  expect(within(pauseRow()).queryByText(/请按下新的快捷键/)).not.toBeInTheDocument();

  expect(within(originalRow()).getByText("O")).toBeInTheDocument();
  await user.click(within(originalRow()).getByRole("button", { name: "清除" }));
  expect(within(originalRow()).getByText("未绑定")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.general.shortcuts.togglePause).toBe("Ctrl+Shift+K");
  expect(next.general.shortcuts.toggleOriginal).toBe("");
});

test("duplicate shortcut shows inline validation error", async () => {
  await renderReady();
  const user = userEvent.setup();
  const pauseRow = screen.getByRole("group", { name: "暂停/继续翻译" });

  await user.click(within(pauseRow).getByRole("button", { name: "修改" }));
  await user.keyboard("{Control>}{Shift>}h{/Shift}{/Control}");

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("暂停/继续翻译");
  expect(alert).toHaveTextContent("显示/隐藏悬浮字幕窗");
  expect(alert).toHaveTextContent("快捷键冲突");

  await user.click(within(pauseRow).getByRole("button", { name: "清除" }));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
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
  await renderReady();

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Ctrl+Shift+Space");
  expect(alert).toHaveTextContent("HotKey already registered");
  expect(alert).toHaveTextContent("可能被其他程序占用");
  expect(alert).not.toHaveTextContent("Ctrl+Shift+H");
  expect(alert).not.toHaveTextContent("Ctrl+Shift+P");
});

test("close behavior and launch at login update draft and save", async () => {
  await renderReady();
  const user = userEvent.setup();
  const closeGroup = screen.getByRole("group", { name: "关闭主窗口时" });

  expect(within(closeGroup).getByRole("button", { name: "最小化到托盘" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(within(closeGroup).getByRole("button", { name: "退出程序" }));
  expect(within(closeGroup).getByRole("button", { name: "退出程序" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  const launchSwitch = screen.getByRole("switch", { name: "开机自动启动" });
  expect(launchSwitch).not.toBeChecked();
  await user.click(launchSwitch);
  expect(launchSwitch).toBeChecked();

  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.general.closeBehavior).toBe("quit");
  expect(next.general.launchAtLogin).toBe(true);
});

test("reopen onboarding persists saved settings with onboarded false", async () => {
  await renderReady();
  const user = userEvent.setup();
  const themeGroup = screen.getByRole("group", { name: "外观主题" });
  await user.click(within(themeGroup).getByRole("button", { name: "深色" }));
  expect(within(themeGroup).getByRole("button", { name: "深色" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await user.click(screen.getByRole("button", { name: "重新打开使用引导" }));

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.general.onboarded).toBe(false);
  expect(next.general.theme).toBe("system");
  await waitFor(() =>
    expect(queryClient!.getQueryData<Settings>(["settings"])?.general.onboarded).toBe(false),
  );
  await waitFor(() =>
    expect(
      within(screen.getByRole("group", { name: "外观主题" })).getByRole("button", {
        name: "跟随系统",
      }),
    ).toHaveAttribute("aria-pressed", "true"),
  );
});

test("check update shows latest toast and loading state", async () => {
  await renderReady();
  const user = userEvent.setup();
  let resolveCheck!: (value: null) => void;
  vi.mocked(checkUpdate).mockReturnValueOnce(
    new Promise<null>((resolve) => {
      resolveCheck = resolve;
    }),
  );

  await user.click(screen.getByRole("button", { name: "检查更新" }));
  const checking = screen.getByRole("button", { name: "检查更新" });
  expect(checking).toBeDisabled();
  expect(checking).toHaveAttribute("aria-busy", "true");

  await act(async () => {
    resolveCheck(null);
  });

  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已是最新版本"));
  expect(screen.getByRole("button", { name: "检查更新" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "立即更新" })).not.toBeInTheDocument();
});

test("available update shows panel and installs with progress", async () => {
  vi.mocked(checkUpdate).mockResolvedValueOnce({
    version: "0.2.0",
    currentVersion: "0.1.0",
    date: "2026-12-26",
    body: "修复若干问题",
  });
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "检查更新" }));
  const panel = await screen.findByTestId("update-panel");
  expect(within(panel).getByText("发现新版本 v0.2.0")).toBeInTheDocument();
  expect(within(panel).getByText(/2026-12-26/)).toBeInTheDocument();
  expect(within(panel).getByText("修复若干问题")).toBeInTheDocument();
  expect(within(panel).getByText(/更新完成后应用会自动重启/)).toBeInTheDocument();

  let resolveInstall!: () => void;
  vi.mocked(installUpdate).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      resolveInstall = resolve;
    }),
  );
  await user.click(within(panel).getByRole("button", { name: "立即更新" }));
  await waitFor(() => expect(installUpdate).toHaveBeenCalledTimes(1));
  const installButton = within(panel).getByRole("button", { name: "立即更新" });
  expect(installButton).toBeDisabled();
  expect(installButton).toHaveAttribute("aria-busy", "true");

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
  expect(within(panel).getByRole("progressbar", { name: "更新下载进度" })).toHaveAttribute(
    "aria-valuenow",
    "100",
  );
});

test("update check and install failures toast errors", async () => {
  vi.mocked(checkUpdate)
    .mockRejectedValueOnce({ kind: "network", message: "无法连接更新服务" })
    .mockResolvedValueOnce({
      version: "0.2.0",
      currentVersion: "0.1.0",
      date: null,
      body: null,
    });
  vi.mocked(installUpdate).mockRejectedValueOnce({ kind: "io", message: "更新包写入失败" });
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "检查更新" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("无法连接更新服务")),
  );
  expect(screen.queryByTestId("update-panel")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "检查更新" }));
  const panel = await screen.findByTestId("update-panel");
  await user.click(within(panel).getByRole("button", { name: "立即更新" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("更新包写入失败")),
  );
  expect(within(panel).getByRole("button", { name: "立即更新" })).toBeEnabled();
});

test("diagnostics export toasts saved path or cancel", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "导出诊断信息" }));
  await waitFor(() => expect(exportDiagnostics).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining("C:\\Users\\demo\\.shio\\shio-diagnostics.txt"),
    ),
  );

  vi.mocked(exportDiagnostics).mockResolvedValueOnce(null);
  await user.click(screen.getByRole("button", { name: "导出诊断信息" }));
  await waitFor(() => expect(toast.message).toHaveBeenCalledWith(expect.stringContaining("取消")));
});

test("overlay contrast and position presets update draft and cache", async () => {
  await renderReady();
  const user = userEvent.setup();
  const overlayRegion = () => screen.getByRole("region", { name: "悬浮窗" });
  const contrastGroup = within(overlayRegion()).getByRole("group", { name: "对比度" });
  const presetGroup = within(overlayRegion()).getByRole("group", { name: "位置预设" });

  expect(within(contrastGroup).getByRole("button", { name: "标准" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(within(contrastGroup).getByRole("button", { name: "高对比" }));
  expect(within(contrastGroup).getByRole("button", { name: "高对比" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  for (const name of ["顶部居中", "底部居中", "右上角"]) {
    expect(within(presetGroup).getByRole("button", { name })).toBeDisabled();
  }
  expect(within(overlayRegion()).getByText("保存或撤销修改后调整位置")).toBeInTheDocument();
  expect(setOverlayPreset).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].overlay.contrast).toBe("high");
  await waitFor(() =>
    expect(within(presetGroup).getByRole("button", { name: "顶部居中" })).toBeEnabled(),
  );

  const returned = cloneSettings();
  returned.overlay.contrast = "high";
  returned.overlay.x = 580;
  returned.overlay.y = 24;
  vi.mocked(setOverlayPreset).mockResolvedValueOnce(returned);

  await user.click(within(presetGroup).getByRole("button", { name: "顶部居中" }));
  await waitFor(() => expect(setOverlayPreset).toHaveBeenCalledWith("top-center"));
  await waitFor(() =>
    expect(queryClient!.getQueryData<Settings>(["settings"])?.overlay.x).toBe(580),
  );
  expect(screen.queryByText("未保存的更改")).not.toBeInTheDocument();
});

test("overlay width and height sliders update draft and save", async () => {
  await renderReady();
  const user = userEvent.setup();
  const width = within(screen.getByRole("region", { name: "悬浮窗" })).getByRole("slider", {
    name: "宽度",
  });
  const height = within(screen.getByRole("region", { name: "悬浮窗" })).getByRole("slider", {
    name: "高度",
  });

  expect(width).toHaveAttribute("aria-valuenow", "760");
  expect(height).toHaveAttribute("aria-valuenow", "260");

  width.focus();
  await user.keyboard("{ArrowRight}");
  height.focus();
  await user.keyboard("{ArrowRight}");

  expect(width).toHaveAttribute("aria-valuenow", "780");
  expect(height).toHaveAttribute("aria-valuenow", "270");

  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.overlay.width).toBe(780);
  expect(next.overlay.height).toBe(270);
});

test("main window width and height sliders update draft and save", async () => {
  await renderReady();
  const user = userEvent.setup();
  const width = screen.getByRole("slider", { name: "主窗口宽度" });
  const height = screen.getByRole("slider", { name: "主窗口高度" });

  expect(width).toHaveAttribute("aria-valuenow", "980");
  expect(height).toHaveAttribute("aria-valuenow", "680");
  expect(screen.getByText(/保存后立即调整主窗口尺寸/)).toBeInTheDocument();

  width.focus();
  await user.keyboard("{ArrowRight}");
  height.focus();
  await user.keyboard("{ArrowRight}");

  expect(width).toHaveAttribute("aria-valuenow", "1000");
  expect(height).toHaveAttribute("aria-valuenow", "690");

  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.general.mainWindowWidth).toBe(1000);
  expect(next.general.mainWindowHeight).toBe(690);
});

test("glossary textarea updates draft and saves", async () => {
  await renderReady();
  const user = userEvent.setup();
  const glossary = within(translationRegion()).getByLabelText("术语表");

  expect(glossary).toHaveAttribute("placeholder", "原文 = 译文");
  expect(
    within(translationRegion()).getByText(/每行一条，用于 LLM 翻译与本地语音识别提示/),
  ).toBeInTheDocument();

  await user.type(glossary, "OpenAI = 开放人工智能");
  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].translation.glossary).toBe(
    "OpenAI = 开放人工智能",
  );
});

