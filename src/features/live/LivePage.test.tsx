import { useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { engineReadiness } from "@/lib/api/providers";
import { retranslateSegment } from "@/lib/api/history";
import {
  getPipelineState,
  listAudioDevices,
  pauseSession,
  resumeSession,
  startSession,
  stopSession,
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
  AudioLevelPayload,
  AudioSourceKind,
  EngineReadiness,
  InterimSubtitle,
  PipelineErrorPayload,
  PipelineState,
  Settings,
  SubtitleSegment,
} from "@/types";
import { LivePage } from "./LivePage";
import { PipelineProvider } from "./usePipeline";

const eventMocks = vi.hoisted(() => ({
  handlers: {} as {
    subtitle?: (payload: SubtitleSegment) => void;
    interim?: (payload: InterimSubtitle) => void;
    state?: (payload: PipelineState) => void;
    error?: (payload: PipelineErrorPayload) => void;
    level?: (payload: AudioLevelPayload) => void;
  },
  unlisten: {
    subtitle: vi.fn(),
    interim: vi.fn(),
    state: vi.fn(),
    error: vi.fn(),
    level: vi.fn(),
  },
}));

vi.mock("@/lib/api/events", () => ({
  onSubtitle: vi.fn((cb: (payload: SubtitleSegment) => void) => {
    eventMocks.handlers.subtitle = cb;
    return Promise.resolve(eventMocks.unlisten.subtitle);
  }),
  onSubtitleInterim: vi.fn((cb: (payload: InterimSubtitle) => void) => {
    eventMocks.handlers.interim = cb;
    return Promise.resolve(eventMocks.unlisten.interim);
  }),
  onPipelineState: vi.fn((cb: (payload: PipelineState) => void) => {
    eventMocks.handlers.state = cb;
    return Promise.resolve(eventMocks.unlisten.state);
  }),
  onPipelineError: vi.fn((cb: (payload: PipelineErrorPayload) => void) => {
    eventMocks.handlers.error = cb;
    return Promise.resolve(eventMocks.unlisten.error);
  }),
  onAudioLevel: vi.fn((cb: (payload: AudioLevelPayload) => void) => {
    eventMocks.handlers.level = cb;
    return Promise.resolve(eventMocks.unlisten.level);
  }),
  onNavigate: vi.fn(),
  onModelDownload: vi.fn(),
  onSettingsChanged: vi.fn(),
  onUpdateProgress: vi.fn(),
}));

vi.mock("@/lib/api/providers", () => ({
  engineReadiness: vi.fn(),
}));

vi.mock("@/lib/api/session", () => ({
  startSession: vi.fn(),
  stopSession: vi.fn(),
  pauseSession: vi.fn(),
  resumeSession: vi.fn(),
  getPipelineState: vi.fn(),
  listAudioDevices: vi.fn(),
  testAsr: vi.fn(),
  testTranslation: vi.fn(),
}));

vi.mock("@/lib/api/history", () => ({
  retranslateSegment: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({
  getSettings: vi.fn(),
  patchSettings: vi.fn(),
  resetSettings: vi.fn(),
  resetSettingsSection: vi.fn(),
  secretStatus: vi.fn(),
  clearApiKey: vi.fn(),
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
    llm: { baseUrl: "http://localhost:11434/v1", apiKey: "", model: "qwen3:4b-instruct" },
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

const IDLE_STATE: PipelineState = {
  running: false,
  sessionId: null,
  phase: "idle",
  error: null,
};

const RUNNING_STATE: PipelineState = {
  running: true,
  sessionId: 42,
  phase: "listening",
  error: null,
};

const READY_RESULT: EngineReadiness = {
  asr: { ready: true, detail: "本地 Whisper 模型已就绪" },
  translation: { ready: true, detail: "Google 翻译（免费端点）" },
  issues: [],
};

const NOT_READY_RESULT: EngineReadiness = {
  asr: { ready: false, detail: "缺少本地 Whisper 模型，请在设置中下载" },
  translation: { ready: true, detail: "Google 翻译（免费端点）" },
  issues: ["语音识别：缺少本地 Whisper 模型，请在设置中下载"],
};

function cloneSettings(): Settings {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Settings;
}

let queryClient: QueryClient | undefined;

function renderWithProviders(ui: ReactNode) {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <PipelineProvider>{ui}</PipelineProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function renderLivePage() {
  return renderWithProviders(<LivePage />);
}

function LiveShellHarness() {
  const [showLive, setShowLive] = useState(true);
  return (
    <div>
      <button type="button" onClick={() => setShowLive((prev) => !prev)}>
        切换页面
      </button>
      {showLive ? <LivePage /> : <div>设置页占位</div>}
    </div>
  );
}

async function renderReady() {
  const view = renderLivePage();
  await waitFor(() => {
    expect(screen.getByRole("button", { name: "系统声音" })).toBeEnabled();
  });
  await waitFor(() => {
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("扬声器 (Realtek)");
  });
  await waitFor(() => {
    expect(eventMocks.handlers.subtitle).toBeTypeOf("function");
    expect(eventMocks.handlers.interim).toBeTypeOf("function");
    expect(eventMocks.handlers.state).toBeTypeOf("function");
    expect(eventMocks.handlers.error).toBeTypeOf("function");
    expect(eventMocks.handlers.level).toBeTypeOf("function");
  });
  return view;
}

async function emitInterim(
  partial: Pick<InterimSubtitle, "original"> & Partial<InterimSubtitle>,
) {
  const interim: InterimSubtitle = {
    sessionId: 42,
    interimId: 1,
    tsMs: new Date(2026, 11, 25, 12, 34, 57).getTime(),
    detectedLang: "en",
    durationMs: 1200,
    ...partial,
  };
  await act(async () => {
    eventMocks.handlers.interim?.(interim);
  });
  return interim;
}

async function emitSubtitle(
  partial: Pick<SubtitleSegment, "original" | "translated"> & Partial<SubtitleSegment>,
) {
  const segment: SubtitleSegment = {
    id: 1,
    sessionId: 42,
    tsMs: new Date(2026, 11, 25, 12, 34, 56).getTime(),
    detectedLang: "en",
    durationMs: 1200,
    latencyMs: 200,
    ...partial,
  };
  await act(async () => {
    eventMocks.handlers.subtitle?.(segment);
  });
  return segment;
}

async function emitState(payload: PipelineState) {
  await act(async () => {
    eventMocks.handlers.state?.(payload);
  });
}

async function emitError(payload: PipelineErrorPayload) {
  await act(async () => {
    eventMocks.handlers.error?.(payload);
  });
}

async function emitLevel(rms: number) {
  await act(async () => {
    eventMocks.handlers.level?.({ rms });
  });
}

function levelPercent() {
  return screen.getByRole("meter", { name: "音频电平" }).getAttribute("aria-valuenow");
}

beforeEach(() => {
  eventMocks.handlers.subtitle = undefined;
  eventMocks.handlers.interim = undefined;
  eventMocks.handlers.state = undefined;
  eventMocks.handlers.error = undefined;
  eventMocks.handlers.level = undefined;
  for (const fn of Object.values(eventMocks.unlisten)) fn.mockClear();
  vi.mocked(getPipelineState).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(startSession).mockReset().mockResolvedValue(RUNNING_STATE);
  vi.mocked(stopSession).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(pauseSession)
    .mockReset()
    .mockResolvedValue({ ...RUNNING_STATE, phase: "paused" });
  vi.mocked(resumeSession).mockReset().mockResolvedValue(RUNNING_STATE);
  vi.mocked(retranslateSegment).mockReset();
  vi.mocked(listAudioDevices)
    .mockReset()
    .mockImplementation(async (kind) => DEVICES[kind]);
  vi.mocked(getSettings).mockReset().mockResolvedValue(cloneSettings());
  vi.mocked(engineReadiness).mockReset().mockResolvedValue(READY_RESULT);
  vi.mocked(patchSettings)
    .mockReset()
    .mockImplementation(async (patch) => {
      const current = queryClient?.getQueryData<Settings>(["settings"]) ?? cloneSettings();
      return {
        ...current,
        ...patch,
        audio: { ...current.audio, ...(patch.audio ?? {}) },
      } as Settings;
    });
  vi.mocked(resetSettings).mockReset();
  vi.mocked(resetSettingsSection).mockReset();
  vi.mocked(secretStatus).mockReset();
  vi.mocked(clearApiKey).mockReset();
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
});

afterEach(() => {
  queryClient?.clear();
  queryClient = undefined;
});

test("shows empty state when idle", async () => {
  await renderReady();

  expect(screen.getByRole("status")).toHaveTextContent("待机");
  expect(screen.getByText("等待音频")).toBeInTheDocument();
  const startButton = screen.getByRole("button", { name: "开始翻译" });
  expect(startButton).toBeEnabled();
  expect(within(screen.getByRole("log", { name: "字幕流" })).getByText("等待音频")).toBeInTheDocument();
});

test("start button calls startSession and shows stop when running", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "开始翻译" }));

  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "停止翻译" })).toBeInTheDocument(),
  );
  expect(screen.getByRole("status")).toHaveTextContent("监听中");
  expect(screen.getByRole("button", { name: "系统声音" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "麦克风" })).toBeEnabled();
  expect(screen.queryByText("停止后可切换")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "暂停" })).toBeEnabled();

  await emitState({ running: true, sessionId: 42, phase: "recognizing", error: null });
  expect(screen.getByRole("status")).toHaveTextContent("识别中");
  await emitState({ running: true, sessionId: 42, phase: "translating", error: null });
  expect(screen.getByRole("status")).toHaveTextContent("翻译中");

  await user.click(screen.getByRole("button", { name: "停止翻译" }));
  await waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole("button", { name: "开始翻译" })).toBeInTheDocument());
  expect(screen.getByRole("status")).toHaveTextContent("待机");
  expect(screen.getByRole("button", { name: "系统声音" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "暂停" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "继续翻译" })).not.toBeInTheDocument();
});

