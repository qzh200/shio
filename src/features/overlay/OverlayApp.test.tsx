import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { Settings, SubtitleSegment } from "@/types";
import { OverlayApp } from "./OverlayApp";

const invokeMock = vi.hoisted(() => vi.fn());
// vi.hoisted 在静态 import 之前执行，只能用动态 import 复用测试辅助模块。
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());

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
      toggle_overlay_show_original: { ...current, overlay: { ...current.overlay, showOriginal: !current.overlay.showOriginal } },
      toggle_overlay_show_translation: { ...current, overlay: { ...current.overlay, showTranslation: !current.overlay.showTranslation } },
      patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(current, args?.patch),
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
};

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  setupInvoke(makeSettings());
});

describe("OverlayApp", () => {
  it("shows the empty state and starts a session from the start pill", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OverlayApp />);

    expect(await screen.findByText("等待音频…")).toBeInTheDocument();
    expect(screen.getByText("开始监听后，识别与翻译结果会实时显示在这里")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "开始监听" }));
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

  it("renders the original only once when translation equals the original", async () => {
    renderWithProviders(<OverlayApp />);
    await screen.findByText("等待音频…");

    await act(async () => {
      bus.emit("subtitle", { ...SEGMENT, id: 9, original: "是时候该让这个传送带运转一会", translated: "是时候该让这个传送带运转一会", translatedSecondary: null });
    });

    const line = await screen.findByTestId("overlay-line-9");
    expect(line).toHaveTextContent("是时候该让这个传送带运转一会");
    expect(line.querySelectorAll("p")).toHaveLength(1);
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
    await user.click(screen.getByRole("button", { name: "隐藏原文" }));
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
});
