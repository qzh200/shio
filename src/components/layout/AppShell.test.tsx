import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures"; import { handleInvoke } from "@/test/tauri"; import { renderWithProviders } from "@/test/render"; import type { PipelineState, Settings } from "@/types"; import { AppShell } from "./AppShell";
const RUNNING_STATE: PipelineState = { running: true, sessionId: 1, phase: "listening", error: null };
const invokeMock = vi.hoisted(() => vi.fn());
const windowMock = vi.hoisted(() => ({ label: "main", minimize: vi.fn(async () => {}), toggleMaximize: vi.fn(async () => {}), close: vi.fn(async () => {}), isMaximized: vi.fn(async () => false), onResized: vi.fn(async (_handler: () => void) => () => {}) }));
// vi.hoisted 在静态 import 之前执行，只能用动态 import 复用测试辅助模块。
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` })); vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) })); vi.mock("@/lib/api/events", () => bus.api); vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => windowMock }));
const DEFAULTS = {
  app_info: { version: "0.1.0", dataDir: "C:/shio-data" }, check_update: null, pipeline_state: IDLE_PIPELINE_STATE, last_open_session: null, list_audio_devices: [], list_audio_processes: [],
  engine_readiness: { asr: { ready: true, detail: "ok" }, translation: { ready: true, detail: "ok" }, issues: [] },
  list_sessions_page: { items: [], total: 0 }, session_segments: [], session_audio_path: null, search_history: [],
};
function setupInvoke(settings: Settings, overrides: Record<string, unknown> = {}) { invokeMock.mockImplementation(handleInvoke({ ...DEFAULTS, get_settings: settings, patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch), ...overrides })); }
const onboarded = (value = true) => makeSettings({ general: { ...makeSettings().general, onboarded: value } });
beforeEach(() => { invokeMock.mockReset(); bus.reset(); window.localStorage.clear(); setupInvoke(onboarded()); windowMock.minimize.mockClear(); windowMock.toggleMaximize.mockClear(); windowMock.close.mockClear(); windowMock.isMaximized.mockReset().mockResolvedValue(false); windowMock.onResized.mockReset().mockResolvedValue(() => {}); });
describe("AppShell", () => {
  it("renders the live page inside the shell and navigates between pages", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppShell />);
    expect(await screen.findByText("等待音频")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "实时翻译" })).toBeInTheDocument(); expect(screen.getByRole("button", { name: "历史记录" })).toBeInTheDocument();
    expect(screen.queryByText("欢迎使用 Shio")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "历史记录" }));
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0 });
    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(await screen.findByRole("heading", { name: "音频" })).toBeInTheDocument();
    expect(within(screen.getByTestId("titlebar")).getByRole("heading", { level: 1, name: "设置 › 音频" })).toBeInTheDocument();
  });
  it("opens the command palette with Ctrl+K and executes a navigation command", async () => {
    renderWithProviders(<AppShell />); await screen.findByText("等待音频");
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = await screen.findByRole("dialog"), search = within(dialog).getByRole("combobox", { name: "搜索命令" });
    fireEvent.change(search, { target: { value: "历史记录" } });
    fireEvent.click(await within(dialog).findByRole("option", { name: /前往 历史记录/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });
  it("leaves Ctrl+4 unhandled while keeping the history and settings shortcuts", async () => {
    renderWithProviders(<AppShell />); await screen.findByText("等待音频");
    expect(screen.queryByRole("button", { name: "统计" })).not.toBeInTheDocument();
    expect(fireEvent.keyDown(window, { key: "4", ctrlKey: true })).toBe(true);
    fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "3", ctrlKey: true });
    expect(await screen.findByRole("heading", { name: "音频" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "?" });
    expect(within(await screen.findByRole("dialog")).queryByText("统计")).not.toBeInTheDocument();
  });
  it("ignores Ctrl+K and Ctrl+B inside editable targets", async () => {
    renderWithProviders(<AppShell />); await screen.findByText("等待音频");
    const input = document.createElement("input"); document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: "k", ctrlKey: true }); fireEvent.keyDown(input, { key: "b", ctrlKey: true });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(); expect(screen.getByRole("button", { name: "收起侧边栏" })).toBeInTheDocument();
    } finally { input.remove(); }
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(await screen.findByRole("button", { name: "展开侧边栏" })).toBeInTheDocument();
  });
  it("shows onboarding when settings load with onboarded false", async () => {
    setupInvoke(onboarded(false)); renderWithProviders(<AppShell />);
    expect(await screen.findByText("欢迎使用 Shio")).toBeInTheDocument();
  });
  it("ignores shell shortcuts while a dialog is open", async () => {
    setupInvoke(onboarded(false)); renderWithProviders(<AppShell />);
    expect(await screen.findByText("欢迎使用 Shio")).toBeInTheDocument(); expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true }); fireEvent.keyDown(window, { key: "?" }); fireEvent.keyDown(window, { key: "b", ctrlKey: true }); fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    expect(screen.getAllByRole("dialog")).toHaveLength(1); expect(screen.queryByText("快捷键")).not.toBeInTheDocument();
    expect(document.getElementById("app-sidebar")).toHaveAttribute("data-collapsed", "false");
    expect(screen.queryByText("还没有历史记录")).not.toBeInTheDocument(); expect(screen.getByText("欢迎使用 Shio")).toBeInTheDocument();
  });
  it("opens shortcut help with question mark and closes it with Escape", async () => {
    renderWithProviders(<AppShell />); await screen.findByText("等待音频");
    fireEvent.keyDown(window, { key: "?" });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("快捷键")).toBeInTheDocument(); expect(within(dialog).getByText("开始/停止翻译")).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
  it("renders the custom title bar and drives window controls", async () => {
    const user = userEvent.setup();
    let resizeHandler: (() => void) | undefined;
    windowMock.onResized.mockImplementation(async (handler: () => void) => { resizeHandler = handler; return () => {}; });
    renderWithProviders(<AppShell />); await screen.findByText("等待音频");
    const titlebar = screen.getByTestId("titlebar");
    expect(titlebar).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(within(titlebar).getByText("Shio")).toBeInTheDocument();
    expect(within(titlebar).getByRole("heading", { level: 1, name: "实时翻译" })).toBeInTheDocument();
    expect(screen.queryByTestId("topbar-resize-handle")).not.toBeInTheDocument();
    await user.click(within(titlebar).getByRole("button", { name: "最小化" }));
    expect(windowMock.minimize).toHaveBeenCalledTimes(1);
    await user.click(within(titlebar).getByRole("button", { name: "最大化" }));
    expect(windowMock.toggleMaximize).toHaveBeenCalledTimes(1);
    windowMock.isMaximized.mockResolvedValue(true);
    await act(async () => { resizeHandler?.(); });
    expect(await within(titlebar).findByRole("button", { name: "向下还原" })).toBeInTheDocument();
    await user.click(within(titlebar).getByRole("button", { name: "关闭" }));
    expect(windowMock.close).toHaveBeenCalledTimes(1);
    await user.click(within(titlebar).getByRole("button", { name: "打开命令面板" }));
    const palette = await screen.findByRole("dialog");
    expect(within(palette).getByRole("combobox", { name: "搜索命令" })).toBeInTheDocument();
  });
  it("shows transcription-only labels and running status when translation is disabled", async () => {
    const base = onboarded(), settings: Settings = { ...base, translation: { ...base.translation, enabled: false } };
    setupInvoke(settings);
    renderWithProviders(<AppShell />);
    expect(await screen.findByText("等待音频")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "实时识别" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 1, name: "实时识别" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "实时翻译" })).not.toBeInTheDocument();
    await act(async () => { bus.emit("pipeline-state", RUNNING_STATE); });
    expect(await screen.findByText("识别中")).toBeInTheDocument();
    expect(screen.queryByText("翻译中")).not.toBeInTheDocument();
  });
  it("uses the running session's effective translation config for status and title", async () => {
    const base = onboarded(), settings: Settings = { ...base, translation: { ...base.translation, enabled: true } };
    setupInvoke(settings);
    renderWithProviders(<AppShell />);
    expect(await screen.findByText("等待音频")).toBeInTheDocument();
    await act(async () => { bus.emit("pipeline-state", { ...RUNNING_STATE, effective: { asrProvider: "sherpa", targetLanguage: "zh-CN", saveHistory: true, keepAudio: false } }); });
    expect(await screen.findByText("识别中")).toBeInTheDocument();
    expect(screen.queryByText("翻译中")).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 1, name: "实时识别" })).toBeInTheDocument();
    await act(async () => { bus.emit("pipeline-state", { ...RUNNING_STATE, effective: { asrProvider: "sherpa", translationProvider: "google", targetLanguage: "zh-CN", saveHistory: true, keepAudio: false } }); });
    expect(await screen.findByText("翻译中")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 1, name: "实时翻译" })).toBeInTheDocument();
  });
  it("groups settings sections under labelled headers", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppShell />); await screen.findByText("等待音频");
    await user.click(screen.getByRole("button", { name: "设置" }));
    const sections = await screen.findByTestId("sidebar-settings-sections");
    for (const label of ["识别与翻译", "界面与交互", "数据与系统", "关于"]) {
      expect(within(sections).getByText(label, { selector: "span.uppercase" })).toBeInTheDocument();
    }
    const dataGroup = within(sections).getByText("数据与系统", { selector: "span.uppercase" }).parentElement;
    expect(dataGroup).not.toBeNull();
    expect(within(dataGroup as HTMLElement).getByRole("button", { name: "网络代理" })).toBeInTheDocument();
    expect(within(dataGroup as HTMLElement).getByRole("button", { name: "备份与恢复" })).toBeInTheDocument();
    expect(within(sections).getAllByRole("button")).toHaveLength(10);
    expect(within(sections).queryByRole("button", { name: "场景预设" })).not.toBeInTheDocument();
    expect(within(sections).queryByRole("button", { name: "备份与同步" })).not.toBeInTheDocument();
  });
  it("opens the backup and restore section from the sidebar with the right title bar breadcrumb", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppShell />); await screen.findByText("等待音频");
    await user.click(screen.getByRole("button", { name: "设置" }));
    const sections = await screen.findByTestId("sidebar-settings-sections");
    await user.click(within(sections).getByRole("button", { name: "备份与恢复" }));
    expect(within(screen.getByTestId("titlebar")).getByRole("heading", { level: 1, name: "设置 › 备份与恢复" })).toBeInTheDocument();
  });
  it("handles native history navigation and ignores an obsolete page payload", async () => {
    renderWithProviders(<AppShell />); await screen.findByText("等待音频");
    await act(async () => { bus.emit("navigate", { page: "history", section: null }); });
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    await act(async () => { bus.emit("navigate", { page: "stats", section: null }); });
    expect(within(screen.getByTestId("titlebar")).getByRole("heading", { level: 1, name: "历史记录" })).toBeInTheDocument();
  });
  it("prompts once at startup for an unfinished session and keeps it dismissed after navigation", async () => {
    const user = userEvent.setup();
    setupInvoke(onboarded(), { last_open_session: { id: 5, startedAt: "2026-12-25T10:00:00+08:00", endedAt: null, sourceLang: "en", targetLang: "zh-CN", title: "旧会话", favorite: false, segmentCount: 2, preview: "上次内容" } });
    renderWithProviders(<AppShell />);
    const dialog = await screen.findByTestId("resume-session-dialog");
    expect(dialog).toHaveTextContent("旧会话");
    await user.click(screen.getByRole("button", { name: "稍后" }));
    await waitFor(() => expect(screen.queryByTestId("resume-session-dialog")).not.toBeInTheDocument());
    expect(invokeMock).not.toHaveBeenCalledWith("end_open_session");
    await user.click(screen.getByRole("button", { name: "历史记录" }));
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /实时(翻译|识别)/ }));
    expect(await screen.findByText("等待音频")).toBeInTheDocument();
    expect(screen.queryByTestId("resume-session-dialog")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("resume-session-link"));
    expect(await screen.findByTestId("resume-session-dialog")).toBeInTheDocument();
  });
});