test("subtitle event renders original and translation; null translation shows failure badge", async () => {
  await renderReady();
  const feed = () => screen.getByRole("log", { name: "字幕流" });

  await emitSubtitle({ id: 1, original: "hello", translated: "你好", latencyMs: 200 });

  expect(within(feed()).getByText("hello")).toBeInTheDocument();
  expect(within(feed()).getByText("你好")).toBeInTheDocument();
  expect(within(feed()).getByText("EN")).toBeInTheDocument();
  expect(within(feed()).getByText("200 ms")).toBeInTheDocument();
  expect(within(feed()).getByText("12:34:56")).toBeInTheDocument();
  expect(screen.queryByText("等待音频")).not.toBeInTheDocument();

  await emitSubtitle({ id: 2, original: "world", translated: null, latencyMs: 350 });

  expect(within(feed()).getByText("world")).toBeInTheDocument();
  expect(within(feed()).getByText("翻译失败")).toBeInTheDocument();
  expect(within(feed()).getByText("你好")).toBeInTheDocument();
  // 相邻字幕语言未变化时不重复渲染语言标识。
  expect(within(feed()).getAllByText("EN")).toHaveLength(1);
});

test("language chip only renders when the detected language changes", async () => {
  await renderReady();
  const feed = () => screen.getByRole("log", { name: "字幕流" });

  await emitSubtitle({ id: 1, original: "one", translated: "一", detectedLang: "en" });
  await emitSubtitle({ id: 2, original: "two", translated: "二", detectedLang: "en" });
  await emitSubtitle({ id: 3, original: "三", translated: "three", detectedLang: "ja" });
  await emitSubtitle({ id: 4, original: "四", translated: "four", detectedLang: "ja" });

  expect(within(feed()).getAllByText("EN")).toHaveLength(1);
  expect(within(feed()).getAllByText("JA")).toHaveLength(1);
  const rows = within(feed()).getAllByRole("listitem");
  expect(within(rows[0]).getByText("EN")).toBeInTheDocument();
  expect(within(rows[1]).queryByText("EN")).not.toBeInTheDocument();
  expect(within(rows[2]).getByText("JA")).toBeInTheDocument();
  expect(within(rows[3]).queryByText("JA")).not.toBeInTheDocument();
});

