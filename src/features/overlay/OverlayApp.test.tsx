import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hideOverlay, showMainWindow, toggleOverlayShowOriginal } from "@/lib/api/overlay";
import { getPipelineState, startSession, stopSession } from "@/lib/api/session";
import { getSettings } from "@/lib/api/settings";
import type {
  AudioLevelPayload,
  InterimSubtitle,
  OverlaySettings,
  PipelineState,
  Settings,
  SubtitleSegment,
} from "@/types";
import { OverlayApp } from "./OverlayApp";

const eventMocks = vi.hoisted(() => ({
  handlers: {} as {
    subtitle?: (payload: SubtitleSegment) => void;
    interim?: (payload: InterimSubtitle) => void;
    state?: (payload: PipelineState) => void;
    settings?: (payload: Settings) => void;
    level?: (payload: AudioLevelPayload) => void;
  },
  unlisten: {
    subtitle: vi.fn(),
    interim: vi.fn(),
    state: vi.fn(),
    settings: vi.fn(),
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
  onSettingsChanged: vi.fn((cb: (payload: Settings) => void) => {
    eventMocks.handlers.settings = cb;
    return Promise.resolve(eventMocks.unlisten.settings);
  }),
  onAudioLevel: vi.fn((cb: (payload: AudioLevelPayload) => void) => {
    eventMocks.handlers.level = cb;
    return Promise.resolve(eventMocks.unlisten.level);
  }),
}));

vi.mock("@/lib/api/session", () => ({
  getPipelineState: vi.fn(),
  startSession: vi.fn(),
  stopSession: vi.fn(),
  pauseSession: vi.fn(),
  resumeSession: vi.fn(),
  testAsr: vi.fn(),
  testTranslation: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
}));

vi.mock("@/lib/api/overlay", () => ({
  showOverlay: vi.fn(),
  hideOverlay: vi.fn(),
  toggleOverlay: vi.fn(),
  showMainWindow: vi.fn(),
  setOverlayClickThrough: vi.fn(),
  resetOverlayPosition: vi.fn(),
  setOverlayPreset: vi.fn(),
  toggleOverlayShowOriginal: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));

const IDLE_STATE: PipelineState = {
  running: false,
  sessionId: null,
  phase: "idle",
  error: null,
};

const DEFAULT_OVERLAY: OverlaySettings = {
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
};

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
    llm: { baseUrl: "http://localhost:11434/v1", apiKey: "", model: "qwen3:4b" },
    libretranslate: { baseUrl: "https://libretranslate.com", apiKey: "" },
  },
  overlay: DEFAULT_OVERLAY,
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

function makeSettings(overlay: Partial<OverlaySettings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, overlay: { ...DEFAULT_OVERLAY, ...overlay } };
}

function segment(id: number, original: string, translated: string | null): SubtitleSegment {
  return {
    id,
    sessionId: 1,
    tsMs: id * 1000,
    original,
    translated,
    detectedLang: "en",
    durationMs: 1200,
    latencyMs: 300,
  };
}

function emitSubtitle(payload: SubtitleSegment) {
  act(() => eventMocks.handlers.subtitle!(payload));
}

function emitInterim(payload: Pick<InterimSubtitle, "original"> & Partial<InterimSubtitle>) {
  act(() =>
    eventMocks.handlers.interim!({
      sessionId: 1,
      interimId: 1,
      tsMs: 1000,
      detectedLang: "en",
      durationMs: 1200,
      ...payload,
    }),
  );
}

function emitState(payload: PipelineState) {
  act(() => eventMocks.handlers.state!(payload));
}

function emitSettings(payload: Settings) {
  act(() => eventMocks.handlers.settings!(payload));
}

