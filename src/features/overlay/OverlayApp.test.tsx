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
  return createEventMocks();
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
const RUNNING_STATE = { running: true, sessionId: 1, phase: "listening" as const, error: null };
function setupInvoke(current: Settings, overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: current, pipeline_state: IDLE_PIPELINE_STATE, start_session: RUNNING_STATE, stop_session: IDLE_PIPELINE_STATE, hide_overlay: undefined, show_main_window: undefined, open_overlay_settings: undefined,
    toggle_overlay_show_original: { ...current, overlay: { ...current.overlay, showOriginal: !current.overlay.showOriginal } },
    toggle_overlay_show_translation: { ...current, overlay: { ...current.overlay, showTranslation: !current.overlay.showTranslation } },
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(current, args?.patch),
    pause_session: { ...RUNNING_STATE, phase: "paused" }, resume_session: RUNNING_STATE,
    reset_overlay_position: current, ...overrides,
  }));
}
const SEGMENT: SubtitleSegment = {
  id: 7, sessionId: 1, tsMs: 1_700_000_000_000, original: "hello", translated: "你好", translatedSecondary: "こんにちは", detectedLang: "en", targetLang: "zh-CN",
  durationMs: 900, latencyMs: 200, edited: false, translationSkipped: false, asrMs: 0, translateMs: 0,
};
const translated = () => { const base = makeSettings(); return makeSettings({ translation: { ...base.translation, enabled: true } }); };
async function ready(settings = translated(), overrides: Record<string, unknown> = {}) {
  setupInvoke(settings, overrides); renderWithProviders(<OverlayApp />); await screen.findByText("等待音频…");
}
const emit = (...events: Array<Parameters<typeof bus.emit>>) => act(async () => { for (const [name, payload] of events) bus.emit(name, payload); });
const overlay = (patch: Partial<Settings["overlay"]>) => { const base = translated(); return { ...base, overlay: { ...base.overlay, ...patch } }; };
beforeEach(() => { invokeMock.mockReset(); bus.reset(); setupInvoke(makeSettings()); });
afterEach(() => { window.history.replaceState({}, "", "/"); });
describe("OverlayApp", () => {
  it("shows the empty state and starts a session from the top bar", async () => {
    const user = userEvent.setup(); await ready();
    expect(screen.getByText("开始监听后，识别与翻译结果会实时显示在这里")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "开始" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("start_session", { resume: false }));
    expect(await screen.findByText("监听中")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument();
  });
  it("toggles pure mode so only subtitles and background remain", async () => {
    const user = userEvent.setup(); await ready();
    const toggle = screen.getByRole("button", { name: "纯净模式" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("等待音频…")).toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("overlay-top-bar")).toHaveClass("opacity-0", "pointer-events-none");
    expect(screen.queryByText("等待音频…")).not.toBeInTheDocument();
    await emit(["pipeline-state", RUNNING_STATE], ["subtitle", SEGMENT]);
    expect(screen.getByTestId("overlay-line-7")).toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("overlay-top-bar")).not.toHaveClass("opacity-0");
  });
  it("renders translated lines, secondary translation and direction chips from subtitle events", async () => {
    await ready(overlay({ directionLabels: true })); await emit(["pipeline-state", RUNNING_STATE], ["subtitle", SEGMENT]);
    const line = await screen.findByTestId("overlay-line-7");
    expect(line).toHaveTextContent("你好"); expect(line).toHaveTextContent("hello");
    expect(screen.getByTestId("overlay-secondary")).toHaveTextContent("こんにちは");
    expect(screen.getByTestId("overlay-direction")).toHaveTextContent("EN → ZH-CN");
  });
  it("shows the failure badge for an untranslated segment", async () => {
    await ready(); await emit(["subtitle", { ...SEGMENT, id: 8, translated: null, translatedSecondary: null }]);
    expect(await screen.findByText("翻译失败")).toBeInTheDocument(); expect(screen.getByText("hello")).toBeInTheDocument();
  });
  it("toggles showOriginal via the overlay API and hides the original text", async () => {
    const user = userEvent.setup(); await ready(); await emit(["subtitle", SEGMENT]);
    expect(screen.getByText("hello")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "显示原文" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "显示原文" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("toggle_overlay_show_original"));
    await waitFor(() => expect(screen.queryByText("hello")).not.toBeInTheDocument()); expect(screen.getByText("你好")).toBeInTheDocument();
  });
  it("hides the display toggles when translation is disabled", async () => {
    await ready(makeSettings({ translation: { ...makeSettings().translation, enabled: false } }));
    expect(screen.queryByRole("button", { name: "显示译文" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "显示原文" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "悬浮窗设置" })).toBeInTheDocument();
  });
  it("keeps the original visible and locks its toggle while translation is hidden", async () => {
    const user = userEvent.setup(); await ready(overlay({ showTranslation: false, showOriginal: false })); await emit(["subtitle", SEGMENT]);
    expect(await screen.findByText("hello")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "显示译文" })).toHaveAttribute("aria-pressed", "false");
    const original = screen.getByRole("button", { name: "显示原文" });
    expect(original).toHaveAttribute("aria-pressed", "true"); expect(original).toHaveAttribute("aria-disabled", "true");
    await user.click(original);
    expect(invokeMock).not.toHaveBeenCalledWith("toggle_overlay_show_original");
  });
  it("shows every line of the current session and clears them when a new session starts", async () => {
    const user = userEvent.setup(); await ready(makeSettings(), { start_session: { ...RUNNING_STATE, sessionId: 2 } });
    await emit(["subtitle", SEGMENT]);
    for (let id = 8; id <= 60; id += 1) await emit(["subtitle", { ...SEGMENT, id, original: `line ${id}`, translated: `第 ${id} 行`, translatedSecondary: null }]);
    expect(screen.getByTestId("overlay-line-7")).toBeInTheDocument();
    expect(screen.getByTestId("overlay-line-60")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "开始" }));
    await waitFor(() => expect(screen.queryByTestId("overlay-line-7")).not.toBeInTheDocument());
    expect(screen.queryByTestId("overlay-line-60")).not.toBeInTheDocument();
  });
  it("invokes hide_overlay from the hide button and renders the click-through badge", async () => {
    const user = userEvent.setup(); await ready(overlay({ clickThrough: true, stylePreset: "high-contrast" }));
    expect(screen.getByTestId("overlay-click-through-badge")).toHaveTextContent("点击穿透"); expect(screen.getByTestId("overlay-card")).toHaveClass("overlay-contrast-high");
    await user.click(screen.getByRole("button", { name: "隐藏" })); await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("hide_overlay"));
  });
  it("syncs initial pipeline state and settings-changed events", async () => {
    await ready(overlay({ stylePreset: "cinema" }), { pipeline_state: RUNNING_STATE });
    await waitFor(() => expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument());
    expect(screen.getByTestId("overlay-card")).toHaveStyle({ background: "#000000", opacity: "0.78" });
    await emit(["settings-changed", overlay({ stylePreset: "minimal", opacity: 1 })]);
    await waitFor(() => expect(screen.getByTestId("overlay-card")).toHaveStyle({ background: "transparent", opacity: "1" }));
  });
  it("applies the configured text alignment to the overlay content", async () => {
    await ready(overlay({ textAlign: "center" }));
    expect(screen.getByTestId("overlay-content")).toHaveStyle({ textAlign: "center" });
    await emit(["settings-changed", overlay({ textAlign: "right" })]);
    await waitFor(() => expect(screen.getByTestId("overlay-content")).toHaveStyle({ textAlign: "right" }));
  });
  it("applies fixed line height, shadow, stroke and side-by-side layout from settings", async () => {
    await ready(overlay({ layout: "side-by-side", textShadow: 80, textStroke: 40, stylePreset: "custom", backgroundColor: "#101010", textColor: "#ffcc00" }));
    await emit(["subtitle", SEGMENT]);
    expect(await screen.findByTestId("overlay-line-7")).toHaveClass("grid", "grid-cols-2"); expect(screen.queryByTestId("overlay-extra")).not.toBeInTheDocument();
    const translated = screen.getByText("你好");
    expect(translated).toHaveStyle({ lineHeight: "1.35", color: "#ffcc00" }); expect(translated.style.textShadow).toContain("rgba(0, 0, 0,");
    expect(translated.style.webkitTextStroke).toContain("px"); expect(screen.getByTestId("overlay-card").style.backdropFilter).toBeUndefined();
  });
  it("applies the configured font color on top of preset styles", async () => {
    await ready(overlay({ stylePreset: "cinema", textColor: "#ffcc00" })); await emit(["subtitle", SEGMENT]);
    expect(await screen.findByText("你好")).toHaveStyle({ color: "#ffcc00" });
  });
  it("keeps text shadow and stroke visible on light cards", async () => {
    await ready(overlay({ textShadow: 80, textStroke: 40 })); await emit(["subtitle", SEGMENT]);
    const translated = await screen.findByText("你好");
    expect(translated.style.textShadow).toContain("rgba(0, 0, 0,"); expect(translated.style.webkitTextStroke).toContain("rgba(0, 0, 0,");
  });
  it("renders partial translated text from interim subtitles", async () => {
    await ready(); await emit(["subtitle-interim", { sessionId: 1, interimId: 3, tsMs: 0, original: "hel", detectedLang: "en", durationMs: 0, translated: "你", targetLang: "zh-CN" }]);
    const interim = await screen.findByTestId("overlay-interim-3");
    expect(interim).toHaveTextContent("你"); expect(interim).not.toHaveTextContent("翻译中…"); expect(interim).toHaveTextContent("hel");
  });
  it("shows original-only interim subtitles without a translating placeholder when translation is disabled", async () => {
    const base = makeSettings();
    await ready({ ...base, translation: { ...base.translation, enabled: false }, overlay: { ...base.overlay, showOriginal: false, showTranslation: true } });
    await emit(["pipeline-state", RUNNING_STATE], ["subtitle-interim", { sessionId: 1, interimId: 4, tsMs: 0, original: "hel", detectedLang: "en", durationMs: 0 }]);
    const interim = await screen.findByTestId("overlay-interim-4");
    expect(interim).toHaveTextContent("hel");
    expect(interim).not.toHaveTextContent("翻译中…");
  });
  it("clears the matching interim subtitle by interimId even when the final text differs", async () => {
    await ready();
    await emit(["subtitle-interim", { sessionId: 1, interimId: 3, tsMs: 0, original: "hel", detectedLang: "en", durationMs: 0 }]);
    expect(await screen.findByTestId("overlay-interim-3")).toHaveTextContent("hel");
    await emit(["subtitle", { ...SEGMENT, sessionId: 2, id: 8, original: "other", translated: "其他", translatedSecondary: null, interimId: 2 }]);
    expect(screen.getByTestId("overlay-interim-3")).toBeInTheDocument();
    await emit(["subtitle", { ...SEGMENT, id: 9, original: "hello world", translated: "你好世界", translatedSecondary: null, interimId: 3 }]);
    await waitFor(() => expect(screen.queryByTestId("overlay-interim-3")).not.toBeInTheDocument());
  });
  it("keeps every recognized segment visible until its translation arrives", async () => {
    await ready();
    await emit(
      ["pipeline-state", RUNNING_STATE],
      ["subtitle-interim", { sessionId: 1, interimId: 1, tsMs: 0, original: "first", detectedLang: "en", durationMs: 0 }],
      ["subtitle-interim", { sessionId: 1, interimId: 1, tsMs: 0, original: "first done", detectedLang: "en", durationMs: 0 }],
      ["subtitle-interim", { sessionId: 1, interimId: 2, tsMs: 0, original: "second", detectedLang: "en", durationMs: 0 }],
    );
    expect(await screen.findByTestId("overlay-interim-1")).toHaveTextContent("first done");
    expect(screen.getByTestId("overlay-interim-2")).toHaveTextContent("second");
    expect(screen.getAllByText("翻译中…")).toHaveLength(2);
    await emit(["subtitle", { ...SEGMENT, id: 10, original: "first done", translated: "第一", translatedSecondary: null, interimId: 1 }]);
    await waitFor(() => expect(screen.queryByTestId("overlay-interim-1")).not.toBeInTheDocument());
    expect(screen.getByTestId("overlay-interim-2")).toBeInTheDocument();
    expect(await screen.findByText("第一")).toBeInTheDocument();
    await emit(["subtitle", { ...SEGMENT, id: 11, original: "second", translated: "第二", translatedSecondary: null, interimId: 2 }]);
    await waitFor(() => expect(screen.queryByTestId("overlay-interim-2")).not.toBeInTheDocument());
    await emit(
      ["subtitle-interim", { sessionId: 1, interimId: 4, tsMs: 0, original: "a,", detectedLang: "en", durationMs: 0 }],
      ["subtitle-interim", { sessionId: 1, interimId: 5, tsMs: 0, original: "b.", detectedLang: "en", durationMs: 0 }],
      ["subtitle", { ...SEGMENT, id: 12, original: "a, b.", translated: "甲乙", translatedSecondary: null, interimId: 5 }],
    );
    await waitFor(() => expect(screen.queryByTestId("overlay-interim-4")).not.toBeInTheDocument());
    expect(screen.queryByTestId("overlay-interim-5")).not.toBeInTheDocument();
  });
  it("uses RTL direction for RTL target languages when autoDirection is enabled", async () => {
    await ready(); await emit(["subtitle", { ...SEGMENT, id: 21, original: "hello", translated: "مرحبا", targetLang: "ar-SA", translatedSecondary: null }]);
    expect(await screen.findByText("مرحبا")).toHaveAttribute("dir", "rtl"); expect(screen.getByText("hello")).toHaveAttribute("dir", "ltr");
  });
  it("omits automatic direction attributes when autoDirection is disabled", async () => {
    await ready(overlay({ autoDirection: false })); await emit(["subtitle", { ...SEGMENT, id: 22, original: "hello", translated: "مرحبا", targetLang: "ar-SA", translatedSecondary: null }]);
    expect(await screen.findByText("مرحبا")).not.toHaveAttribute("dir");
  });
  it("dims older lines only when highlightCurrent is enabled", async () => {
    await ready(); await emit(["subtitle", SEGMENT], ["subtitle", { ...SEGMENT, id: 9, original: "world", translated: "世界", translatedSecondary: null }]);
    expect(await screen.findByTestId("overlay-line-7")).toHaveClass("opacity-60"); expect(screen.getByTestId("overlay-line-9")).toHaveClass("opacity-100");
    setupInvoke(overlay({ highlightCurrent: false })); bus.reset(); renderWithProviders(<OverlayApp />);
    await waitFor(() => expect(screen.getAllByTestId("overlay-line-7").length).toBeGreaterThan(0));
    await emit(["subtitle", SEGMENT], ["subtitle", { ...SEGMENT, id: 10, original: "world", translated: "世界", translatedSecondary: null }]);
    const lines = screen.getAllByTestId("overlay-line-7");
    expect(lines[lines.length - 1]).toHaveClass("opacity-100"); expect(lines[lines.length - 1]).not.toHaveClass("opacity-60");
  });
  it("adjusts font size from the context menu", async () => {
    const user = userEvent.setup(); await ready(); fireEvent.contextMenu(screen.getByTestId("overlay-frame"));
    await user.click(await screen.findByRole("menuitem", { name: "字号增大" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { overlay: { fontSize: 23 } } }));
  });
  it("pauses and resumes a running session from the top bar", async () => {
    const user = userEvent.setup(); await ready(makeSettings(), { pipeline_state: RUNNING_STATE });
    await user.click(await screen.findByRole("button", { name: "暂停" })); await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("pause_session"));
    expect(await screen.findByRole("button", { name: "继续" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "继续" })); await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("resume_session"));
    expect(await screen.findByRole("button", { name: "暂停" })).toBeInTheDocument();
  });
  it("opens overlay settings in the main window from the gear button", async () => {
    const user = userEvent.setup(); await ready();
    await user.click(screen.getByRole("button", { name: "悬浮窗设置" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("open_overlay_settings"));
    expect(screen.queryByTestId("overlay-settings-panel")).not.toBeInTheDocument();
  });
  it("limits the context menu to overlay-specific quick actions", async () => {
    const user = userEvent.setup(); await ready(); fireEvent.contextMenu(screen.getByTestId("overlay-frame"));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["字号增大", "字号减小", "锁定位置", "重置悬浮窗位置"]);
    expect(within(menu).queryByRole("menuitem", { name: "悬浮窗设置" })).not.toBeInTheDocument(); expect(within(menu).queryByRole("menuitem", { name: "隐藏悬浮窗" })).not.toBeInTheDocument();
    await user.click(within(menu).getByRole("menuitem", { name: "重置悬浮窗位置" })); await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("reset_overlay_position"));
  });
  it("shows a readable error with retry when settings fail to load", async () => {
    const user = userEvent.setup(); let attempts = 0;
    setupInvoke(makeSettings(), { get_settings: () => { attempts += 1; if (attempts === 1) throw new Error("boom"); return makeSettings(); } }); renderWithProviders(<OverlayApp />);
    expect(await screen.findByText("无法加载悬浮窗设置")).toBeInTheDocument(); expect(screen.getByTestId("overlay-settings-error")).toHaveTextContent("boom");
    await user.click(screen.getByRole("button", { name: "重试" })); expect(await screen.findByText("等待音频…")).toBeInTheDocument();
  });
  it("shows a privacy badge when history is disabled", async () => {
    await ready(makeSettings({ history: { ...makeSettings().history, enabled: false } }));
    expect(screen.getByTestId("overlay-privacy-badge")).toHaveTextContent("隐私模式");
  });
});