test("subtitle feed pauses auto-scroll when scrolled away and 回到最新 restores follow mode", async () => {
  await renderReady();
  const user = userEvent.setup();
  const feed = screen.getByRole("log", { name: "字幕流" });

  let scrollTop = 500;
  Object.defineProperty(feed, "scrollHeight", { configurable: true, get: () => 1000 });
  Object.defineProperty(feed, "clientHeight", { configurable: true, get: () => 300 });
  Object.defineProperty(feed, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });

  await emitSubtitle({ id: 1, original: "first", translated: "第一条" });
  expect(scrollTop).toBe(1000);
  expect(screen.queryByRole("button", { name: "回到最新" })).not.toBeInTheDocument();

  scrollTop = 100;
  fireEvent.scroll(feed);
  const jumpButton = await screen.findByRole("button", { name: "回到最新" });
  await emitSubtitle({ id: 2, original: "second", translated: "第二条" });
  expect(scrollTop).toBe(100);

  await user.click(jumpButton);
  expect(scrollTop).toBe(1000);
  expect(screen.queryByRole("button", { name: "回到最新" })).not.toBeInTheDocument();

  await emitSubtitle({ id: 3, original: "third", translated: "第三条" });
  expect(scrollTop).toBe(1000);
});

test("empty feed resets follow mode so 回到最新 disappears and new subtitles auto-follow", async () => {
  await renderReady();
  const user = userEvent.setup();
  const feed = screen.getByRole("log", { name: "字幕流" });

  let scrollTop = 0;
  Object.defineProperty(feed, "scrollHeight", { configurable: true, get: () => 1000 });
  Object.defineProperty(feed, "clientHeight", { configurable: true, get: () => 300 });
  Object.defineProperty(feed, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });

  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1));
  await emitSubtitle({ id: 1, original: "first", translated: "第一条" });
  expect(scrollTop).toBe(1000);

  scrollTop = 100;
  fireEvent.scroll(feed);
  expect(await screen.findByRole("button", { name: "回到最新" })).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "停止翻译" }));
  await waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));
  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(2));

  expect(within(feed).getByText("等待音频")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "回到最新" })).not.toBeInTheDocument();

  scrollTop = 0;
  await emitSubtitle({ id: 2, original: "second", translated: "第二条" });
  expect(scrollTop).toBe(1000);
  expect(screen.queryByRole("button", { name: "回到最新" })).not.toBeInTheDocument();
});

test("interim subtitle renders in the feed and is replaced by the matching final subtitle", async () => {
  await renderReady();
  const feed = () => screen.getByRole("log", { name: "字幕流" });

  await emitState(RUNNING_STATE);
  await emitInterim({ interimId: 7, original: "hello interim" });

  const interim = within(feed()).getByTestId("interim-line-7");
  expect(interim).toHaveTextContent("hello interim");
  expect(interim).toHaveTextContent("翻译中…");
  expect(within(feed()).queryByText("等待音频")).not.toBeInTheDocument();

  // 同一 interimId 的新事件替换旧内容，不重复追加。
  await emitInterim({ interimId: 7, original: "hello interim refined" });
  expect(within(feed()).getAllByTestId("interim-line-7")).toHaveLength(1);
  expect(within(feed()).getByTestId("interim-line-7")).toHaveTextContent("hello interim refined");

  // 原文不匹配的最终字幕不会清掉临时行。
  await emitSubtitle({ id: 1, original: "unrelated", translated: "无关" });
  expect(within(feed()).getByTestId("interim-line-7")).toBeInTheDocument();

  await emitSubtitle({ id: 2, original: "hello interim refined", translated: "你好" });

  expect(within(feed()).queryByTestId("interim-line-7")).not.toBeInTheDocument();
  expect(within(feed()).getByText("你好")).toBeInTheDocument();
  expect(within(feed()).getByText("hello interim refined")).toBeInTheDocument();
});

