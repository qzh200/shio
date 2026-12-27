import { useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import { SETTINGS_QUERY_KEY } from "../useSettings";
import type { Settings, WebOverlayInfo } from "@/types";
import { OverlaySection } from "./OverlaySection";

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: toastMock }));

const BASE_SETTINGS = makeSettings();
const WEB_INFO: WebOverlayInfo = { enabled: true, port: 17890, token: "secret-token", url: "http://127.0.0.1:17890", remoteUrl: "http://192.168.1.5:17890" };
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function overlay(patch: Partial<Settings["overlay"]> = {}) { return { ...BASE_SETTINGS.overlay, ...patch }; }
function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: BASE_SETTINGS,
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(BASE_SETTINGS, args?.patch),
    set_overlay_window_mode: undefined,
    snap_overlay: undefined,
    reset_overlay_position: BASE_SETTINGS,
    toggle_overlay: undefined,
    get_overlay_visible: true,
    get_web_overlay_info: WEB_INFO,
    ...overrides,
  }));
}
function renderSection(value = overlay(), theme: Settings["general"]["theme"] = "system", overrides: Record<string, unknown> = {}) {
  setupInvoke(overrides);
  const client = createTestQueryClient();
  client.setQueryData(SETTINGS_QUERY_KEY, BASE_SETTINGS);
  return { ...renderWithProviders(<OverlaySection value={value} theme={theme} />, { client }), client };
}
const patchCalls = () => invokeMock.mock.calls.filter(([command]) => command === "patch_settings").map(([, args]) => (args as { patch?: unknown } | undefined)?.patch);
const commandCalls = (command: string) => invokeMock.mock.calls.filter(([name]) => name === command);
const writeText = vi.fn(async () => {});

beforeEach(() => {
  invokeMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  bus.reset();
  writeText.mockReset();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }); });

describe("OverlaySection preview", () => {
  it("renders translation and original according to the visibility switches", () => {
    const first = renderSection();
    expect(within(screen.getByTestId("overlay-preview")).getByText("示例字幕")).toBeInTheDocument();
    expect(within(screen.getByTestId("overlay-preview")).getByText("示例原文")).toBeInTheDocument();
    first.unmount();

    renderSection(overlay({ showTranslation: false, showOriginal: true }));
    expect(screen.queryByText("示例字幕")).not.toBeInTheDocument();
    expect(screen.getByText("示例原文")).toBeInTheDocument();
  });

  it("renders translation only when the original is hidden", () => {
    renderSection(overlay({ showTranslation: true, showOriginal: false }));
    expect(screen.getByText("示例字幕")).toBeInTheDocument();
    expect(screen.queryByText("示例原文")).not.toBeInTheDocument();
  });

  it("renders side-by-side layout, auto font sizing and text effects", () => {
    renderSection(overlay({ layout: "side-by-side", showOriginal: true, showTranslation: true, autoFont: true, height: 170, fontFamily: "Consolas", textShadow: 80, textStroke: 40 }), "dark");
    const translated = screen.getByText("示例字幕");
    expect(translated.closest(".grid-cols-2")).not.toBeNull();
    const fontSize = Number.parseFloat((translated.parentElement as HTMLElement).style.fontSize);
    expect(fontSize).toBe(48);
    expect(translated.style.fontFamily).toBe("Consolas");
    expect(translated.style.textShadow).not.toBe("none");
    expect(translated.style.webkitTextStroke).not.toBe("");
    expect((translated.closest(".overlay-surface") as HTMLElement).style.backdropFilter).toBeUndefined();
    expect(screen.getByRole("spinbutton", { name: "字号" })).toBeDisabled();
    expect(screen.getByText("已开启自动字号，字号会根据行数与窗口高度自动计算；关闭自动字号后可手动调整。")).toBeInTheDocument();
  });

  it("shows font color for every preset and background color only for the custom preset", () => {
    const first = renderSection(overlay({ stylePreset: "classic" }));
    expect(screen.queryByLabelText("背景颜色")).not.toBeInTheDocument();
    expect(screen.getByLabelText("字体颜色")).toHaveValue("");
    expect(screen.queryByRole("spinbutton", { name: "行高" })).not.toBeInTheDocument();
    first.unmount();

    renderSection(overlay({ stylePreset: "custom", backgroundColor: "#112233", textColor: "#ff0000", opacity: 0.7 }));
    expect(screen.getByLabelText("背景颜色")).toHaveValue("#112233");
    expect(screen.getByLabelText("字体颜色")).toHaveValue("#ff0000");
    const preview = screen.getByTestId("overlay-preview");
    expect(within(preview).getByText("示例字幕")).toBeInTheDocument();
  });

  it("locks opacity for non-custom style presets and shows the locked hint", () => {
    renderSection(overlay({ stylePreset: "cinema" }));
    expect(screen.getByRole("spinbutton", { name: "不透明度" })).toBeDisabled();
    expect(screen.getByText("该预设使用固定的透明度，切换到自定义可调整。")).toBeInTheDocument();
    expect(screen.queryByLabelText("背景颜色")).not.toBeInTheDocument();
  });

  it("renders transparent minimal and high-contrast preview surfaces", () => {
    const minimal = renderSection(overlay({ stylePreset: "minimal", showTranslation: true, showOriginal: true }));
    const minimalSurface = screen.getByText("示例字幕").closest(".overlay-surface") as HTMLElement;
    expect(minimalSurface.style.background).toBe("transparent");
    expect(minimalSurface.style.backdropFilter).toBeUndefined();
    expect(minimalSurface.className).not.toContain("overlay-contrast-high");
    minimal.unmount();

    renderSection(overlay({ stylePreset: "high-contrast" }), "light");
    const highSurface = screen.getByText("示例字幕").closest(".overlay-surface") as HTMLElement;
    expect(highSurface.className).toContain("overlay-contrast-high");
    expect(screen.getByRole("spinbutton", { name: "不透明度" })).toBeDisabled();
  });
});

