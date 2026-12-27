import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { SettingsSectionId } from "@/lib/navigation";
import type { Settings } from "@/types";
import { SettingsPage } from "./SettingsPage";
const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
const settings = makeSettings();
const SECRET_STATUS = { asrOpenai: false, translationDeepl: false, translationLlm: false, translationCustom: false, keyringAvailable: true };
const DATA_STATS = { dbSizeBytes: 1024, modelSizeBytes: 2048, modelsDownloaded: 1, sessionCount: 2, segmentCount: 3 };
const CAPTURE_RESULT = { text: "你好世界", detectedLanguage: "zh", rms: 0.05, peak: 0.2, threshold: 0.01, voicedMs: 1200, durationMs: 3000 };
const RUNNING_PIPELINE = { running: true, sessionId: 1, phase: "listening", error: null };
const renderPage = (section: SettingsSectionId) => renderWithProviders(<SettingsPage section={section} />, { pipeline: true });
function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: settings, pipeline_state: IDLE_PIPELINE_STATE, last_open_session: null, list_audio_devices: [], list_audio_processes: [], app_info: { version: "0.1.0", dataDir: "/tmp/shio-data" },
    secret_status: SECRET_STATUS, data_stats: DATA_STATS, usage_stats: { totalSessions: 2, totalSegments: 3, totalChars: 20, totalDurationMs: 85_000, daily: [] },
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch), reset_settings_section: settings,
    test_audio_capture: CAPTURE_RESULT, list_translation_memory: [], delete_translation_memory: 1, clear_translation_memory: 0,
    stop_session: IDLE_PIPELINE_STATE, start_session: { running: true, sessionId: 2, phase: "listening", error: null }, ...overrides,
  }));
}
beforeEach(() => { invokeMock.mockReset(); toastMock.success.mockReset(); toastMock.error.mockReset(); toastMock.message.mockReset(); bus.reset(); setupInvoke(); });
describe("SettingsPage", () => {
  it("loads settings and renders only the requested appearance section", async () => {
    renderPage("appearance"); expect(await screen.findByRole("heading", { name: "外观与行为" })).toBeInTheDocument(); expect(screen.getByText("恢复本节默认")).toBeInTheDocument(); expect(screen.getByText("调整界面外观与窗口行为。")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "音频" })).not.toBeInTheDocument(); expect(screen.queryByRole("heading", { name: "备份与恢复" })).not.toBeInTheDocument(); expect(invokeMock).toHaveBeenCalledWith("get_settings"); expect(invokeMock).toHaveBeenCalledWith("pipeline_state");
  });
  it("renders the backup section with backup and restore controls", async () => {
    renderPage("backup"); expect(await screen.findByRole("heading", { name: "备份与恢复" })).toBeInTheDocument(); expect(screen.getByText("配置加密备份与恢复。")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "立即备份" })).toBeEnabled(); expect(screen.getByRole("button", { name: "选择备份文件…" })).toBeEnabled(); expect(screen.queryByRole("button", { name: "恢复本节默认" })).not.toBeInTheDocument();
  });
  it("renders the audio section with collapsed advanced VAD fields and empty device hint", async () => {
    const user = userEvent.setup(); renderPage("audio"); expect(await screen.findByRole("heading", { name: "音频" })).toBeInTheDocument();
    const advanced = screen.getByRole("button", { name: "高级选项" }); expect(advanced).toHaveAttribute("aria-expanded", "false"); expect(screen.queryByText("静音结束时长")).not.toBeInTheDocument();
    await user.click(advanced); expect(screen.getByText("静音结束时长")).toBeInTheDocument(); expect(screen.getByText("最长分段时长")).toBeInTheDocument();
    expect(await screen.findByText("未检测到可用设备，将使用系统默认设备。")).toBeInTheDocument(); expect(invokeMock).toHaveBeenCalledWith("list_audio_devices", { kind: "loopback" });
  });
  it("does not offer to restart a running session when nothing is pending", async () => {
    setupInvoke({ pipeline_state: RUNNING_PIPELINE });
    renderPage("audio");
    await screen.findByText("会话进行中无法试音");
    expect(screen.queryByRole("button", { name: "重启会话应用" })).not.toBeInTheDocument();
  });
  it("shows pending audio only on the matching settings section", async () => {
    setupInvoke({ pipeline_state: { ...RUNNING_PIPELINE, pendingAudio: true } });
    renderPage("appearance");
    await screen.findByRole("heading", { name: "外观与行为" });
    expect(screen.queryByRole("button", { name: "重启会话应用" })).not.toBeInTheDocument();
  });
  it("requires confirmation before ending a session with pending changes", async () => {
    const user = userEvent.setup(), stop = vi.fn(() => IDLE_PIPELINE_STATE), start = vi.fn(() => ({ running: true, sessionId: 2, phase: "listening", error: null }));
    setupInvoke({ pipeline_state: { ...RUNNING_PIPELINE, pendingAudio: true }, stop_session: stop, start_session: start });
    renderPage("audio");
    await user.click(await screen.findByRole("button", { name: "重启会话应用" }));
    expect(await screen.findByText("结束当前会话并开始新会话？")).toBeInTheDocument();
    expect(stop).not.toHaveBeenCalled();
    await user.click(screen.getAllByRole("button", { name: "重启会话应用" }).at(-1)!);
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  });
  it("shows a saving indicator inline and confirms a completed save with a bottom-right toast", async () => {
    const user = userEvent.setup(); let release: (() => void) | null = null; setupInvoke({ patch_settings: (args?: Record<string, unknown>) => new Promise<Settings>((resolve) => { release = () => resolve(applySettingsPatch(settings, args?.patch)); }) });
    renderPage("audio"); await screen.findByRole("heading", { name: "音频" }); await user.click(screen.getByRole("button", { name: "麦克风" }));
    expect(await screen.findByText("保存中…")).toBeInTheDocument(); await waitFor(() => expect(release).not.toBeNull()); act(() => release?.());
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已保存", { id: "settings-saved", position: "bottom-right", duration: 2500 }));
    expect(screen.queryByText("已保存")).not.toBeInTheDocument(); expect(screen.queryByText("保存中…")).not.toBeInTheDocument();
  });
  it("runs an audio capture test and renders level, duration and recognized text", async () => {
    const user = userEvent.setup(); renderPage("audio"); await screen.findByRole("heading", { name: "音频" }); expect(screen.getByText("切换会重启会话")).toBeInTheDocument(); await user.click(screen.getByRole("button", { name: "试音 3 秒" })); expect(await screen.findByText(/试音结果/)).toBeInTheDocument(); expect(screen.getByText(/电平 5.0% · 阈值 1.0%/)).toBeInTheDocument(); expect(screen.getByText("你好世界")).toBeInTheDocument();
  });
  it("lists translation memory entries and deletes one", async () => {
    const user = userEvent.setup(), remove = vi.fn(() => 1); setupInvoke({ list_translation_memory: [{ id: 7, source: "hello", targetLang: "zh-CN", translated: "你好", updatedAt: "2026-01-01T00:00:00Z" }], delete_translation_memory: remove }); renderPage("translation");
    await screen.findByRole("heading", { name: "翻译服务" }); await user.click(screen.getByRole("button", { name: "高级选项" }));
    const memoryRow = (await screen.findByText("hello")).closest("li"); expect(memoryRow).toHaveTextContent("你好"); expect(memoryRow).toHaveTextContent("简体中文"); await user.click(screen.getByRole("button", { name: "删除译文记忆" })); await waitFor(() => expect(remove).toHaveBeenCalledWith({ id: 7 }));
  });
  it("shows an error panel with retry when settings fail to load", async () => {
    let attempts = 0; setupInvoke({ get_settings: () => { attempts += 1; if (attempts === 1) throw { kind: "storage", message: "数据库已损坏" }; return settings; } }); renderPage("appearance");
    const alert = await screen.findByRole("alert"); expect(alert).toHaveTextContent("无法加载设置"); expect(alert).toHaveTextContent("数据库已损坏"); await userEvent.setup().click(screen.getByRole("button", { name: "重试" })); expect(await screen.findByRole("heading", { name: "外观与行为" })).toBeInTheDocument(); expect(attempts).toBe(2);
  });
  it("confirms before resetting a section and calls reset_settings_section with the active section", async () => {
    const user = userEvent.setup(), reset = vi.fn((args?: Record<string, unknown>) => ({ ...(settings as Settings), ...(args ? {} : {}) })); setupInvoke({ reset_settings_section: reset }); renderPage("shortcuts"); await screen.findByRole("heading", { name: "快捷键" });
    await user.click(screen.getByRole("button", { name: "恢复本节默认" })); expect(await screen.findByRole("dialog")).toHaveTextContent("确定恢复「快捷键」的默认设置吗？"); await user.click(screen.getByRole("button", { name: "确认恢复" })); await waitFor(() => expect(reset).toHaveBeenCalledWith({ section: "shortcuts" }));
  });
  it("renders the privacy section and disables history controls in privacy mode", async () => {
    setupInvoke({ get_settings: makeSettings({ history: { ...settings.history, enabled: false } }) }); renderPage("privacy"); expect(await screen.findByRole("heading", { name: "数据与隐私" })).toBeInTheDocument(); expect(screen.getByTestId("privacy-mode-badge")).toBeInTheDocument(); expect(await screen.findByTestId("data-stats")).toHaveTextContent("数据库大小");
    expect(screen.getByRole("button", { name: "清空历史…" })).toBeDisabled(); expect(screen.getByRole("switch", { name: "保留会话音频" })).toBeDisabled(); expect(screen.getByRole("switch", { name: "加密历史数据库" })).toBeDisabled(); expect(screen.getByRole("button", { name: "打开数据目录" })).toBeEnabled();
  });
  it("renders the backup section with backup disabled in privacy mode", async () => {
    const first = renderPage("backup"); expect(await screen.findByRole("heading", { name: "备份与恢复" })).toBeInTheDocument(); expect(screen.getByRole("button", { name: "立即备份" })).toBeEnabled(); expect(screen.getByRole("button", { name: "选择备份文件…" })).toBeEnabled();
    first.unmount(); setupInvoke({ get_settings: makeSettings({ history: { ...settings.history, enabled: false } }) }); renderPage("backup"); expect(await screen.findByRole("button", { name: "立即备份" })).toBeDisabled(); expect(screen.getByRole("button", { name: "选择备份文件…" })).toBeEnabled();
  });
  it("renders the about section without runtime stats and hides section reset on about and backup", async () => {
    const about = renderPage("about");
    expect(await screen.findByRole("heading", { name: "关于" })).toBeInTheDocument(); expect(await screen.findByText("v0.1.0")).toBeInTheDocument(); expect(screen.queryByTestId("runtime-stats")).not.toBeInTheDocument(); expect(screen.queryByRole("button", { name: "恢复本节默认" })).not.toBeInTheDocument();
    about.unmount(); renderPage("backup"); expect(await screen.findByRole("heading", { name: "备份与恢复" })).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "恢复本节默认" })).not.toBeInTheDocument();
  });
});