test("interim subtitles clear when stopping or starting a session", async () => {
  await renderReady();
  const user = userEvent.setup();
  const feed = () => screen.getByRole("log", { name: "字幕流" });

  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1));
  await emitInterim({ interimId: 1, original: "first interim" });
  expect(within(feed()).getByTestId("interim-line-1")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "停止翻译" }));
  await waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));
  expect(within(feed()).queryByTestId("interim-line-1")).not.toBeInTheDocument();

  // 由 pipeline-state 事件触发的停止同样清空临时行。
  await emitState(RUNNING_STATE);
  await emitInterim({ interimId: 2, original: "second interim" });
  expect(within(feed()).getByTestId("interim-line-2")).toBeInTheDocument();
  await emitState(IDLE_STATE);
  expect(within(feed()).queryByTestId("interim-line-2")).not.toBeInTheDocument();
  expect(within(feed()).getByText("等待音频")).toBeInTheDocument();

  // 重新开始时残留的临时行也会被清空。
  await emitInterim({ interimId: 3, original: "stale interim" });
  expect(within(feed()).getByTestId("interim-line-3")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(2));
  expect(within(feed()).queryByTestId("interim-line-3")).not.toBeInTheDocument();
});

test("pipeline error event shows error banner", async () => {
  await renderReady();
  const user = userEvent.setup();
  await emitState(RUNNING_STATE);

  await emitError({ phase: "翻译", message: "google: HTTP 429" });

  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("翻译阶段出错");
  expect(alert).toHaveTextContent("google: HTTP 429");

  await user.click(screen.getByRole("button", { name: "关闭错误提示" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("shows idle readiness issues and opens settings from the warning card", async () => {
  vi.mocked(engineReadiness).mockResolvedValue(NOT_READY_RESULT);
  const onOpenSettings = vi.fn();
  renderWithProviders(<LivePage onOpenSettings={onOpenSettings} />);
  const user = userEvent.setup();

  const card = await screen.findByTestId("readiness-issues");
  expect(card).toHaveTextContent("语音识别：缺少本地 Whisper 模型，请在设置中下载");
  expect(card).not.toHaveAttribute("role");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getAllByRole("status")).toHaveLength(1);

  await user.click(within(card).getByRole("button", { name: "去检查设置" }));
  expect(onOpenSettings).toHaveBeenCalledTimes(1);
  expect(onOpenSettings).toHaveBeenCalledWith("asr");
});

test("omits readiness card when engines are ready", async () => {
  await renderReady();

  await waitFor(() => expect(engineReadiness).toHaveBeenCalled());
  await waitFor(() => expect(queryClient?.isFetching()).toBe(0));
  expect(screen.queryByTestId("readiness-issues")).not.toBeInTheDocument();
});

test("readiness card hides while running and omits settings button without callback", async () => {
  vi.mocked(engineReadiness).mockResolvedValue(NOT_READY_RESULT);
  await renderReady();

  expect(await screen.findByTestId("readiness-issues")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "去检查设置" })).not.toBeInTheDocument();

  await emitState(RUNNING_STATE);
  expect(screen.queryByTestId("readiness-issues")).not.toBeInTheDocument();

  await emitState(IDLE_STATE);
  expect(await screen.findByTestId("readiness-issues")).toBeInTheDocument();
});

test("stats show count and average latency", async () => {
  await renderReady();

  await emitSubtitle({ id: 1, original: "one", translated: "一", latencyMs: 200 });
  await emitSubtitle({ id: 2, original: "two", translated: "二", latencyMs: 400 });

  expect(screen.getByTestId("stat-segments")).toHaveTextContent("2");
  expect(screen.getByTestId("stat-latency")).toHaveTextContent("300 ms");
});

test("level meter reacts to audio level and resets when stopped", async () => {
  await renderReady();

  await emitLevel(0.5);
  expect(levelPercent()).toBe("0");

  await emitState(RUNNING_STATE);
  await emitLevel(0.72);
  expect(levelPercent()).toBe("72");

  await emitState(IDLE_STATE);
  expect(levelPercent()).toBe("0");

  // 停止后迟到的电平事件不得重新点亮电平表
  await emitLevel(0.4);
  expect(levelPercent()).toBe("0");
});

test("changing source patches audio settings and resets device", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "麦克风" }));

  await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(patchSettings).mock.calls[0][0]).toEqual({
    audio: { source: "microphone", deviceId: null },
  });

  await waitFor(() => expect(listAudioDevices).toHaveBeenCalledWith("microphone"));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "麦克风" })).toHaveAttribute("aria-pressed", "true"),
  );
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("麦克风阵列"),
  );
});

test("changing device patches the selected device id", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("combobox", { name: "输入设备" }));
  await user.keyboard("{ArrowDown}{Enter}");

  await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(patchSettings).mock.calls[0][0]).toEqual({
    audio: { deviceId: "spk-2" },
  });
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("显示器音频"),
  );
});

test("missing saved device surfaces placeholder and can be repaired from the dropdown", async () => {
  const settings = cloneSettings();
  settings.audio.deviceId = "spk-missing";
  vi.mocked(getSettings).mockResolvedValue(settings);
  renderLivePage();
  const user = userEvent.setup();

  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent(
      "原设备不可用，请重新选择",
    ),
  );

  await user.click(screen.getByRole("combobox", { name: "输入设备" }));
  const option = await screen.findByRole("option", { name: /扬声器 \(Realtek\)/ });
  await user.click(option);

  await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(patchSettings).mock.calls[0][0]).toEqual({
    audio: { deviceId: "spk-1" },
  });
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("扬声器 (Realtek)"),
  );
});

