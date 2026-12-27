import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import { CommandPalette } from "./CommandPalette";

const invokeMock = vi.hoisted(() => vi.fn());
// vi.hoisted 在静态 import 之前执行，只能用动态 import 复用测试辅助模块。
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);

const settings = makeSettings({ general: { ...makeSettings().general, onboarded: true } });

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(
    handleInvoke({
      get_settings: settings,
      pipeline_state: IDLE_PIPELINE_STATE,
      last_open_session: null,
      runtime_stats: { droppedSegments: 0, retryAttempts: 0, cacheHits: 0, cacheMisses: 0, cacheEntries: 0, reconnects: 0, micMuted: false },
      patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch),
      toggle_mic_mute: true,
      ...overrides,
    }),
  );
}

function renderPalette(overrides: Partial<Parameters<typeof CommandPalette>[0]> = {}) {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    page: "live" as const,
    onNavigate: vi.fn(),
    onOpenOnboarding: vi.fn(),
    onOpenShortcutHelp: vi.fn(),
    ...overrides,
  };
  const result = renderWithProviders(<CommandPalette {...props} />, { pipeline: true });
  return { ...result, props };
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  window.localStorage.clear();
  setupInvoke();
});

describe("CommandPalette", () => {
  it("lists navigation and session commands and navigates on click", async () => {
    const { props } = renderPalette();
    await screen.findByRole("dialog");

    expect(screen.getByRole("textbox", { name: "搜索命令" })).toBeInTheDocument();
    const historyOption = await screen.findByRole("option", { name: /前往 历史记录/ });
    fireEvent.click(historyOption);

    await waitFor(() => expect(props.onNavigate).toHaveBeenCalledWith("history"));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("navigates to sync settings in the about section", async () => {
    const { props } = renderPalette();
    await screen.findByRole("dialog");

    fireEvent.change(screen.getByRole("textbox", { name: "搜索命令" }), { target: { value: "同步设置" } });
    fireEvent.click(await screen.findByRole("option", { name: /打开同步设置/ }));
    await waitFor(() => expect(props.onNavigate).toHaveBeenCalledWith("settings", "about"));
  });

  it("filters commands by search text and supports keyboard execution", async () => {
    renderPalette();
    await screen.findByRole("dialog");
    const search = screen.getByRole("textbox", { name: "搜索命令" });

    fireEvent.change(search, { target: { value: "深色" } });
    const option = await screen.findByRole("option", { name: /主题：深色/ });
    expect(option).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(search, { key: "Enter" });

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { theme: "dark" } } }));
  });

  it("shows an empty message when nothing matches", async () => {
    renderPalette();
    await screen.findByRole("dialog");
    fireEvent.change(screen.getByRole("textbox", { name: "搜索命令" }), { target: { value: "zzz-no-such-command" } });
    expect(await screen.findByText("没有匹配的命令")).toBeInTheDocument();
  });

  it("runs session and overlay commands against the backend contract", async () => {
    renderPalette();
    await screen.findByRole("dialog");

    fireEvent.click(await screen.findByRole("option", { name: /静音麦克风/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("toggle_mic_mute"));
  });

  it("remembers the most recently used command across reopen", async () => {
    const first = renderPalette();
    await screen.findByRole("dialog");
    fireEvent.click(await screen.findByRole("option", { name: /前往 历史记录/ }));
    await waitFor(() => expect(first.props.onNavigate).toHaveBeenCalledWith("history"));
    expect(JSON.parse(window.localStorage.getItem("shio.palette.mru") ?? "[]")).toContain("nav-history");
    first.unmount();

    renderPalette();
    expect(await screen.findByText("最近使用")).toBeInTheDocument();
  });

  it("ignores corrupt MRU storage", async () => {
    window.localStorage.setItem("shio.palette.mru", "{not-json");
    renderPalette();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByText("最近使用")).not.toBeInTheDocument();
  });

  it("invokes the onboarding and shortcut-help callbacks", async () => {
    const { props } = renderPalette();
    await screen.findByRole("dialog");

    fireEvent.change(screen.getByRole("textbox", { name: "搜索命令" }), { target: { value: "快捷键" } });
    fireEvent.click(await screen.findByRole("option", { name: /查看快捷键/ }));
    await waitFor(() => expect(props.onOpenShortcutHelp).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByRole("textbox", { name: "搜索命令" }), { target: { value: "使用引导" } });
    fireEvent.click(await screen.findByRole("option", { name: /重新打开使用引导/ }));
    await waitFor(() => expect(props.onOpenOnboarding).toHaveBeenCalledTimes(1));
  });
});