async function renderOverlay(settings: Settings = DEFAULT_SETTINGS) {
  vi.mocked(getSettings).mockResolvedValue(settings);
  const view = render(
    <TooltipProvider>
      <OverlayApp />
    </TooltipProvider>,
  );
  await screen.findByTestId("overlay-card");
  await waitFor(() => {
    expect(eventMocks.handlers.subtitle).toBeTypeOf("function");
    expect(eventMocks.handlers.interim).toBeTypeOf("function");
    expect(eventMocks.handlers.state).toBeTypeOf("function");
    expect(eventMocks.handlers.settings).toBeTypeOf("function");
    expect(eventMocks.handlers.level).toBeTypeOf("function");
  });
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  eventMocks.handlers = {};
  vi.mocked(getSettings).mockResolvedValue(DEFAULT_SETTINGS);
  vi.mocked(getPipelineState).mockResolvedValue(IDLE_STATE);
  vi.mocked(startSession).mockResolvedValue({
    running: true,
    sessionId: 1,
    phase: "listening",
    error: null,
  });
  vi.mocked(stopSession).mockResolvedValue(IDLE_STATE);
  vi.mocked(hideOverlay).mockResolvedValue(undefined);
  vi.mocked(showMainWindow).mockResolvedValue(undefined);
});

test("shows empty state with a start pill before any subtitle", async () => {
  await renderOverlay();
  expect(screen.getByText(/等待音频/)).toBeInTheDocument();
  const startPill = screen.getByRole("button", { name: "开始监听" });
  expect(startPill).toBeInTheDocument();

  const user = userEvent.setup();
  await user.click(startPill);
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1));
});

test("renders latest lines respecting maxLines and showOriginal", async () => {
  await renderOverlay(makeSettings({ maxLines: 2, showOriginal: true }));

  emitSubtitle(segment(1, "第一条原文", "第一条译文"));
  emitSubtitle(segment(2, "第二条原文", "第二条译文"));
  emitSubtitle(segment(3, "第三条原文", "第三条译文"));

  expect(screen.queryByText(/等待音频/)).not.toBeInTheDocument();
  expect(screen.queryByText("第一条译文")).not.toBeInTheDocument();
  expect(screen.queryByText("第一条原文")).not.toBeInTheDocument();
  expect(screen.getByText("第二条译文")).toBeInTheDocument();
  expect(screen.getByText("第二条原文")).toBeInTheDocument();
  expect(screen.getByText("第三条译文")).toBeInTheDocument();
  expect(screen.getByText("第三条原文")).toBeInTheDocument();
});

test("latest final line is emphasized while earlier lines are dimmed", async () => {
  await renderOverlay();

  emitSubtitle(segment(1, "first original", "第一条"));
  emitSubtitle(segment(2, "second original", "第二条"));

  const first = screen.getByTestId("overlay-line-1");
  const latest = screen.getByTestId("overlay-line-2");
  expect(first).toHaveClass("opacity-60");
  expect(latest).toHaveClass("opacity-100");
  expect(latest).not.toHaveClass("opacity-60");
  expect(within(first).getByText("第一条")).toHaveClass("font-medium");
  expect(within(latest).getByText("第二条")).toHaveClass("font-semibold");
});

test("interim subtitle shows as pending last line and is replaced by matching final", async () => {
  await renderOverlay();
  emitState({ running: true, sessionId: 1, phase: "recognizing", error: null });

  emitInterim({ interimId: 3, original: "pending original" });

  const pending = screen.getByTestId("overlay-interim");
  expect(pending).toHaveTextContent("pending original");
  expect(pending).toHaveTextContent("翻译中…");
  expect(screen.queryByText(/等待音频/)).not.toBeInTheDocument();

  // 只保留最新一条临时字幕。
  emitInterim({ interimId: 4, original: "newer pending" });
  expect(screen.getAllByTestId("overlay-interim")).toHaveLength(1);
  expect(screen.getByTestId("overlay-interim")).toHaveTextContent("newer pending");

  // 原文不匹配的最终字幕不清除临时行。
  emitSubtitle(segment(1, "other original", "其它译文"));
  expect(screen.getByTestId("overlay-interim")).toHaveTextContent("newer pending");

  emitSubtitle(segment(2, "newer pending", "更新的译文"));

  expect(screen.queryByTestId("overlay-interim")).not.toBeInTheDocument();
  const line = screen.getByTestId("overlay-line-2");
  expect(within(line).getByText("更新的译文")).toBeInTheDocument();
  expect(within(line).getByText("newer pending")).toBeInTheDocument();
});