describe("OverlaySection sliders and color fields", () => {
  it("commits every slider change via blur and patch_settings", async () => {
    renderSection();
    for (const removed of ["最大行数", "悬浮窗宽度", "悬浮窗高度"]) expect(screen.queryByRole("spinbutton", { name: removed })).not.toBeInTheDocument();
    const cases: Array<[string, string, number]> = [
      ["不透明度", "0.5", 0.5], ["字号", "30", 30],
      ["文字阴影", "20", 20], ["文字描边", "10", 10],
    ];
    for (const [label, raw, expected] of cases) {
      const input = screen.getByRole("spinbutton", { name: label });
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: raw } });
      fireEvent.blur(input);
      await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { [keyFor(label)]: expected } }));
    }
  });

  it("reverts a slider value with Escape without patching and clamps out-of-range input", async () => {
    renderSection();
    const input = screen.getByRole("spinbutton", { name: "不透明度" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "0.5" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue(0.86);
    expect(patchCalls()).toEqual([]);

    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { opacity: 1 } }));
  });

  it("commits custom color text and picker values", async () => {
    renderSection(overlay({ stylePreset: "custom", backgroundColor: "not-a-color", textColor: "#ffffff" }));
    const picker = screen.getByLabelText("背景颜色取色器") as HTMLInputElement;
    expect(picker.value).toBe("#0b1219");
    fireEvent.change(picker, { target: { value: "#abcdef" } });
    fireEvent.blur(picker);
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { backgroundColor: "#abcdef" } }));

    const textInput = screen.getByLabelText("字体颜色");
    fireEvent.focus(textInput);
    fireEvent.change(textInput, { target: { value: " #00ff00 " } });
    fireEvent.blur(textInput);
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { textColor: "#00ff00" } }));
  });
});

function keyFor(label: string): string {
  const map: Record<string, string> = {
    "不透明度": "opacity", "字号": "fontSize",
    "文字阴影": "textShadow", "文字描边": "textStroke",
  };
  return map[label];
}