test("source change failure shows toast and keeps previous source", async () => {
  await renderReady();
  vi.mocked(patchSettings).mockRejectedValueOnce({ kind: "validation", message: "设置无效" });
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "麦克风" }));

  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("设置无效")));
  expect(screen.getByRole("button", { name: "系统声音" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "麦克风" })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("button", { name: "麦克风" })).toBeEnabled();
});

test("start failure shows toast and keeps idle controls", async () => {
  await renderReady();
  vi.mocked(startSession).mockRejectedValueOnce({ kind: "audio", message: "未找到音频设备" });
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "开始翻译" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("未找到音频设备")),
  );
  expect(screen.getByRole("button", { name: "开始翻译" })).toBeEnabled();
  expect(screen.getByRole("status")).toHaveTextContent("待机");
});

test("keeps only the latest 200 subtitles", async () => {
  await renderReady();
  const baseTs = new Date(2026, 11, 25, 12, 0, 0).getTime();

  await act(async () => {
    for (let index = 0; index < 201; index += 1) {
      eventMocks.handlers.subtitle?.({
        id: index + 1,
        sessionId: 42,
        tsMs: baseTs + index * 1000,
        original: `原文 ${index}`,
        translated: `译文 ${index}`,
        detectedLang: "en",
        durationMs: 500,
        latencyMs: 100,
      });
    }
  });

  const feed = screen.getByRole("log", { name: "字幕流" });
  expect(within(feed).queryByText("原文 0")).not.toBeInTheDocument();
  expect(within(feed).getByText("原文 1")).toBeInTheDocument();
  expect(within(feed).getByText("原文 200")).toBeInTheDocument();
});

test("session stats keep counting beyond the 200-entry feed cap", async () => {
  await renderReady();
  const baseTs = new Date(2026, 11, 25, 12, 0, 0).getTime();

  await act(async () => {
    for (let index = 0; index < 300; index += 1) {
      eventMocks.handlers.subtitle?.({
        id: index + 1,
        sessionId: 42,
        tsMs: baseTs + index * 1000,
        original: `原文 ${index}`,
        translated: `译文 ${index}`,
        detectedLang: "en",
        durationMs: 500,
        // 前 100 条 1000 ms，后 200 条 100 ms：全会话均值 400 ms，若按 200 条窗口计算仅 100 ms。
        latencyMs: index < 100 ? 1000 : 100,
      });
    }
  });

  expect(screen.getByTestId("stat-segments")).toHaveTextContent("300");
  expect(screen.getByTestId("stat-latency")).toHaveTextContent("400 ms");
  const feed = screen.getByRole("log", { name: "字幕流" });
  expect(within(feed).queryByText("原文 99")).not.toBeInTheDocument();
  expect(within(feed).getByText("原文 100")).toBeInTheDocument();
  expect(within(feed).getByText("原文 299")).toBeInTheDocument();
});

test("keeps subtitles and session totals across page switches", async () => {
  renderWithProviders(<LiveShellHarness />);
  const user = userEvent.setup();
  await waitFor(() => {
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("扬声器 (Realtek)");
    expect(eventMocks.handlers.subtitle).toBeTypeOf("function");
  });

  await emitSubtitle({ id: 1, original: "page one", translated: "第一页", latencyMs: 200 });
  await emitSubtitle({ id: 2, original: "page two", translated: "第二页", latencyMs: 400 });
  expect(screen.getByTestId("stat-segments")).toHaveTextContent("2");

  await user.click(screen.getByRole("button", { name: "切换页面" }));
  expect(screen.getByText("设置页占位")).toBeInTheDocument();
  expect(screen.queryByRole("log", { name: "字幕流" })).not.toBeInTheDocument();
  expect(eventMocks.unlisten.subtitle).not.toHaveBeenCalled();

  // LivePage 卸载期间事件仍由 Provider 订阅并累计。
  await emitSubtitle({ id: 3, original: "hidden page", translated: "后台页面", latencyMs: 600 });
  expect(eventMocks.handlers.subtitle).toBeTypeOf("function");

  await user.click(screen.getByRole("button", { name: "切换页面" }));
  expect(screen.getByTestId("stat-segments")).toHaveTextContent("3");
  expect(screen.getByTestId("stat-latency")).toHaveTextContent("400 ms");
  const feed = screen.getByRole("log", { name: "字幕流" });
  expect(within(feed).getByText("page one")).toBeInTheDocument();
  expect(within(feed).getByText("hidden page")).toBeInTheDocument();
});

test("session elapsed time continues across page switches mid-session", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 25, 12, 0, 0));
  try {
    renderWithProviders(<LiveShellHarness />);

    await emitState(RUNNING_STATE);
    expect(screen.getByTestId("stat-duration")).toHaveTextContent("00:00");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByTestId("stat-duration")).toHaveTextContent("00:02");

    fireEvent.click(screen.getByRole("button", { name: "切换页面" }));
    expect(screen.getByText("设置页占位")).toBeInTheDocument();

    // 页面隐藏期间 Provider 内的会话时钟继续计时。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    fireEvent.click(screen.getByRole("button", { name: "切换页面" }));
    expect(screen.getByTestId("stat-duration")).toHaveTextContent("00:05");

    // 停止后保留最终时长，新会话重新从 00:00 计时。
    await emitState(IDLE_STATE);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByTestId("stat-duration")).toHaveTextContent("00:05");

    await emitState(RUNNING_STATE);
    expect(screen.getByTestId("stat-duration")).toHaveTextContent("00:00");
  } finally {
    vi.useRealTimers();
  }
});