test("interim subtitle clears on stop, pipeline stop event, and start", async () => {
  await renderOverlay();
  const user = userEvent.setup();
  emitState({ running: true, sessionId: 1, phase: "translating", error: null });

  emitInterim({ interimId: 5, original: "待翻译" });
  expect(screen.getByTestId("overlay-interim")).toBeInTheDocument();

  emitState(IDLE_STATE);
  expect(screen.queryByTestId("overlay-interim")).not.toBeInTheDocument();

  emitState({ running: true, sessionId: 1, phase: "translating", error: null });
  emitInterim({ interimId: 6, original: "再待翻译" });
  expect(screen.getByTestId("overlay-interim")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "停止" }));
  await waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByTestId("overlay-interim")).not.toBeInTheDocument());

  emitInterim({ interimId: 7, original: "开始前残留" });
  expect(screen.getByTestId("overlay-interim")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "开始" }));
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByTestId("overlay-interim")).not.toBeInTheDocument());
});

test("top bar auto-hides until the frame is hovered or focused", async () => {
  await renderOverlay();

  const frame = screen.getByTestId("overlay-frame");
  const topBar = screen.getByTestId("overlay-top-bar");
  expect(frame).toHaveClass("group/frame");
  expect(topBar).toHaveClass("opacity-0");
  expect(topBar).toHaveClass("group-hover/frame:opacity-100");
  expect(topBar).toHaveClass("group-focus-within/frame:opacity-100");

  const hide = screen.getByRole("button", { name: "隐藏" });
  expect(hide).toBeEnabled();
  hide.focus();
  expect(hide).toHaveFocus();
});

test("auto-fades the frame after 15s without caption activity and restores on activity", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(getSettings).mockResolvedValue(DEFAULT_SETTINGS);
    render(
      <TooltipProvider>
        <OverlayApp />
      </TooltipProvider>,
    );
    await act(async () => {});
    await act(async () => {});

    const frame = screen.getByTestId("overlay-frame");
    expect(frame).toHaveAttribute("data-idle", "false");
    expect(frame).not.toHaveClass("opacity-60");

    emitState({ running: true, sessionId: 1, phase: "listening", error: null });
    expect(frame).toHaveAttribute("data-idle", "false");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_999);
    });
    expect(frame).toHaveAttribute("data-idle", "false");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(frame).toHaveAttribute("data-idle", "true");
    expect(frame).toHaveClass("opacity-60", "hover:opacity-100");

    // 最终字幕活动恢复整窗不透明度并重新计时。
    emitSubtitle(segment(1, "hello again", "又来了"));
    expect(frame).toHaveAttribute("data-idle", "false");
    expect(frame).not.toHaveClass("opacity-60");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(frame).toHaveAttribute("data-idle", "true");

    // 临时字幕活动同样恢复。
    emitInterim({ interimId: 8, original: "pending again" });
    expect(frame).toHaveAttribute("data-idle", "false");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(frame).toHaveAttribute("data-idle", "true");

    // 停止会话立即恢复并取消计时。
    emitState(IDLE_STATE);
    expect(frame).toHaveAttribute("data-idle", "false");
    expect(frame).not.toHaveClass("opacity-60");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(frame).toHaveAttribute("data-idle", "false");
  } finally {
    vi.useRealTimers();
  }
});

test("hides original text when showOriginal is false", async () => {
  await renderOverlay(makeSettings({ showOriginal: false }));

  emitSubtitle(segment(1, "Only translated matters", "只需要译文"));

  expect(screen.getByText("只需要译文")).toBeInTheDocument();
  expect(screen.queryByText("Only translated matters")).not.toBeInTheDocument();
});

test("null translation shows failure badge while keeping original", async () => {
  await renderOverlay();

  emitSubtitle(segment(4, "这是一段没有翻译成功的原文", null));

  expect(await screen.findByText("翻译失败")).toBeInTheDocument();
  expect(screen.getByText("这是一段没有翻译成功的原文")).toBeInTheDocument();
});

