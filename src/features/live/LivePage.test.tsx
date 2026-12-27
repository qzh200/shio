import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { EngineReadiness, PipelineState, SubtitleSegment } from "@/types";
import { LivePage } from "./LivePage";

const invokeMock = vi.hoisted(() => vi.fn());
// vi.hoisted 在静态 import 之前执行，只能用动态 import 复用测试辅助模块。
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);

const READY: EngineReadiness = {
  asr: { ready: true, code: "asr.model_ready", detail: "Whisper 模型已就绪" },
  translation: { ready: true, code: "translation.ready", detail: "Google 可用" },
  issues: [],
};

const RUNNING_STATE: PipelineState = { running: true, sessionId: 1, phase: "listening", error: null };

const SEGMENT: SubtitleSegment = {
  id: 1,
  sessionId: 1,
  tsMs: 1_700_000_000_000,
  original: "hello",
  translated: "你好",
  translatedSecondary: null,
  detectedLang: "en",
  targetLang: "zh-CN",
  speaker: null,
  durationMs: 900,
  latencyMs: 200,
  translatedExtra: [],
  edited: false,
  translationSkipped: false,
  asrMs: 0,
  translateMs: 0,
};

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(
    handleInvoke({
      get_settings: makeSettings(),
      pipeline_state: IDLE_PIPELINE_STATE,
      last_open_session: null,
      list_audio_devices: [],
      list_audio_processes: [],
      engine_readiness: READY,
      runtime_stats: { droppedSegments: 0, retryAttempts: 0, cacheHits: 0, cacheMisses: 0, cacheEntries: 0, reconnects: 0, micMuted: false, fallbacks: 0, providerFailures: 0, lastProvider: null },
      import_media_file: null,
      cancel_media_import: false,
      add_bookmark: { id: 1, sessionId: 1, tsMs: 1_700_000_000_000, label: "hello", createdAt: "2026-12-26T10:00:00+08:00" },
      start_session: RUNNING_STATE,
      stop_session: IDLE_PIPELINE_STATE,
      notify_user: undefined,
      end_open_session: undefined,
      ...overrides,
    }),
  );
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  setupInvoke();
});