test("subscribes to pipeline events on mount and unlistens on unmount", async () => {
  const { unmount } = await renderReady();

  unmount();

  expect(eventMocks.unlisten.subtitle).toHaveBeenCalledTimes(1);
  expect(eventMocks.unlisten.interim).toHaveBeenCalledTimes(1);
  expect(eventMocks.unlisten.state).toHaveBeenCalledTimes(1);
  expect(eventMocks.unlisten.error).toHaveBeenCalledTimes(1);
  expect(eventMocks.unlisten.level).toHaveBeenCalledTimes(1);
});

test("pause and resume swap the secondary button and reflect the paused phase", async () => {
  await renderReady();
  const user = userEvent.setup();
  expect(screen.queryByRole("button", { name: "暂停" })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  const pauseButton = await screen.findByRole("button", { name: "暂停" });
  expect(pauseButton).toBeEnabled();
  await emitLevel(0.72);
  expect(levelPercent()).toBe("72");
  await emitInterim({ interimId: 1, original: "paused interim" });
  expect(screen.getByTestId("interim-line-1")).toBeInTheDocument();

  let resolvePause: (state: PipelineState) => void = () => {};
  const pausePromise = new Promise<PipelineState>((resolve) => {
    resolvePause = resolve;
  });
  vi.mocked(pauseSession).mockImplementationOnce(() => pausePromise);

  await user.click(pauseButton);
  await waitFor(() => expect(pauseSession).toHaveBeenCalledTimes(1));
  const busyPause = screen.getByRole("button", { name: "暂停" });
  await waitFor(() => expect(busyPause).toHaveAttribute("aria-busy", "true"));
  expect(busyPause).toBeDisabled();
  expect(screen.getByRole("button", { name: "停止翻译" })).toBeDisabled();

  await act(async () => {
    resolvePause({ ...RUNNING_STATE, phase: "paused" });
  });

  const resumeButton = await screen.findByRole("button", { name: "继续翻译" });
  expect(resumeButton).toBeEnabled();
  expect(screen.getByRole("status")).toHaveTextContent("已暂停");
  expect(screen.getByRole("button", { name: "停止翻译" })).toBeEnabled();
  expect(screen.queryByTestId("interim-line-1")).not.toBeInTheDocument();
  expect(levelPercent()).toBe("0");

  await user.click(resumeButton);
  await waitFor(() => expect(resumeSession).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "暂停" })).toBeInTheDocument(),
  );
  expect(screen.getByRole("status")).toHaveTextContent("监听中");
});

test("pause failure shows toast and keeps running controls", async () => {
  await renderReady();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  const pauseButton = await screen.findByRole("button", { name: "暂停" });
  vi.mocked(pauseSession).mockRejectedValueOnce({ kind: "audio", message: "捕获已停止" });

  await user.click(pauseButton);

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("捕获已停止")),
  );
  await waitFor(() => expect(screen.getByRole("button", { name: "暂停" })).toBeEnabled());
  expect(screen.getByRole("status")).toHaveTextContent("监听中");
});

test("switching source while running confirms, stops, saves and restarts the session", async () => {
  await renderReady();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await screen.findByRole("button", { name: "暂停" });

  const calls: string[] = [];
  vi.mocked(stopSession).mockImplementation(async () => {
    calls.push("stop");
    return IDLE_STATE;
  });
  vi.mocked(patchSettings).mockImplementation(async (patch) => {
    calls.push("save");
    const current = queryClient?.getQueryData<Settings>(["settings"]) ?? cloneSettings();
    return {
      ...current,
      audio: { ...current.audio, ...(patch.audio ?? {}) },
    } as Settings;
  });
  vi.mocked(startSession).mockImplementation(async () => {
    calls.push("start");
    return RUNNING_STATE;
  });

  await user.click(screen.getByRole("button", { name: "麦克风" }));

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("切换音频来源")).toBeInTheDocument();
  expect(dialog).toHaveTextContent(/结束当前的翻译会话/);
  expect(within(dialog).getByRole("button", { name: "取消" })).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "确认切换" })).toBeInTheDocument();
  expect(patchSettings).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(patchSettings).not.toHaveBeenCalled();
  expect(stopSession).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "停止翻译" })).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "麦克风" }));
  const confirmDialog = await screen.findByRole("dialog");
  await user.click(within(confirmDialog).getByRole("button", { name: "确认切换" }));

  await waitFor(() => expect(calls).toEqual(["stop", "save", "start"]));
  const saved = vi.mocked(patchSettings).mock.calls.at(-1)?.[0];
  expect(saved).toEqual({ audio: { source: "microphone", deviceId: null } });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "系统声音" })).toHaveAttribute(
      "aria-pressed",
      "false",
    ),
  );
});

