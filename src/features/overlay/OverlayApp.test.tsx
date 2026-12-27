import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { Settings, SubtitleSegment } from "@/types";
import { OverlayApp } from "./OverlayApp";

const invokeMock = vi.hoisted(() => vi.fn());
// vi.hoisted 在静态 import 之前执行，只能用动态 import 复用测试辅助模块。
const bus = await vi.hoisted(async () => {
  const { createEventMocks } = await import("@/test/tauri");
  const base = createEventMocks();
  const pinHandlers: Array<(payload: { segment: SubtitleSegment | null }) => void> = [];
  return {
    emit: base.emit,
    reset: () => {
      base.reset();
      pinHandlers.length = 0;
    },
    emitPin: (payload: { segment: SubtitleSegment | null }) => {
      for (const cb of pinHandlers) cb(payload);
    },
    api: {
      ...base.api,
      onOverlayPin: vi.fn((cb: (payload: { segment: SubtitleSegment | null }) => void) => {
        pinHandlers.push(cb);
        return Promise.resolve(base.unlisten);
      }),
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);

const RUNNING_STATE = { running: true, sessionId: 1, phase: "listening" as const, error: null };

function setupInvoke(current: Settings, overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(
    handleInvoke({
      get_settings: current,
      pipeline_state: IDLE_PIPELINE_STATE,
      start_session: RUNNING_STATE,
      stop_session: IDLE_PIPELINE_STATE,
      hide_overlay: undefined,
      show_main_window: undefined,
      get_overlay_pin: null,
      toggle_overlay_show_original: { ...current, overlay: { ...current.overlay, showOriginal: !current.overlay.showOriginal } },
      toggle_overlay_show_translation: { ...current, overlay: { ...current.overlay, showTranslation: !current.overlay.showTranslation } },
      patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(current, args?.patch),
      pause_session: { ...RUNNING_STATE, phase: "paused" },
      resume_session: RUNNING_STATE,
      cycle_target_language: { ...current, translation: { ...current.translation, targetLanguage: "en" } },
      reset_overlay_position: current,
      ...overrides,
    }),
  );
}

const SEGMENT: SubtitleSegment = {
  id: 7,
  sessionId: 1,
  tsMs: 1_700_000_000_000,
  original: "hello",
  translated: "你好",
  translatedSecondary: "こんにちは",
  detectedLang: "en",
  targetLang: "zh-CN",
  speaker: "说话人 1",
  durationMs: 900,
  latencyMs: 200,
  translatedExtra: [],
  edited: false,
  translationSkipped: false,
  asrMs: 0,
  translateMs: 0,
};

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  setupInvoke(makeSettings());
});

afterEach(() => {
  window.history.replaceState({}, "", "/");
});

describe("OverlayApp", () => {
  it("shows the empty state and starts a session from the top bar", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OverlayApp />);

    expect(await screen.findByText("等待音频…")).toBeInTheDocument();
    expect(screen.getByText("开始监听后，识别与翻译结果会实时显示在这里")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "开始" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("start_session", { resume: false }));
    expect(await screen.findByText("监听中")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument();
  });

  it("renders translated lines, secondary translation, speaker and direction chips from subtitle events", async () => {
    setupInvoke(makeSettings({ overlay: { ...makeSettings().overlay, directionLabels: true } }));
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");

    await act(async () => {
      bus.emit("pipeline-state", RUNNING_STATE);
      bus.emit("subtitle", SEGMENT);
    });

    const line = await screen.findByTestId("overlay-line-7");
    expect(line).toHaveTextContent("你好");
    expect(line).toHaveTextContent("hello");
    expect(screen.getByTestId("overlay-secondary")).toHaveTextContent("こんにちは");
    expect(screen.getByTestId("overlay-speaker")).toHaveTextContent("说话人 1");
    expect(screen.getByTestId("overlay-direction")).toHaveTextContent("EN → ZH-CN");
  });

  it("shows the failure badge for an untranslated segment", async () => {
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");

    await act(async () => {
      bus.emit("subtitle", { ...SEGMENT, id: 8, translated: null, translatedSecondary: null });
    });
    expect(await screen.findByText("翻译失败")).toBeInTheDocument();
    expect(screen.getByText("hello")).toBeInTheDocument();
  });

  it("toggles showOriginal via the overlay API and hides the original text", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");
    await act(async () => {
      bus.emit("subtitle", SEGMENT);
    });

    expect(screen.getByText("hello")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "显示原文" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "显示原文" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("toggle_overlay_show_original"));
    await waitFor(() => expect(screen.queryByText("hello")).not.toBeInTheDocument());
    expect(screen.getByText("你好")).toBeInTheDocument();
  });

  it("invokes hide_overlay from the hide button and renders the click-through badge", async () => {
    const user = userEvent.setup();
    setupInvoke(makeSettings({ overlay: { ...makeSettings().overlay, clickThrough: true, stylePreset: "high-contrast" } }));
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");

    expect(screen.getByTestId("overlay-click-through-badge")).toHaveTextContent("点击穿透");
    expect(screen.getByTestId("overlay-card")).toHaveClass("overlay-contrast-high");

    await user.click(screen.getByRole("button", { name: "隐藏" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("hide_overlay"));
  });

  it("syncs initial pipeline state and settings-changed events", async () => {
    setupInvoke(makeSettings({ overlay: { ...makeSettings().overlay, maxLines: 2, stylePreset: "cinema" } }), {
      pipeline_state: RUNNING_STATE,
    });
    renderWithProviders(<OverlayApp />);
    await screen.findByTestId("overlay-frame");

    await waitFor(() => expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument());
    expect(screen.getByTestId("overlay-card")).toHaveStyle({ background: "#000000", opacity: "0.78" });

    await act(async () => {
      bus.emit("settings-changed", makeSettings({ overlay: { ...makeSettings().overlay, stylePreset: "minimal", opacity: 1 } }));
    });
    await waitFor(() => expect(screen.getByTestId("overlay-card")).toHaveStyle({ background: "transparent", opacity: "1" }));
  });

  it("applies line height, shadow, stroke, blur and side-by-side layout from settings", async () => {
    setupInvoke(
      makeSettings({
        overlay: {
          ...makeSettings().overlay,
          layout: "side-by-side",
          lineHeight: 1.8,
          textShadow: 80,
          textStroke: 40,
          backdropBlur: 12,
          stylePreset: "custom",
          backgroundColor: "#101010",
        },
      }),
    );
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");
    await act(async () => {
      bus.emit("subtitle", { ...SEGMENT, translatedExtra: ["bonjour"] });
    });

    const line = await screen.findByTestId("overlay-line-7");
    expect(line).toHaveClass("grid", "grid-cols-2");
    expect(screen.getByTestId("overlay-extra")).toHaveTextContent("bonjour");
    const translated = screen.getByText("你好");
    expect(translated).toHaveStyle({ lineHeight: "1.8" });
    expect(translated.style.textShadow).toContain("rgba(0, 0, 0,");
    expect(translated.style.webkitTextStroke).toContain("px");
    expect(screen.getByTestId("overlay-card").style.backdropFilter).toBe("blur(12px)");
  });

  it("renders partial translated text from interim subtitles", async () => {
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");
    await act(async () => {
      bus.emit("subtitle-interim", {
        sessionId: 1,
        interimId: 3,
        tsMs: 0,
        original: "hel",
        detectedLang: "en",
        durationMs: 0,
        translated: "你",
        targetLang: "zh-CN",
      });
    });
    const interim = await screen.findByTestId("overlay-interim");
    expect(interim).toHaveTextContent("你");
    expect(interim).not.toHaveTextContent("翻译中…");
    expect(interim).toHaveTextContent("hel");
  });

  it("uses RTL direction for RTL target languages when autoDirection is enabled", async () => {
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");
    await act(async () => {
      bus.emit("subtitle", { ...SEGMENT, id: 21, original: "hello", translated: "مرحبا", targetLang: "ar-SA", translatedSecondary: null });
    });
    expect(await screen.findByText("مرحبا")).toHaveAttribute("dir", "rtl");
    expect(screen.getByText("hello")).toHaveAttribute("dir", "ltr");
  });

  it("omits automatic direction attributes when autoDirection is disabled", async () => {
    setupInvoke(makeSettings({ overlay: { ...makeSettings().overlay, autoDirection: false } }));
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");
    await act(async () => {
      bus.emit("subtitle", { ...SEGMENT, id: 22, original: "hello", translated: "مرحبا", targetLang: "ar-SA", translatedSecondary: null });
    });
    const translated = await screen.findByText("مرحبا");
    expect(translated).not.toHaveAttribute("dir");
  });

  it("dims older lines only when highlightCurrent is enabled", async () => {
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");
    await act(async () => {
      bus.emit("subtitle", SEGMENT);
      bus.emit("subtitle", { ...SEGMENT, id: 9, original: "world", translated: "世界", translatedSecondary: null });
    });
    expect(await screen.findByTestId("overlay-line-7")).toHaveClass("opacity-60");
    expect(screen.getByTestId("overlay-line-9")).toHaveClass("opacity-100");

    setupInvoke(makeSettings({ overlay: { ...makeSettings().overlay, highlightCurrent: false } }));
    bus.reset();
    renderWithProviders(<OverlayApp />);
    await waitFor(() => expect(screen.getAllByTestId("overlay-line-7").length).toBeGreaterThan(0));
    await act(async () => {
      bus.emit("subtitle", SEGMENT);
      bus.emit("subtitle", { ...SEGMENT, id: 10, original: "world", translated: "世界", translatedSecondary: null });
    });
    const lines = screen.getAllByTestId("overlay-line-7");
    expect(lines[lines.length - 1]).toHaveClass("opacity-100");
    expect(lines[lines.length - 1]).not.toHaveClass("opacity-60");
  });

  it("pins and unpins the latest subtitle and reacts to overlay-pin events", async () => {
    const user = userEvent.setup();
    setupInvoke(makeSettings(), {
      set_overlay_pin: (args?: Record<string, unknown>) => (args?.segmentId === null ? null : SEGMENT),
    });
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");
    await act(async () => {
      bus.emit("subtitle", SEGMENT);
    });

    await user.click(screen.getByRole("button", { name: "固定当前字幕" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_overlay_pin", { segmentId: 7 }));
    const pinBar = await screen.findByTestId("overlay-pin-bar");
    expect(pinBar).toHaveTextContent("你好");
    expect(pinBar).toHaveTextContent("hello");

    await user.click(within(pinBar).getByRole("button", { name: "取消固定" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_overlay_pin", { segmentId: null }));
    await waitFor(() => expect(screen.queryByTestId("overlay-pin-bar")).not.toBeInTheDocument());

    await act(async () => {
      bus.emitPin({ segment: SEGMENT });
    });
    expect(await screen.findByTestId("overlay-pin-bar")).toHaveTextContent("你好");
  });

  it("adjusts font size from the context menu", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");

    fireEvent.contextMenu(screen.getByTestId("overlay-frame"));
    await user.click(await screen.findByRole("menuitem", { name: "字号增大" }));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { overlay: { fontSize: 23 } } }));
  });

  it("pauses and resumes a running session from the top bar", async () => {
    const user = userEvent.setup();
    setupInvoke(makeSettings(), { pipeline_state: RUNNING_STATE });
    renderWithProviders(<OverlayApp />);

    await user.click(await screen.findByRole("button", { name: "暂停" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("pause_session"));
    expect(await screen.findByRole("button", { name: "继续" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "继续" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("resume_session"));
    expect(await screen.findByRole("button", { name: "暂停" })).toBeInTheDocument();
  });

  it("opens the minimal quick settings panel, guards right-click, and closes with Escape restoring focus", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");
    const trigger = screen.getByRole("button", { name: "悬浮窗设置" });
    await user.click(trigger);

    const panel = await screen.findByTestId("overlay-settings-panel");
    expect(panel).toHaveAttribute("data-overlay-panel");
    expect(within(panel).getByRole("switch", { name: "显示原文" })).toBeInTheDocument();
    expect(within(panel).getByRole("switch", { name: "显示译文" })).toBeInTheDocument();
    expect(within(panel).getByRole("switch", { name: "锁定位置" })).toBeInTheDocument();
    expect(within(panel).getByRole("spinbutton", { name: "字号" })).toBeInTheDocument();
    expect(within(panel).getByRole("spinbutton", { name: "不透明度" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "恢复默认外观与显示" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "打开主窗口" })).toBeInTheDocument();
    expect(within(panel).queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(panel).queryByText("Web 悬浮窗")).not.toBeInTheDocument();
    expect(within(panel).queryByText("样式预设")).not.toBeInTheDocument();
    expect(panel).toHaveFocus();

    fireEvent.contextMenu(panel);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("overlay-settings-panel")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("limits the context menu to overlay-specific quick actions", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");

    fireEvent.contextMenu(screen.getByTestId("overlay-frame"));
    const menu = await screen.findByRole("menu");
    const names = within(menu).getAllByRole("menuitem").map((item) => item.textContent);
    expect(names).toEqual(["切换目标语言", "字号增大", "字号减小", "锁定位置", "重置悬浮窗位置"]);
    expect(within(menu).queryByRole("menuitem", { name: "悬浮窗设置" })).not.toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: "隐藏悬浮窗" })).not.toBeInTheDocument();

    await user.click(within(menu).getByRole("menuitem", { name: "重置悬浮窗位置" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("reset_overlay_position"));
  });

  it("shows a readable error with retry when settings fail to load", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    setupInvoke(makeSettings(), {
      get_settings: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("boom");
        return makeSettings();
      },
    });
    renderWithProviders(<OverlayApp />);

    expect(await screen.findByText("无法加载悬浮窗设置")).toBeInTheDocument();
    expect(screen.getByTestId("overlay-settings-error")).toHaveTextContent("boom");
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("等待音频…")).toBeInTheDocument();
  });

  it("shows a privacy badge when history is disabled", async () => {
    setupInvoke(makeSettings({ history: { ...makeSettings().history, enabled: false } }));
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");
    expect(screen.getByTestId("overlay-privacy-badge")).toHaveTextContent("隐私模式");
  });

  it("renders translation only and no HUD controls in secondary mode", async () => {
    window.history.replaceState({}, "", "/?mode=secondary");
    renderWithProviders(<OverlayApp />);
    expect(await screen.findByTestId("overlay-root")).toHaveAttribute("data-mode", "secondary");
    expect(screen.getByText("等待译文…")).toBeInTheDocument();

    await act(async () => {
      bus.emit("subtitle", SEGMENT);
    });
    const line = await screen.findByTestId("overlay-line-7");
    expect(line).toHaveTextContent("你好");
    expect(screen.queryByText("hello")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "隐藏" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "悬浮窗设置" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("overlay-secondary")).not.toBeInTheDocument();
  });

  it("shows the privacy badge in secondary mode when history is disabled", async () => {
    window.history.replaceState({}, "", "/?mode=secondary");
    setupInvoke(makeSettings({ history: { ...makeSettings().history, enabled: false } }));
    renderWithProviders(<OverlayApp />);
    await screen.findByTestId("overlay-root");
    expect(screen.getByTestId("overlay-privacy-badge")).toHaveTextContent("隐私模式");
  });
});
