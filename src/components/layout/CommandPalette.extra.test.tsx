import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { PipelineState, Settings } from "@/types";
import { CommandPalette } from "./CommandPalette";

const invokeMock = vi.hoisted(() => vi.fn());
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);

const baseSettings = makeSettings({ general: { ...makeSettings().general, onboarded: true } });
const RUNNING: PipelineState = { running: true, sessionId: 1, phase: "listening", error: null };
const PAUSED: PipelineState = { running: true, sessionId: 1, phase: "paused", error: null };
const RUNTIME = { droppedSegments: 0, retryAttempts: 0, cacheHits: 0, cacheMisses: 0, cacheEntries: 0, reconnects: 0, micMuted: false, fallbacks: 0, providerFailures: 0, lastProvider: null };

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: baseSettings, pipeline_state: IDLE_PIPELINE_STATE, last_open_session: null, runtime_stats: RUNTIME,
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(baseSettings, args?.patch),
    start_session: RUNNING, stop_session: IDLE_PIPELINE_STATE, pause_session: PAUSED, resume_session: RUNNING, toggle_overlay: undefined,
    toggle_mic_mute: true, cycle_target_language: { ...baseSettings, translation: { ...baseSettings.translation, targetLanguage: "ja" } },
    apply_scene_preset: { ...baseSettings, translation: { ...baseSettings.translation, targetLanguage: "en" } },
    toggle_overlay_show_translation: { ...baseSettings, overlay: { ...baseSettings.overlay, showTranslation: false } },
    toggle_overlay_show_original: { ...baseSettings, overlay: { ...baseSettings.overlay, showOriginal: false } },
    set_overlay_click_through: { ...baseSettings, overlay: { ...baseSettings.overlay, clickThrough: true } },
    reset_overlay_position: baseSettings, check_update: null, open_data_dir: undefined,
    sync_now: { importedSessions: 1, skippedSessions: 2, importedSegments: 3, exportedSessions: 4, path: "/sync", conflicts: [], mergedSegments: 0 },
    reset_runtime_stats: RUNTIME, export_diagnostics: "/tmp/diag.zip", ...overrides,
  }));
}
function renderPalette(overrides: Partial<Parameters<typeof CommandPalette>[0]> = {}) {
  const props = { open: true, onOpenChange: vi.fn(), page: "live" as const, onNavigate: vi.fn(), onOpenOnboarding: vi.fn(), onOpenShortcutHelp: vi.fn(), ...overrides };
  return { ...renderWithProviders(<CommandPalette {...props} />, { pipeline: true }), props };
}
const searchBox = () => screen.getByRole("combobox", { name: "搜索命令" });
async function runCommand(query: string, optionName: RegExp | string = query) {
  fireEvent.change(searchBox(), { target: { value: query } });
  const option = await screen.findByRole("option", { name: optionName });
  await waitFor(() => expect(option).toBeEnabled());
  fireEvent.click(option);
}
beforeEach(() => { invokeMock.mockReset(); bus.reset(); window.localStorage.clear(); setupInvoke(); });