test("switching device while running confirms and restarts with the selected device", async () => {
  await renderReady();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await screen.findByRole("button", { name: "暂停" });

  await user.click(screen.getByRole("combobox", { name: "输入设备" }));
  const option = await screen.findByRole("option", { name: /显示器音频/ });
  await user.click(option);

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("切换音频来源")).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "确认切换" }));

  await waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(patchSettings).mock.calls.at(-1)?.[0]).toEqual({
    audio: { deviceId: "spk-2" },
  });
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("mid-session switch failure toasts and does not restart the session", async () => {
  await renderReady();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await screen.findByRole("button", { name: "暂停" });
  vi.mocked(patchSettings).mockRejectedValueOnce({ kind: "validation", message: "设置无效" });

  await user.click(screen.getByRole("button", { name: "麦克风" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认切换" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("设置无效")),
  );
  expect(stopSession).toHaveBeenCalledTimes(1);
  expect(startSession).toHaveBeenCalledTimes(1);
});

test("failed subtitle row retries and replaces the translation in place", async () => {
  await renderReady();
  const user = userEvent.setup();
  const feed = () => screen.getByRole("log", { name: "字幕流" });

  await emitSubtitle({ id: 7, original: "hello", translated: null, latencyMs: 350 });
  await emitSubtitle({ id: 8, original: "other", translated: "其它", latencyMs: 200 });

  let resolveRetry: (segment: SubtitleSegment) => void = () => {};
  const retryPromise = new Promise<SubtitleSegment>((resolve) => {
    resolveRetry = resolve;
  });
  vi.mocked(retranslateSegment).mockImplementationOnce(() => retryPromise);

  await user.click(within(feed()).getByRole("button", { name: "重试翻译" }));
  await waitFor(() => expect(retranslateSegment).toHaveBeenCalledWith(7));
  const retryingButton = within(feed()).getByRole("button", { name: "重试翻译" });
  expect(retryingButton).toBeDisabled();
  expect(retryingButton).toHaveAttribute("aria-busy", "true");

  await act(async () => {
    resolveRetry({
      id: 7,
      sessionId: 42,
      tsMs: new Date(2026, 11, 25, 12, 34, 56).getTime(),
      original: "hello",
      translated: "你好",
      detectedLang: "en",
      durationMs: 1200,
      latencyMs: 350,
    });
  });

  await waitFor(() =>
    expect(within(feed()).queryByRole("button", { name: "重试翻译" })).not.toBeInTheDocument(),
  );
  expect(within(feed()).getByText("你好")).toBeInTheDocument();
  const rows = within(feed()).getAllByRole("listitem");
  expect(rows.map((row) => row.getAttribute("data-segment-id"))).toEqual(["7", "8"]);
  expect(rows[0]).toHaveClass("virtual-row");
});

test("retry failure shows toast and re-enables the retry button", async () => {
  await renderReady();
  const user = userEvent.setup();
  vi.mocked(retranslateSegment).mockRejectedValueOnce({
    kind: "provider",
    message: "翻译服务不可用",
  });
  await emitSubtitle({ id: 9, original: "retry me", translated: null });

  await user.click(screen.getByRole("button", { name: "重试翻译" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("翻译服务不可用")),
  );
  const retryButton = screen.getByRole("button", { name: "重试翻译" });
  await waitFor(() => expect(retryButton).toBeEnabled());
  expect(retryButton).not.toHaveAttribute("aria-busy", "true");
});

test("level meter renders a VAD threshold line at the sqrt-scaled RMS position", async () => {
  await renderReady();

  const line = screen.getByTestId("vad-threshold-line");
  const expected = Math.min(100, Math.sqrt(DEFAULT_SETTINGS.audio.threshold) * 100);
  expect(line).toHaveStyle({ bottom: `${expected}%` });
  expect(line).toHaveAttribute("aria-label", "语音检测阈值");
  expect(screen.getByText(`语音检测阈值 ${Math.round(expected)}%`)).toBeInTheDocument();
  expect(screen.getByText(`当前 ${levelPercent()}%`)).toBeInTheDocument();
});

test("readiness jump targets translation when only translation is not ready", async () => {
  vi.mocked(engineReadiness).mockResolvedValue({
    asr: { ready: true, detail: "本地 Whisper 模型已就绪" },
    translation: { ready: false, detail: "请填写翻译服务 API Key" },
    issues: ["翻译服务：请填写翻译服务 API Key"],
  });
  const onOpenSettings = vi.fn();
  renderWithProviders(<LivePage onOpenSettings={onOpenSettings} />);
  const user = userEvent.setup();

  const card = await screen.findByTestId("readiness-issues");
  await user.click(within(card).getByRole("button", { name: "去检查设置" }));
  expect(onOpenSettings).toHaveBeenCalledWith("translation");
});

test("audio phase error offers restart that clears the banner and starts a new session", async () => {
  await renderReady();
  const user = userEvent.setup();

  await emitError({ phase: "音频", message: "未找到音频设备" });
  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("音频阶段出错");
  expect(within(alert).queryByRole("button", { name: "检查设置" })).not.toBeInTheDocument();

  await user.click(within(alert).getByRole("button", { name: "重新开始" }));

  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("button", { name: "停止翻译" })).toBeInTheDocument());
  expect(screen.getByRole("status")).toHaveTextContent("监听中");
});

test("recognition, translation and session errors offer settings jump to the right section", async () => {
  const onOpenSettings = vi.fn();
  const view = renderWithProviders(<LivePage onOpenSettings={onOpenSettings} />);
  const user = userEvent.setup();
  await waitFor(() =>
    expect(eventMocks.handlers.error).toBeTypeOf("function"),
  );

  await emitError({ phase: "识别", message: "模型加载失败" });
  let alert = screen.getByRole("alert");
  await user.click(within(alert).getByRole("button", { name: "检查设置" }));
  expect(onOpenSettings).toHaveBeenLastCalledWith("asr");

  await emitError({ phase: "翻译", message: "google: HTTP 429" });
  alert = screen.getByRole("alert");
  await user.click(within(alert).getByRole("button", { name: "检查设置" }));
  expect(onOpenSettings).toHaveBeenLastCalledWith("translation");

  await emitError({ phase: "会话", message: "会话已关闭" });
  alert = screen.getByRole("alert");
  await user.click(within(alert).getByRole("button", { name: "检查设置" }));
  expect(onOpenSettings).toHaveBeenLastCalledWith(undefined);

  await user.click(within(alert).getByRole("button", { name: "关闭错误提示" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  view.unmount();
});

test("stopping a session with segments shows a dismissible summary and opens history", async () => {
  const onOpenHistory = vi.fn();
  const user = userEvent.setup();
  renderWithProviders(<LivePage onOpenHistory={onOpenHistory} />);
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("扬声器 (Realtek)"),
  );
  await emitState(RUNNING_STATE);
  await emitSubtitle({ id: 1, original: "hello", translated: "你好", latencyMs: 200 });
  await emitSubtitle({ id: 2, original: "world", translated: null, latencyMs: 400 });

  await user.click(screen.getByRole("button", { name: "停止翻译" }));
  await waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));

  const summary = await screen.findByTestId("session-summary");
  expect(summary).toHaveTextContent("会话已结束");
  expect(summary).toHaveTextContent("共 2 段字幕");
  expect(summary).toHaveTextContent("平均延迟 300 ms");
  expect(summary).toHaveTextContent("失败 1 段");
  expect(summary).toHaveTextContent(/时长 \d{2}:\d{2}/);
  expect(screen.getAllByRole("status")).toHaveLength(1);

  await user.click(within(summary).getByRole("button", { name: "查看历史记录" }));
  expect(onOpenHistory).toHaveBeenCalledTimes(1);

  await user.click(within(summary).getByRole("button", { name: "关闭" }));
  expect(screen.queryByTestId("session-summary")).not.toBeInTheDocument();
});

test("session summary clears on the next start and does not show after empty sessions", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1));
  await user.click(screen.getByRole("button", { name: "停止翻译" }));
  await waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId("session-summary")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(2));
  await emitSubtitle({ id: 1, original: "hello", translated: "你好" });
  await emitState(IDLE_STATE);
  expect(await screen.findByTestId("session-summary")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "开始翻译" }));
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(3));
  expect(screen.queryByTestId("session-summary")).not.toBeInTheDocument();
});

