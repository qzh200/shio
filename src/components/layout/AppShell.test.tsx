import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { Settings } from "@/types";
import { AppShell } from "./AppShell";

const invokeMock = vi.hoisted(() => vi.fn());
// vi.hoisted 在静态 import 之前执行，只能用动态 import 复用测试辅助模块。
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));

function setupInvoke(settings: Settings, overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(
    handleInvoke({
      get_settings: settings,
      app_info: { version: "0.1.0", dataDir: "C:/shio-data" },
      check_update: null,
      pipeline_state: IDLE_PIPELINE_STATE,
      last_open_session: null,
      list_audio_devices: [],
      list_audio_processes: [],
      engine_readiness: { asr: { ready: true, detail: "ok" }, translation: { ready: true, detail: "ok" }, issues: [] },
      runtime_stats: { droppedSegments: 0, retryAttempts: 0, cacheHits: 0, cacheMisses: 0, cacheEntries: 0, reconnects: 0, micMuted: false },
      list_sessions_page: { items: [], total: 0 },
      session_segments: [],
      session_audio_path: null,
      search_history: [],
      usage_stats: { totalSessions: 0, totalSegments: 0, totalChars: 0, totalDurationMs: 0, avgLatencyMs: 0, p95LatencyMs: 0, failedSegments: 0, daily: [] },
      session_diagnostics: { sessionId: 1, segmentCount: 0, failedCount: 0, avgLatencyMs: 0, p50LatencyMs: 0, p95LatencyMs: 0, maxLatencyMs: 0, durationMs: 0, detectedLanguages: [] },
      patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch),
      ...overrides,
    }),
  );
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  window.localStorage.clear();
  setupInvoke(makeSettings({ general: { ...makeSettings().general, onboarded: true } }));
});

describe("AppShell", () => {
  it("renders the live page inside the shell and navigates between pages", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppShell />);

    expect(await screen.findByText("等待音频")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "实时翻译" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "历史记录" })).toBeInTheDocument();
    expect(screen.queryByText("欢迎使用 Shio")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "历史记录" }));
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0 });

    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(await screen.findByRole("heading", { name: "音频" })).toBeInTheDocument();
  });

  it("opens the command palette with Ctrl+K and executes a navigation command", async () => {
    renderWithProviders(<AppShell />);
    await screen.findByText("等待音频");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = await screen.findByRole("dialog");
    const search = within(dialog).getByRole("combobox", { name: "搜索命令" });
    fireEvent.change(search, { target: { value: "统计" } });

    const option = await within(dialog).findByRole("option", { name: /前往 统计/ });
    fireEvent.click(option);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("ignores Ctrl+K and Ctrl+B inside editable targets", async () => {
    renderWithProviders(<AppShell />);
    await screen.findByText("等待音频");

    const input = document.createElement("input");
    document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: "k", ctrlKey: true });
      fireEvent.keyDown(input, { key: "b", ctrlKey: true });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "收起侧边栏" })).toBeInTheDocument();
    } finally {
      input.remove();
    }

    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(await screen.findByRole("button", { name: "展开侧边栏" })).toBeInTheDocument();
  });

  it("shows onboarding when settings load with onboarded false", async () => {
    setupInvoke(makeSettings({ general: { ...makeSettings().general, onboarded: false } }));
    renderWithProviders(<AppShell />);

    expect(await screen.findByText("欢迎使用 Shio")).toBeInTheDocument();
  });

  it("ignores shell shortcuts while a dialog is open", async () => {
    setupInvoke(makeSettings({ general: { ...makeSettings().general, onboarded: false } }));
    renderWithProviders(<AppShell />);

    expect(await screen.findByText("欢迎使用 Shio")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.keyDown(window, { key: "?" });
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    fireEvent.keyDown(window, { key: "2", ctrlKey: true });

    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.queryByText("快捷键")).not.toBeInTheDocument();
    expect(document.getElementById("app-sidebar")).toHaveAttribute("data-collapsed", "false");
    expect(screen.queryByText("暂无统计数据")).not.toBeInTheDocument();
    expect(screen.getByText("欢迎使用 Shio")).toBeInTheDocument();
  });

  it("opens shortcut help with question mark and closes it with Escape", async () => {
    renderWithProviders(<AppShell />);
    await screen.findByText("等待音频");

    fireEvent.keyDown(window, { key: "?" });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("快捷键")).toBeInTheDocument();
    expect(within(dialog).getByText("开始/停止翻译")).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("switches pages when a navigate event arrives and ignores invalid payloads", async () => {
    renderWithProviders(<AppShell />);
    await screen.findByText("等待音频");

    await act(async () => {
      bus.emit("navigate", "stats");
    });
    expect(await screen.findByRole("button", { name: "实时翻译" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("等待音频")).not.toBeInTheDocument());
    expect(await screen.findByText("暂无统计数据")).toBeInTheDocument();

    await act(async () => {
      bus.emit("navigate", "bogus-page");
    });
    expect(screen.queryByText("等待音频")).not.toBeInTheDocument();
    expect(screen.getByText("暂无统计数据")).toBeInTheDocument();
  });
});