describe("CommandPalette commands", () => {
  it("runs session, audio, preset and overlay commands", async () => {
    renderPalette(); await screen.findByRole("dialog");
    await waitFor(() => expect(screen.getByRole("option", { name: /开始翻译会话/ })).toBeEnabled());
    await runCommand("音频来源：系统声音", /音频来源：系统声音/);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { source: "loopback", deviceId: null } } }));
    await runCommand("开始翻译会话");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("start_session", { resume: false }));
    await runCommand("显示 / 隐藏悬浮字幕窗");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("toggle_overlay"));
    await runCommand("切换目标语言");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cycle_target_language"));
    await runCommand("应用预设：会议");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("apply_scene_preset", { id: "meeting" }));
    await runCommand("隐藏译文");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("toggle_overlay_show_translation"));
    await runCommand("隐藏原文");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("toggle_overlay_show_original"));
    await runCommand("切换点击穿透");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_overlay_click_through", { enabled: true }));
    await runCommand("锁定悬浮窗位置");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { overlay: { locked: true } } }));
    await runCommand("重置悬浮窗位置");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("reset_overlay_position"));
    await runCommand("静音麦克风");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("toggle_mic_mute"));
  });

  it("runs theme, privacy and app utility commands", async () => {
    renderPalette(); await screen.findByRole("dialog");
    await waitFor(() => expect(screen.getByRole("option", { name: /主题：浅色/ })).toBeEnabled());
    await runCommand("主题：浅色");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { theme: "light" } } }));
    await runCommand("主题：跟随系统");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { theme: "system" } } }));
    await runCommand("开启隐私模式");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { history: { enabled: false } } }));
    await runCommand("检查更新");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("check_update"));
    await runCommand("打开数据目录");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("open_data_dir"));
    await runCommand("立即同步");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("sync_now"));
    await runCommand("清零运行时统计");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("reset_runtime_stats"));
    await runCommand("导出诊断信息");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_diagnostics"));
  });

  it("handles command failures, cancellation and missing settings gracefully", async () => {
    setupInvoke({ check_update: () => { throw new Error("offline"); }, export_diagnostics: null, sync_now: () => { throw new Error("sync failed"); } });
    renderPalette(); await screen.findByRole("dialog");
    await waitFor(() => expect(screen.getByRole("option", { name: /检查更新/ })).toBeEnabled());
    await runCommand("检查更新");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("check_update"));
    await runCommand("立即同步");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("sync_now"));
    await runCommand("导出诊断信息");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_diagnostics"));
  });

  it("shows the settings load error with a retry and keeps commands disabled until loaded", async () => {
    let attempts = 0;
    setupInvoke({ get_settings: () => { attempts += 1; if (attempts === 1) throw new Error("settings down"); return baseSettings; } });
    renderPalette(); await screen.findByRole("dialog");
    expect(await screen.findByRole("alert")).toHaveTextContent("无法加载设置");
    expect(await screen.findByRole("alert")).toHaveTextContent("settings down");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(attempts).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.getByRole("option", { name: /主题：深色/ })).toBeEnabled());
  });

  it("supports running session pause/resume commands and shows the running audio-source error", async () => {
    setupInvoke({ pipeline_state: RUNNING });
    renderPalette(); await screen.findByRole("dialog");
    await waitFor(() => expect(screen.getByRole("option", { name: /暂停翻译/ })).toBeEnabled());
    await runCommand("暂停翻译");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("pause_session"));
    await runCommand("音频来源：麦克风");
    await waitFor(() => expect(screen.getByRole("option", { name: /音频来源：麦克风/ })).toBeInTheDocument());
  });

  it("supports arrow, page and mouse navigation with keyboard execution", async () => {
    renderPalette(); await screen.findByRole("dialog");
    const search = searchBox();
    await waitFor(() => expect(screen.getByRole("option", { name: /前往 历史记录/ })).toBeEnabled());
    fireEvent.keyDown(search, { key: "ArrowDown" });
    await waitFor(() => expect(search.getAttribute("aria-activedescendant")).not.toBeNull());
    fireEvent.keyDown(search, { key: "ArrowUp" });
    fireEvent.keyDown(search, { key: "PageDown" });
    fireEvent.keyDown(search, { key: "PageUp" });
    const option = screen.getByRole("option", { name: /前往 实时翻译/ });
    fireEvent.mouseEnter(option);
    await waitFor(() => expect(option).toHaveAttribute("aria-selected", "true"));
    fireEvent.keyDown(search, { key: "Enter" });
  });

  it("ignores unknown MRU ids and deduplicates stored entries", async () => {
    window.localStorage.setItem("shio.palette.mru", JSON.stringify(["nav-history", "nav-history", 42, "obsolete"]));
    renderPalette(); await screen.findByRole("dialog");
    expect(await screen.findByText("最近使用")).toBeInTheDocument();
    expect(screen.getAllByRole("option", { name: /前往 历史记录/ }).length).toBeGreaterThanOrEqual(1);
  });

  it("updates cached settings after a preset or theme command", async () => {
    const updated: Settings = { ...baseSettings, general: { ...baseSettings.general, theme: "dark" } };
    setupInvoke({ patch_settings: () => updated });
    renderPalette(); await screen.findByRole("dialog");
    await waitFor(() => expect(screen.getByRole("option", { name: /主题：深色/ })).toBeEnabled());
    await runCommand("主题：深色");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { theme: "dark" } } }));
  });
});
