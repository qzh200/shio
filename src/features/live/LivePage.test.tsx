import { useState, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getPipelineState, listAudioDevices, startSession, stopSession } from "@/lib/api/session";
import { getSettings, saveSettings } from "@/lib/api/settings";
import type {
  AudioDeviceInfo,
  AudioLevelPayload,
  AudioSourceKind,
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
    state?: (payload: PipelineState) => void;
    error?: (payload: PipelineErrorPayload) => void;
    level?: (payload: AudioLevelPayload) => void;
  },
  unlisten: {
    subtitle: vi.fn(),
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
}));

vi.mock("@/lib/api/session", () => ({
  startSession: vi.fn(),
  stopSession: vi.fn(),
  getPipelineState: vi.fn(),
  listAudioDevices: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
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
    expect(eventMocks.handlers.state).toBeTypeOf("function");
    expect(eventMocks.handlers.error).toBeTypeOf("function");
    expect(eventMocks.handlers.level).toBeTypeOf("function");
  });
  return view;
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
  eventMocks.handlers.state = undefined;
  eventMocks.handlers.error = undefined;
  eventMocks.handlers.level = undefined;
  for (const fn of Object.values(eventMocks.unlisten)) fn.mockClear();
  vi.mocked(getPipelineState).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(startSession).mockReset().mockResolvedValue(RUNNING_STATE);
  vi.mocked(stopSession).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(listAudioDevices)
    .mockReset()
    .mockImplementation(async (kind) => DEVICES[kind]);
  vi.mocked(getSettings).mockReset().mockResolvedValue(cloneSettings());
  vi.mocked(saveSettings)
    .mockReset()
    .mockImplementation(async (next) => next);
  vi.mocked(toast.error).mockReset();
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
  expect(screen.getByRole("button", { name: "系统声音" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "麦克风" })).toBeDisabled();
  expect(screen.getByText("停止后可切换")).toBeInTheDocument();

  await emitState({ running: true, sessionId: 42, phase: "recognizing", error: null });
  expect(screen.getByRole("status")).toHaveTextContent("识别中");
  await emitState({ running: true, sessionId: 42, phase: "translating", error: null });
  expect(screen.getByRole("status")).toHaveTextContent("翻译中");

  await user.click(screen.getByRole("button", { name: "停止翻译" }));
  await waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole("button", { name: "开始翻译" })).toBeInTheDocument());
  expect(screen.getByRole("status")).toHaveTextContent("待机");
  expect(screen.getByRole("button", { name: "系统声音" })).toBeEnabled();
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

test("changing source saves settings and resets device", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "麦克风" }));

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.audio.source).toBe("microphone");
  expect(next.audio.deviceId).toBeNull();
  expect(next.asr).toEqual(DEFAULT_SETTINGS.asr);
  expect(next.translation).toEqual(DEFAULT_SETTINGS.translation);

  await waitFor(() => expect(listAudioDevices).toHaveBeenCalledWith("microphone"));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "麦克风" })).toHaveAttribute("aria-pressed", "true"),
  );
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("麦克风阵列"),
  );
});

test("changing device saves the selected device id", async () => {
  await renderReady();
  const user = userEvent.setup();

  await user.click(screen.getByRole("combobox", { name: "输入设备" }));
  await user.keyboard("{ArrowDown}{Enter}");

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.audio.deviceId).toBe("spk-2");
  expect(next.audio.source).toBe("loopback");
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

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.audio.deviceId).toBe("spk-1");
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "输入设备" })).toHaveTextContent("扬声器 (Realtek)"),
  );
});

test("source change failure shows toast and keeps previous source", async () => {
  await renderReady();
  vi.mocked(saveSettings).mockRejectedValueOnce({ kind: "validation", message: "设置无效" });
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
  expect(eventMocks.unlisten.state).toHaveBeenCalledTimes(1);
  expect(eventMocks.unlisten.error).toHaveBeenCalledTimes(1);
  expect(eventMocks.unlisten.level).toHaveBeenCalledTimes(1);
});