test("settings-changed updates fontSize and opacity", async () => {
  await renderOverlay();

  emitSettings(makeSettings({ fontSize: 32, opacity: 0.5 }));

  await waitFor(() => {
    expect(screen.getByTestId("overlay-card")).toHaveStyle({
      fontSize: "32px",
      opacity: "0.5",
    });
  });
  expect(screen.getByTestId("overlay-content")).toHaveStyle({ fontSize: "32px" });
});

test("status dot and buttons reflect pipeline state", async () => {
  await renderOverlay();
  const user = userEvent.setup();

  expect(screen.getByText("待机")).toBeInTheDocument();
  expect(screen.getByTestId("overlay-status-dot")).toHaveClass("bg-muted-foreground/60");
  expect(screen.getByRole("button", { name: "开始" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "开始监听" })).toBeInTheDocument();

  emitState({ running: true, sessionId: 7, phase: "listening", error: null });

  expect(screen.getByText("监听中")).toBeInTheDocument();
  const dot = screen.getByTestId("overlay-status-dot");
  expect(dot).toHaveClass("bg-success");
  expect(dot).toHaveClass("motion-safe:animate-pulse");
  expect(screen.queryByRole("button", { name: "开始" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "开始监听" })).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "停止" }));
  await waitFor(() => expect(stopSession).toHaveBeenCalledTimes(1));

  await user.click(screen.getByRole("button", { name: "主窗口" }));
  expect(showMainWindow).toHaveBeenCalledTimes(1);
});

test("start and hide buttons invoke their APIs", async () => {
  await renderOverlay();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "开始" }));
  await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1));

  await user.click(screen.getByRole("button", { name: "隐藏" }));
  await waitFor(() => expect(hideOverlay).toHaveBeenCalledTimes(1));
});

test("top bar is a drag region only when unlocked", async () => {
  await renderOverlay(makeSettings({ locked: false, clickThrough: false }));

  const topBar = screen.getByTestId("overlay-top-bar");
  expect(topBar).toHaveAttribute("data-tauri-drag-region");
  expect(screen.queryByTestId("overlay-click-through-badge")).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText("点击穿透已开启，可在主窗口或托盘关闭"),
  ).not.toBeInTheDocument();

  emitSettings(makeSettings({ locked: true, clickThrough: true }));

  await waitFor(() => {
    expect(screen.getByTestId("overlay-top-bar")).not.toHaveAttribute("data-tauri-drag-region");
  });
});

test("click-through badge is persistently visible and outside the top bar", async () => {
  await renderOverlay(makeSettings({ clickThrough: true }));

  const topBar = screen.getByTestId("overlay-top-bar");
  const badge = screen.getByTestId("overlay-click-through-badge");
  expect(badge).toBeVisible();
  expect(badge).toHaveAttribute("role", "img");
  expect(badge).toHaveAttribute("aria-label", "点击穿透已开启，可在主窗口或托盘关闭");
  expect(within(topBar).queryByTestId("overlay-click-through-badge")).not.toBeInTheDocument();
  expect(within(badge).getByText("点击穿透")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "开始监听" })).toBeInTheDocument();

  emitState({ running: true, sessionId: 1, phase: "listening", error: null });
  expect(screen.getByTestId("overlay-click-through-badge")).toBeVisible();
  expect(screen.queryByRole("button", { name: "开始监听" })).not.toBeInTheDocument();

  emitSettings(makeSettings({ clickThrough: false }));
  await waitFor(() => {
    expect(screen.queryByTestId("overlay-click-through-badge")).not.toBeInTheDocument();
  });
});

test("click-through badge picks up high contrast styling", async () => {
  await renderOverlay(makeSettings({ clickThrough: true, contrast: "high" }));
  expect(screen.getByTestId("overlay-click-through-badge")).toHaveClass("overlay-contrast-high");
});