describe("OverlaySection switches and selects", () => {
  it("patches every switch in the overlay settings", async () => {
    const user = userEvent.setup();
    renderSection();
    const switches: Array<[string, string, boolean]> = [
      ["显示原文", "showOriginal", true], ["显示译文", "showTranslation", true], ["点击穿透", "clickThrough", false], ["锁定位置", "locked", false],
      ["自动字号", "autoFont", false], ["高亮术语", "highlightTerms", false], ["高亮当前行", "highlightCurrent", true], ["显示说话人", "speakerLabels", true],
      ["显示翻译方向", "directionLabels", false], ["自动文字方向", "autoDirection", true], ["跟随活动显示器", "followActiveMonitor", true],
    ];
    for (const [label, key, initial] of switches) {
      const control = screen.getByRole("switch", { name: label });
      expect(control).toHaveAttribute("aria-checked", String(initial));
      await user.click(control);
      await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { [key]: !initial } }));
    }
    expect(screen.queryByRole("switch", { name: "背景模糊" })).not.toBeInTheDocument();
  });

  it("changes font family including the default option and custom fonts", async () => {
    const user = userEvent.setup();
    const first = renderSection(overlay({ fontFamily: "Consolas" }));
    await user.click(screen.getByRole("combobox", { name: "字体" }));
    await user.click(await screen.findByRole("option", { name: "系统默认字体" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { fontFamily: "" } }));
    first.unmount();

    renderSection(overlay({ fontFamily: "Comic Sans MS" }));
    await user.click(screen.getByRole("combobox", { name: "字体" }));
    expect(await screen.findByRole("option", { name: "Comic Sans MS" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "PingFang SC" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { fontFamily: "PingFang SC" } }));
  });

  it("changes layout and style preset via segmented controls", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "左右并排" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { layout: "side-by-side" } }));
    await user.click(screen.getByRole("button", { name: "影院" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { stylePreset: "cinema" } }));
  });

  it("switches window mode, refreshes settings and ignores the active mode", async () => {
    const user = userEvent.setup();
    const updated = makeSettings({ overlay: overlay({ windowMode: "split" }) });
    const { client } = renderSection(overlay(), "system", { get_settings: updated, set_overlay_window_mode: undefined });
    const single = screen.getByRole("button", { name: "单窗口" });
    expect(single).toHaveAttribute("aria-pressed", "true");
    await user.click(single);
    expect(commandCalls("set_overlay_window_mode")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "分屏双窗口" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_overlay_window_mode", { mode: "split" }));
    await waitFor(() => expect(client.getQueryData(SETTINGS_QUERY_KEY)).toEqual(updated));
    expect(invokeMock).toHaveBeenCalledWith("get_settings");
  });

  it("disables window mode while switching and reports failures", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const { unmount: cleanupFirst } = renderSection(overlay(), "system", { set_overlay_window_mode: () => pending.promise });
    await user.click(screen.getByRole("button", { name: "分屏双窗口" }));
    expect(screen.getByRole("button", { name: "单窗口" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "分屏双窗口" })).toBeDisabled();
    pending.resolve();
    await waitFor(() => expect(screen.getByRole("button", { name: "单窗口" })).toBeEnabled());
    cleanupFirst();

    const failing = renderSection(overlay(), "system", { set_overlay_window_mode: () => Promise.reject(new Error("模式失败")) });
    await user.click(screen.getByRole("button", { name: "分屏双窗口" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("切换悬浮窗模式失败：模式失败"));
    failing.unmount();
  });

  it("snaps to an edge, patches none and resets the position", async () => {
    const user = userEvent.setup();
    const updated = makeSettings({ overlay: overlay({ snapPosition: "top-center" }) });
    const { client } = renderSection(overlay({ snapPosition: "bottom-left" }), "system", { get_settings: updated, reset_overlay_position: updated });

    await user.click(screen.getByRole("combobox", { name: "贴靠位置" }));
    await user.click(await screen.findByRole("option", { name: "顶部居中" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("snap_overlay", { slot: "top-center" }));
    await waitFor(() => expect(client.getQueryData(SETTINGS_QUERY_KEY)).toEqual(updated));

    await user.click(screen.getByRole("combobox", { name: "贴靠位置" }));
    await user.click(await screen.findByRole("option", { name: "不贴靠" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { snapPosition: "none" } }));
    expect(commandCalls("snap_overlay")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "重置悬浮窗位置" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("reset_overlay_position"));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("悬浮窗位置已重置"));
    expect(client.getQueryData(SETTINGS_QUERY_KEY)).toEqual(updated);
  });

  it("shows snapping progress and reports snap and reset failures", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const first = renderSection(overlay(), "system", { snap_overlay: () => pending.promise });
    await user.click(screen.getByRole("combobox", { name: "贴靠位置" }));
    await user.click(await screen.findByRole("option", { name: "顶部居中" }));
    expect(await screen.findByText("正在贴靠…")).toBeInTheDocument();
    pending.resolve();
    await waitFor(() => expect(screen.queryByText("正在贴靠…")).not.toBeInTheDocument());
    first.unmount();

    const second = renderSection(overlay(), "system", {
      snap_overlay: () => Promise.reject(new Error("贴靠失败")),
      reset_overlay_position: () => Promise.reject(new Error("重置失败")),
    });
    await user.click(screen.getByRole("combobox", { name: "贴靠位置" }));
    await user.click(await screen.findByRole("option", { name: "底部居中" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("调整悬浮窗位置失败：贴靠失败"));
    await user.click(screen.getByRole("button", { name: "重置悬浮窗位置" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("重置悬浮窗位置失败：重置失败"));
    second.unmount();
  });

  it("toggles overlay visibility and updates label and status badge", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    let visible = true;
    renderSection(overlay(), "system", { get_overlay_visible: () => visible, toggle_overlay: async () => { await pending.promise; visible = !visible; } });
    expect(await screen.findByRole("status", { name: "" })).toHaveTextContent("显示中");
    const hide = await screen.findByRole("button", { name: "隐藏悬浮窗" });
    await user.click(hide);
    expect(hide).toBeDisabled();
    expect(hide).toHaveAttribute("aria-busy", "true");
    pending.resolve();
    await waitFor(() => expect(screen.getByRole("button", { name: "显示悬浮窗" })).toBeEnabled());
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("已隐藏");

    await user.click(screen.getByRole("button", { name: "显示悬浮窗" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "隐藏悬浮窗" })).toBeInTheDocument());
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("显示中");
    expect(commandCalls("toggle_overlay")).toHaveLength(2);
  });

  it("loads the real overlay visibility, including the hidden state", async () => {
    const pending = deferred<boolean>();
    renderSection(overlay(), "system", { get_overlay_visible: () => pending.promise });
    expect(screen.getByRole("button", { name: "读取中…" })).toBeDisabled();
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("读取中…");
    pending.resolve(false);
    expect(await screen.findByRole("button", { name: "显示悬浮窗" })).toBeEnabled();
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("已隐藏");
  });

  it("follows overlay visibility changes made outside the settings page", async () => {
    renderSection();
    expect(await screen.findByRole("status", { name: "" })).toHaveTextContent("显示中");
    act(() => { bus.emit("overlay-visibility", false); });
    expect(await screen.findByRole("button", { name: "显示悬浮窗" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("已隐藏");
    act(() => { bus.emit("overlay-visibility", true); });
    expect(await screen.findByRole("button", { name: "隐藏悬浮窗" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("显示中");
  });

  it("keeps the visibility state and reports toggle failures", async () => {
    const user = userEvent.setup();
    renderSection(overlay(), "system", { toggle_overlay: () => Promise.reject(new Error("无法切换")) });
    await user.click(await screen.findByRole("button", { name: "隐藏悬浮窗" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("切换悬浮窗失败：无法切换"));
    expect(screen.getByRole("button", { name: "隐藏悬浮窗" })).toBeEnabled();
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("显示中");
  });
});

describe("OverlaySection web overlay and remote control", () => {
  it("keeps the web info hidden and patches both switches when disabled", async () => {
    const user = userEvent.setup();
    renderSection();
    expect(invokeMock).not.toHaveBeenCalledWith("get_web_overlay_info");
    expect(screen.getByText("开启后会自动生成访问令牌，并显示浏览器源与远程控制地址。")).toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "Web 悬浮窗端口" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("switch", { name: "Web 悬浮窗" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { webOverlayEnabled: true } }));
    await user.click(screen.getByRole("switch", { name: "远程控制" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { remoteControlEnabled: true } }));
  });

  it("loads web info, shows loading first, copies the address and commits the port", async () => {
    const pending = deferred<WebOverlayInfo>();
    renderSection(overlay({ webOverlayEnabled: true, remoteControlEnabled: false }), "system", { get_web_overlay_info: () => pending.promise });
    expect(screen.getByText("正在启动 Web 悬浮窗服务…")).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "Web 悬浮窗端口" })).toHaveValue(17890);
    pending.resolve(WEB_INFO);

    const token = await screen.findByLabelText("访问令牌");
    expect(token).toHaveValue("secret-token");
    expect(token).toHaveAttribute("readonly");
    expect(screen.getByText(WEB_INFO.url)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "复制远程地址" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "复制地址" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(WEB_INFO.url));
    expect(toastMock.success).toHaveBeenCalledWith("已复制到剪贴板");

    const port = screen.getByRole("spinbutton", { name: "Web 悬浮窗端口" });
    fireEvent.focus(port);
    fireEvent.change(port, { target: { value: "18080" } });
    fireEvent.blur(port);
    await waitFor(() => expect(patchCalls()).toContainEqual({ overlay: { webOverlayPort: 18080 } }));
  });

  it("shows both copy buttons when both features are enabled and copies the remote address", async () => {
    renderSection(overlay({ webOverlayEnabled: true, remoteControlEnabled: true }));
    expect(await screen.findByText(WEB_INFO.url)).toBeInTheDocument();
    expect(screen.getByText(WEB_INFO.remoteUrl)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "复制远程地址" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(WEB_INFO.remoteUrl));
    fireEvent.click(screen.getByRole("button", { name: "复制地址" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(WEB_INFO.url));
  });

  it("shows web info errors and retries the request", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    renderSection(overlay({ remoteControlEnabled: true, webOverlayEnabled: false }), "system", {
      get_web_overlay_info: () => { attempts += 1; if (attempts === 1) return Promise.reject({ kind: "io", message: "端口被占用" }); return WEB_INFO; },
    });
    expect(await screen.findByText("读取 Web 悬浮窗信息失败：端口被占用")).toBeInTheDocument();
    expect(screen.queryByText(WEB_INFO.url)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText(WEB_INFO.remoteUrl)).toBeInTheDocument();
    expect(attempts).toBe(2);
    expect(screen.getByRole("button", { name: "复制远程地址" })).toBeInTheDocument();
  });

  it("clears web info when both features are turned off via rerender", async () => {
    function ToggleWebOverlay() {
      const [enabled, setEnabled] = useState(true);
      return <><OverlaySection value={overlay({ webOverlayEnabled: enabled })} /><button type="button" onClick={() => setEnabled(false)}>关闭网页悬浮窗</button></>;
    }
    setupInvoke();
    renderWithProviders(<ToggleWebOverlay />);
    expect(await screen.findByText(WEB_INFO.url)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭网页悬浮窗" }));
    await waitFor(() => expect(screen.queryByText(WEB_INFO.url)).not.toBeInTheDocument());
    expect(screen.getByText("开启后会自动生成访问令牌，并显示浏览器源与远程控制地址。")).toBeInTheDocument();
  });
});