describe("LivePage", () => {
  it("shows the idle empty state and starts a session", async () => {
    const user = userEvent.setup();
    renderWithProviders(<LivePage />, { pipeline: true });

    expect(await screen.findByText("等待音频")).toBeInTheDocument();
    expect(screen.getByText("选择音频来源并点击「开始翻译」，识别与译文会实时出现在这里。")).toBeInTheDocument();
    const startButton = screen.getByRole("button", { name: "开始翻译" });
    await waitFor(() => expect(startButton).toBeEnabled());

    await user.click(startButton);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("start_session", { resume: false }));
    expect(await screen.findByRole("button", { name: "停止翻译" })).toBeInTheDocument();
    expect(screen.getByText("监听中")).toBeInTheDocument();
    expect(await screen.findByText("检测到语音后，字幕会显示在这里。")).toBeInTheDocument();
    expect(screen.queryByText(/Sherpa/)).not.toBeInTheDocument();
  });

  it("renders subtitle events and interim placeholders", async () => {
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_settings"));

    await act(async () => {
      bus.emit("pipeline-state", RUNNING_STATE);
      bus.emit("subtitle-interim", { sessionId: 1, interimId: 9, tsMs: Date.now(), original: "hello", detectedLang: "en", durationMs: 300 });
    });
    expect(await screen.findByTestId("interim-line-9")).toHaveTextContent("hello");
    expect(screen.getByText("翻译中…")).toBeInTheDocument();

    await act(async () => {
      bus.emit("subtitle", SEGMENT);
    });
    await waitFor(() => expect(screen.queryByTestId("interim-line-9")).not.toBeInTheDocument());
    expect(await screen.findByText("你好")).toBeInTheDocument();
    expect(screen.getByText("hello")).toBeInTheDocument();
    expect(screen.getByTestId("stat-segments")).toHaveTextContent("1");
  });

  it("shows the error banner and dropped-segment badge from pipeline events", async () => {
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");

    await act(async () => {
      bus.emit("pipeline-error", { phase: "翻译", message: "provider failed" });
      bus.emit("pipeline-dropped", { sessionId: 1, dropped: 3 });
    });
    expect(await screen.findByText("翻译出错")).toBeInTheDocument();
    expect(screen.getByText("provider failed")).toBeInTheDocument();
    expect(screen.getByTestId("dropped-segments-badge")).toHaveTextContent("已跳过 3 段");
  });

  it("renders state.error and clears it when dismissed", async () => {
    const user = userEvent.setup();
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");

    await act(async () => {
      bus.emit("pipeline-state", { ...RUNNING_STATE, phase: "error", error: "model crashed" });
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("model crashed");
    await user.click(screen.getByRole("button", { name: "关闭错误提示" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows readiness issues and navigates to the matching settings section", async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    setupInvoke({
      engine_readiness: {
        asr: { ready: false, detail: "未找到 Whisper 模型" },
        translation: { ready: true, detail: "Google 可用" },
        issues: [
          { section: "asr", code: "asr.model_missing", detail: "未找到 Whisper 模型" },
          { section: "asr", code: "asr.custom_detail", detail: "附加详情" },
        ],
      },
    });
    renderWithProviders(<LivePage onOpenSettings={onOpenSettings} />, { pipeline: true });

    expect(await screen.findByText("开始前请先修复以下配置")).toBeInTheDocument();
    expect(screen.getByText("语音识别模型未就绪，请下载或选择模型")).toBeInTheDocument();
    expect(screen.getByText("附加详情")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "去检查设置" }));
    expect(onOpenSettings).toHaveBeenCalledWith("asr");
  });

  it("shows a retry hint when readiness fails to load", async () => {
    const user = userEvent.setup();
    setupInvoke({ engine_readiness: () => { throw new Error("backend offline"); } });
    renderWithProviders(<LivePage />, { pipeline: true });

    expect(await screen.findByTestId("readiness-error")).toHaveTextContent("读取就绪状态失败");
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(invokeMock.mock.calls.filter(([command]) => command === "engine_readiness").length).toBeGreaterThan(1));
  });

  it("offers to resume an open session from the backend", async () => {
    const user = userEvent.setup();
    setupInvoke({
      last_open_session: {
        id: 5,
        startedAt: "2026-12-25T10:00:00+08:00",
        endedAt: null,
        sourceLang: "en",
        targetLang: "zh-CN",
        title: null,
        favorite: false,
        segmentCount: 2,
        preview: "上次内容",
      },
    });
    renderWithProviders(<LivePage />, { pipeline: true });

    const banner = await screen.findByTestId("open-session-banner");
    expect(banner).toHaveTextContent("未命名会话");
    expect(banner).toHaveTextContent("上次会话尚未结束 · 2 段字幕");

    await user.click(screen.getByRole("button", { name: "继续上次会话" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("start_session", { resume: true }));
  });

  it("dismisses an open session banner", async () => {
    const user = userEvent.setup();
    setupInvoke({
      last_open_session: {
        id: 5,
        startedAt: "2026-12-25T10:00:00+08:00",
        endedAt: null,
        sourceLang: "en",
        targetLang: "zh-CN",
        title: "旧会话",
        favorite: false,
        segmentCount: 2,
        preview: "上次内容",
      },
    });
    renderWithProviders(<LivePage />, { pipeline: true });

    await screen.findByTestId("open-session-banner");
    await user.click(screen.getByRole("button", { name: "结束该会话" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("end_open_session"));
    await waitFor(() => expect(screen.queryByTestId("open-session-banner")).not.toBeInTheDocument());
  });

  it("shows transcription-only badge and privacy note without duplicate sidebar badges", async () => {
    const base = makeSettings();
    setupInvoke({
      get_settings: makeSettings({
        translation: { ...base.translation, enabled: false },
        history: { ...base.history, enabled: false },
      }),
    });
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");
    await waitFor(() => expect(screen.getByTestId("transcription-only-badge")).toBeInTheDocument());
    expect(screen.queryByTestId("privacy-mode-badge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("provider-health-badge")).not.toBeInTheDocument();
    expect(screen.getByText("隐私模式：导入为临时会话，不写入历史，完成后可导出后删除。")).toBeInTheDocument();

    await act(async () => {
      bus.emit("pipeline-state", RUNNING_STATE);
      bus.emit("subtitle-interim", { sessionId: 1, interimId: 3, tsMs: Date.now(), original: "hello", detectedLang: "en", durationMs: 300, translated: "你好（推测）", targetLang: "zh-CN" });
    });
    expect(await screen.findByTestId("interim-translation-3")).toHaveTextContent("你好（推测）");
    expect(screen.queryByText("翻译中…")).not.toBeInTheDocument();
  });

  it("imports offline media directly, shows progress and cancels running tasks", async () => {
    const user = userEvent.setup();
    setupInvoke({ import_media_file: { taskId: "task-1", sessionId: 5, fileName: "talk.mp3" }, cancel_media_import: true });
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");
    expect(screen.queryByTestId("more-actions-button")).not.toBeInTheDocument();
    const importButton = screen.getByTestId("import-media-button");
    await waitFor(() => expect(importButton).toBeEnabled());
    await user.click(importButton);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("import_media_file"));
    expect(await screen.findByText("talk.mp3")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "导入进度：talk.mp3" })).toBeInTheDocument();

    await act(async () => {
      bus.emit("media-progress", { taskId: "task-1", stage: "recognize", done: 1, total: 4, finished: false });
    });
    expect(await screen.findByText("正在识别 1/4")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cancel_media_import", { taskId: "task-1" }));
  });

  it("keeps a failed media import row until the user deletes it without a duplicate error banner", async () => {
    const user = userEvent.setup();
    setupInvoke({ import_media_file: { taskId: "task-2", sessionId: 6, fileName: "broken.mp3" } });
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");
    await user.click(screen.getByTestId("import-media-button"));
    expect(await screen.findByText("broken.mp3")).toBeInTheDocument();

    await act(async () => {
      bus.emit("media-progress", { taskId: "task-2", stage: "error", done: 0, total: 0, finished: true });
      bus.emit("pipeline-error", { phase: "media", message: "decode failed" });
    });
    expect(await screen.findByText("导入失败")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.queryByText("broken.mp3")).not.toBeInTheDocument());
  });

  it("adds a bookmark for the latest subtitle while running", async () => {
    const user = userEvent.setup();
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");
    expect(screen.queryByTestId("bookmark-button")).not.toBeInTheDocument();
    await act(async () => {
      bus.emit("pipeline-state", RUNNING_STATE);
    });
    expect(screen.queryByTestId("bookmark-button")).not.toBeInTheDocument();
    await act(async () => {
      bus.emit("subtitle", SEGMENT);
    });
    const bookmarkButton = await screen.findByTestId("bookmark-button");
    expect(bookmarkButton).toHaveTextContent("标记当前字幕");
    await user.click(bookmarkButton);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("add_bookmark", { sessionId: 1, tsMs: SEGMENT.tsMs, label: "hello" }));
  });

  it("patches only the audio source when switching and keeps saved device selections", async () => {
    const user = userEvent.setup();
    const base = makeSettings();
    setupInvoke({
      get_settings: makeSettings({ audio: { ...base.audio, source: "loopback", deviceId: "dev-1", micDeviceId: "mic-1", processNames: ["chrome.exe"] } }),
    });
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");

    await user.click(screen.getByRole("button", { name: "麦克风" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { source: "microphone" } } }));
  });

  it("uses distinct device labels in mix mode", async () => {
    const base = makeSettings();
    setupInvoke({ get_settings: makeSettings({ audio: { ...base.audio, source: "mix" } }) });
    renderWithProviders(<LivePage />, { pipeline: true });
    expect(await screen.findByLabelText("系统声音设备")).toBeInTheDocument();
    expect(screen.getByLabelText("麦克风设备")).toBeInTheDocument();
  });

  it("locks the preset select while running", async () => {
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");
    const preset = await screen.findByRole("combobox", { name: "场景预设" });
    await waitFor(() => expect(preset).toBeEnabled());
    await act(async () => {
      bus.emit("pipeline-state", RUNNING_STATE);
    });
    expect(await screen.findByTestId("preset-locked-hint")).toHaveTextContent("停止会话后可切换场景预设");
    expect(screen.getByRole("combobox", { name: "场景预设" })).toBeDisabled();
  });

  it("shows a real RMS meter with a single VAD threshold label", async () => {
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");
    expect(screen.getByTestId("vad-threshold-label")).toHaveTextContent("阈值 0.012");
    expect(screen.getByTestId("vad-threshold-label")).not.toHaveAttribute("title");
    expect(screen.getAllByTestId("vad-threshold-line")).toHaveLength(1);

    await act(async () => {
      bus.emit("pipeline-state", RUNNING_STATE);
      bus.emit("audio-level", { rms: 0.5 });
    });
    const meter = await screen.findByRole("meter", { name: "音频电平" });
    expect(meter).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("当前 50%")).toBeInTheDocument();
  });

  it("supports selecting multiple target apps for process audio", async () => {
    const user = userEvent.setup();
    const base = makeSettings();
    setupInvoke({
      get_settings: makeSettings({ audio: { ...base.audio, source: "process", processNames: ["app-a"], excludeProcesses: [] } }),
      list_audio_processes: [
        { pid: 1, name: "app-a", active: true },
        { pid: 2, name: "app-b", active: true },
      ],
    });
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");

    const appB = await screen.findByRole("button", { name: "app-b（正在播放）" });
    await user.click(appB);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { processNames: ["app-a", "app-b"] } } }));
  });

  it("searches subtitles with Ctrl+F, navigates matches and clears on Escape", async () => {
    const user = userEvent.setup();
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");
    await act(async () => {
      bus.emit("subtitle", SEGMENT);
      bus.emit("subtitle", { ...SEGMENT, id: 2, tsMs: SEGMENT.tsMs + 1000, original: "world", translated: "世界" });
    });
    expect(await screen.findByText("你好")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const input = await screen.findByRole("searchbox", { name: "搜索关键字" });
    expect(input).toHaveFocus();
    await user.type(input, "o");
    expect(screen.getByTestId("subtitle-search-count")).toHaveTextContent("1/2");
    expect(document.querySelector("mark")).not.toBeNull();
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("subtitle-search-count")).toHaveTextContent("2/2");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(screen.getByTestId("subtitle-search-count")).toHaveTextContent("1/2");

    await user.clear(input);
    await user.type(input, "zzz");
    expect(screen.getByTestId("subtitle-search-count")).toHaveTextContent("无匹配");

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("subtitle-search")).not.toBeInTheDocument();
  });

  it("shows a settings load error with a working retry", async () => {
    const user = userEvent.setup();
    let fail = true;
    setupInvoke({ get_settings: () => { if (fail) throw new Error("settings down"); return makeSettings(); } });
    renderWithProviders(<LivePage />, { pipeline: true });

    expect(await screen.findByTestId("settings-error")).toHaveTextContent("设置加载失败");
    fail = false;
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "开始翻译" })).toBeEnabled());
  });

  it("closes the switch dialog when saving audio settings fails", async () => {
    const user = userEvent.setup();
    setupInvoke({ patch_settings: () => { throw new Error("disk full"); } });
    renderWithProviders(<LivePage />, { pipeline: true });
    await screen.findByText("等待音频");
    const startButton = screen.getByRole("button", { name: "开始翻译" });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await screen.findByRole("button", { name: "停止翻译" });
    await user.click(screen.getByRole("button", { name: "麦克风" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "确认切换" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("hides repeated session stats in the summary and shows one history CTA", async () => {
    const onOpenHistory = vi.fn();
    renderWithProviders(<LivePage onOpenHistory={onOpenHistory} />, { pipeline: true });
    await screen.findByText("等待音频");
    await act(async () => {
      bus.emit("pipeline-state", RUNNING_STATE);
    });
    await act(async () => {
      bus.emit("subtitle", SEGMENT);
    });
    await act(async () => {
      bus.emit("pipeline-state", IDLE_PIPELINE_STATE);
    });
    const summary = await screen.findByTestId("session-summary");
    expect(summary).toHaveTextContent("会话已结束");
    expect(summary).not.toHaveTextContent("平均延迟");
    expect(screen.getAllByRole("button", { name: "查看历史记录" })).toHaveLength(1);
  });
});