test("syncs initial pipeline state from getPipelineState", async () => {
  vi.mocked(getPipelineState).mockResolvedValue({
    running: true,
    sessionId: 9,
    phase: "translating",
    error: null,
  });

  await renderOverlay();

  expect(await screen.findByText("翻译中")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument();
});

test("unsubscribes event listeners on unmount", async () => {
  const { unmount } = await renderOverlay();

  unmount();

  await waitFor(() => {
    expect(eventMocks.unlisten.subtitle).toHaveBeenCalledTimes(1);
    expect(eventMocks.unlisten.interim).toHaveBeenCalledTimes(1);
    expect(eventMocks.unlisten.state).toHaveBeenCalledTimes(1);
    expect(eventMocks.unlisten.settings).toHaveBeenCalledTimes(1);
    expect(eventMocks.unlisten.level).toHaveBeenCalledTimes(1);
  });
});

test("high contrast mode applies the contrast class and overlay-text to captions", async () => {
  await renderOverlay(makeSettings({ contrast: "high" }));

  const card = screen.getByTestId("overlay-card");
  expect(card).toHaveClass("overlay-contrast-high");
  expect(screen.getByText("等待音频…")).toHaveClass("overlay-text");

  emitState({ running: true, sessionId: 1, phase: "listening", error: null });
  emitSubtitle(segment(1, "high contrast original", "高对比译文"));
  expect(screen.getByText("高对比译文")).toHaveClass("overlay-text");
  expect(screen.getByText("high contrast original")).toHaveClass("overlay-text");

  emitInterim({ interimId: 2, original: "pending high contrast" });
  expect(screen.getByText("pending high contrast")).toHaveClass("overlay-text");
  expect(screen.getByText("翻译中…")).toHaveClass("overlay-text");

  emitSettings(makeSettings({ contrast: "normal" }));
  await waitFor(() => expect(card).not.toHaveClass("overlay-contrast-high"));
});

test("original toggle calls the API and reflects the returned settings", async () => {
  await renderOverlay();
  const user = userEvent.setup();
  vi.mocked(toggleOverlayShowOriginal)
    .mockResolvedValueOnce(makeSettings({ showOriginal: false }))
    .mockResolvedValueOnce(makeSettings({ showOriginal: true }));

  const hideOriginal = screen.getByRole("button", { name: "隐藏原文" });
  expect(hideOriginal).toBeInTheDocument();
  expect(hideOriginal).toHaveAttribute("aria-pressed", "true");
  expect(hideOriginal).toHaveTextContent("原文");
  expect(screen.queryByRole("button", { name: "显示原文" })).not.toBeInTheDocument();

  await user.click(hideOriginal);
  await waitFor(() => expect(toggleOverlayShowOriginal).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "显示原文" })).toBeInTheDocument(),
  );
  const showOriginal = screen.getByRole("button", { name: "显示原文" });
  expect(showOriginal).toHaveAttribute("aria-pressed", "false");
  expect(showOriginal).toHaveTextContent("原文");

  emitSubtitle(segment(1, "should stay hidden", "只显示译文"));
  expect(screen.getByText("只显示译文")).toBeInTheDocument();
  expect(screen.queryByText("should stay hidden")).not.toBeInTheDocument();

  await user.click(showOriginal);
  await waitFor(() => expect(toggleOverlayShowOriginal).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "隐藏原文" })).toBeInTheDocument(),
  );
  expect(screen.getByRole("button", { name: "隐藏原文" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("should stay hidden")).toBeInTheDocument();
});

test("overlay icon buttons expose accessible names and invoke their actions", async () => {
  await renderOverlay();
  const user = userEvent.setup();

  const mainWindow = screen.getByRole("button", { name: "主窗口" });
  const hide = screen.getByRole("button", { name: "隐藏" });
  expect(mainWindow).toBeEnabled();
  expect(hide).toBeEnabled();

  await user.click(mainWindow);
  expect(showMainWindow).toHaveBeenCalledTimes(1);

  await user.click(hide);
  await waitFor(() => expect(hideOverlay).toHaveBeenCalledTimes(1));
});

test("paused phase shows its label without pulsing and keeps the stop control", async () => {
  await renderOverlay();

  emitState({ running: true, sessionId: 1, phase: "paused", error: null });

  expect(screen.getByRole("status")).toHaveTextContent("已暂停");
  expect(screen.getByTestId("overlay-status-dot")).not.toHaveClass("motion-safe:animate-pulse");
  expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "开始" })).not.toBeInTheDocument();
});
