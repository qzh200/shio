import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PipelineProvider } from "@/features/live/usePipeline";
import { toggleOverlay } from "@/lib/api/overlay";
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
  WhisperModelStatus,
} from "@/types";
import { SettingsPage, type SettingsFocusRequest } from "./SettingsPage";

const eventMocks = vi.hoisted(() => ({
  handlers: {} as {
    settingsChanged?: (payload: Settings) => void;
    modelDownload?: (payload: ModelDownloadPayload) => void;
    pipelineState?: (payload: PipelineState) => void;
  },
  unlisten: {
    settingsChanged: vi.fn(),
    modelDownload: vi.fn(),
    subtitle: vi.fn(),
    subtitleInterim: vi.fn(),
    pipelineState: vi.fn(),
    pipelineError: vi.fn(),
    audioLevel: vi.fn(),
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
    local: { modelPath: "~/.shio/models/ggml-base.bin" },
  },
  translation: {
    provider: "google",
    sourceLanguage: "auto",
    targetLanguage: "zh-CN",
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
  },
  general: { theme: "system" },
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
    expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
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

  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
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

    expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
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
  vi.mocked(testTranslation).mockResolvedValueOnce({ text: "你好世界", detectedSource: "en" });
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "测试翻译" }));

  await waitFor(() => expect(testTranslation).toHaveBeenCalledWith("Hello, how are you?"));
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

test("reset defaults calls resetSettings and replaces draft", async () => {
  await renderReady();
  const user = userEvent.setup();

  const themeGroup = screen.getByRole("group", { name: "外观主题" });
  await user.click(within(themeGroup).getByRole("button", { name: "深色" }));
  expect(within(themeGroup).getByRole("button", { name: "深色" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await user.click(screen.getByRole("button", { name: "恢复默认" }));

  await waitFor(() => expect(resetSettings).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("恢复默认")),
  );
  expect(
    within(screen.getByRole("group", { name: "外观主题" })).getByRole("button", {
      name: "跟随系统",
    }),
  ).toHaveAttribute("aria-pressed", "true");

  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0]).toEqual(DEFAULT_SETTINGS);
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
  expect(await screen.findByRole("button", { name: "保存设置" })).toBeEnabled();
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

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "保存设置" }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].general.theme).toBe("dark");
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

test("test asr button shows recognized text", async () => {
  await renderReady();
  vi.mocked(testAsr).mockResolvedValueOnce({ text: "nice to meet you", detectedLanguage: "en" });
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "测试识别" }));

  await waitFor(() => expect(testAsr).toHaveBeenCalledTimes(1));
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
  expect(within(card).getByRole("heading", { name: "引擎就绪" })).toBeInTheDocument();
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
  await user.click(within(card).getByRole("button", { name: "重新检测" }));

  await waitFor(() => expect(engineReadiness).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(within(card).getByText("本地 Whisper 模型已就绪")).toBeInTheDocument(),
  );
  expect(
    within(card).queryByText("语音识别：缺少本地 Whisper 模型，请在设置中下载"),
  ).not.toBeInTheDocument();
});

test("save invalidates readiness and model queries", async () => {
  await renderReady();
  await waitFor(() => expect(engineReadiness).toHaveBeenCalledTimes(1));
  expect(listWhisperModels).toHaveBeenCalledTimes(1);
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "保存设置" }));

  await waitFor(() => expect(engineReadiness).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(listWhisperModels).toHaveBeenCalledTimes(2));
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
  expect(screen.getByText("开始/停止翻译（任意窗口）")).toBeInTheDocument();
  expect(screen.getByText("Ctrl+Shift+Space")).toBeInTheDocument();
  expect(screen.getByText("显示/隐藏悬浮字幕窗")).toBeInTheDocument();
  expect(screen.getByText("Ctrl+Shift+H")).toBeInTheDocument();
  expect(screen.getByText("切换点击穿透")).toBeInTheDocument();
  expect(screen.getByText("Ctrl+Shift+L")).toBeInTheDocument();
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