test("shows truncation notice beyond 200 subtitles and opens history", async () => {
  const onOpenHistory = vi.fn();
  renderWithProviders(<LivePage onOpenHistory={onOpenHistory} />);
  const user = userEvent.setup();
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("扬声器 (Realtek)"),
  );
  const baseTs = new Date(2026, 11, 25, 12, 0, 0).getTime();

  const emitMany = async (count: number) => {
    await act(async () => {
      eventMocks.handlers.subtitle?.({
        id: count,
        sessionId: 42,
        tsMs: baseTs + count * 1000,
        original: `原文 ${count}`,
        translated: `译文 ${count}`,
        detectedLang: "en",
        durationMs: 500,
        latencyMs: 100,
      });
    });
  };
  await act(async () => {
    for (let index = 1; index <= 200; index += 1) {
      eventMocks.handlers.subtitle?.({
        id: index,
        sessionId: 42,
        tsMs: baseTs + index * 1000,
        original: `原文 ${index}`,
        translated: `译文 ${index}`,
        detectedLang: "en",
        durationMs: 500,
        latencyMs: 100,
      });
    }
  });
  expect(screen.queryByTestId("truncation-notice")).not.toBeInTheDocument();

  await emitMany(201);

  const notice = screen.getByTestId("truncation-notice");
  expect(notice).toHaveTextContent("仅显示最近 200 条字幕，完整记录已保存到历史记录");
  await user.click(within(notice).getByRole("button", { name: "查看历史记录" }));
  expect(onOpenHistory).toHaveBeenCalledTimes(1);
});

test("live subtitle copy writes formatted segment text to the clipboard", async () => {
  await renderReady();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  const feed = () => screen.getByRole("log", { name: "字幕流" });

  await emitSubtitle({ id: 1, original: "hello", translated: "你好" });
  await emitSubtitle({ id: 2, original: "raw only", translated: null });

  const copyButtons = within(feed()).getAllByRole("button", { name: "复制字幕" });
  expect(copyButtons).toHaveLength(2);

  await user.click(copyButtons[0]);
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("hello\n你好"));
  expect(toast.success).toHaveBeenCalledWith("已复制到剪贴板");

  await user.click(copyButtons[1]);
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("raw only"));
});

test("feed header keeps the subtitle count without duplicating the running indicator", async () => {
  await renderReady();
  await emitState(RUNNING_STATE);
  await emitSubtitle({ id: 1, original: "hello", translated: "你好" });

  expect(screen.getAllByRole("status")).toHaveLength(1);
  expect(screen.getByRole("status")).toHaveTextContent("监听中");
  expect(screen.getByRole("log", { name: "字幕流" })).toBeInTheDocument();
  expect(screen.getByText("实时字幕")).toBeInTheDocument();
  expect(screen.getByText("1 条")).toBeInTheDocument();
  expect(screen.queryByText("正在监听新语音…")).not.toBeInTheDocument();
  expect(screen.queryByText("停止后仍可回看本次字幕")).not.toBeInTheDocument();
});
