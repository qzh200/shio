import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { Settings } from "@/types";
import { SettingsPage } from "./SettingsPage";

const invokeMock = vi.hoisted(() => vi.fn());
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);

const settings = makeSettings();

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(
    handleInvoke({
      get_settings: settings,
      pipeline_state: IDLE_PIPELINE_STATE,
      last_open_session: null,
      list_audio_devices: [],
      list_audio_processes: [],
      app_info: { version: "0.1.0", dataDir: "/tmp/shio-data" },
      secret_status: { asrOpenai: false, translationDeepl: false, translationMicrosoft: false, translationLlm: false, translationLibretranslate: false, translationBaidu: false, translationYoudao: false, translationTencent: false, translationAzure: false, translationVolcengine: false, translationCustom: false, keyringAvailable: true },
      data_stats: { dbSizeBytes: 1024, modelSizeBytes: 2048, modelsDownloaded: 1, sessionCount: 2, segmentCount: 3 },
      sync_status: null,
      patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch),
      reset_settings_section: settings,
      test_audio_capture: { text: "你好世界", detectedLanguage: "zh", rms: 0.05, peak: 0.2, threshold: 0.01, voicedMs: 1200, durationMs: 3000 },
      list_translation_memory: [],
      delete_translation_memory: 1,
      clear_translation_memory: 0,
      stop_session: IDLE_PIPELINE_STATE,
      start_session: { running: true, sessionId: 2, phase: "listening", error: null },
      ...overrides,
    }),
  );
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  setupInvoke();
});

describe("SettingsPage", () => {
  it("loads settings and renders only the requested appearance section", async () => {
    renderWithProviders(<SettingsPage section="appearance" />, { pipeline: true });

    expect(await screen.findByRole("heading", { name: "外观与行为" })).toBeInTheDocument();
    expect(screen.getByText("恢复本节默认")).toBeInTheDocument();
    expect(screen.getByText("调整界面外观与窗口行为。")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "音频" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新建预设" })).not.toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("get_settings");
    expect(invokeMock).toHaveBeenCalledWith("pipeline_state");
  });

  it("renders the presets section with the preset editor and auto-switch rules", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SettingsPage section="presets" />, { pipeline: true });

    expect(await screen.findByRole("heading", { name: "场景预设" })).toBeInTheDocument();
    expect(screen.getByText("前台应用自动切换")).toBeInTheDocument();
    expect(screen.getByLabelText("进程名")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "选择预设" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "新建预设" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("高级覆盖（可选）");
    expect(screen.getByLabelText("输出设备 ID")).toBeVisible();
  });

  it("renders the audio section with VAD fields and empty device hint", async () => {
    renderWithProviders(<SettingsPage section="audio" />, { pipeline: true });

    expect(await screen.findByRole("heading", { name: "音频" })).toBeInTheDocument();
    expect(screen.getByText("静音结束时长")).toBeInTheDocument();
    expect(screen.getByText("最长分段时长")).toBeInTheDocument();
    expect(await screen.findByText("未检测到可用设备，将使用系统默认设备。")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_audio_devices", { kind: "loopback" });
  });

  it("shows the running notice on sections related to the running session", async () => {
    setupInvoke({ pipeline_state: { running: true, sessionId: 1, phase: "listening", error: null } });
    renderWithProviders(<SettingsPage section="presets" />, { pipeline: true });

    expect(await screen.findByText(/翻译服务、分段参数与术语表即时生效/)).toBeInTheDocument();
  });

  it("hides the running notice on sections unrelated to the running session", async () => {
    setupInvoke({ pipeline_state: { running: true, sessionId: 1, phase: "listening", error: null } });
    renderWithProviders(<SettingsPage section="appearance" />, { pipeline: true });

    await screen.findByRole("heading", { name: "外观与行为" });
    expect(screen.queryByText(/翻译服务、分段参数与术语表即时生效/)).not.toBeInTheDocument();
  });

  it("restarts the session from the running notice", async () => {
    const user = userEvent.setup();
    const stop = vi.fn(() => IDLE_PIPELINE_STATE);
    const start = vi.fn(() => ({ running: true, sessionId: 2, phase: "listening", error: null }));
    setupInvoke({ pipeline_state: { running: true, sessionId: 1, phase: "listening", error: null }, stop_session: stop, start_session: start });
    renderWithProviders(<SettingsPage section="audio" />, { pipeline: true });

    await user.click(await screen.findByRole("button", { name: "重启会话应用" }));
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  });

  it("shows saving and saved indicators around an in-flight settings patch", async () => {
    const user = userEvent.setup();
    let release: (() => void) | null = null;
    setupInvoke({
      patch_settings: (args?: Record<string, unknown>) => new Promise<Settings>((resolve) => { release = () => resolve(applySettingsPatch(settings, args?.patch)); }),
    });
    renderWithProviders(<SettingsPage section="audio" />, { pipeline: true });

    await screen.findByRole("heading", { name: "音频" });
    await user.click(screen.getByRole("button", { name: "麦克风" }));
    expect(await screen.findByText("保存中…")).toBeInTheDocument();
    await waitFor(() => expect(release).not.toBeNull());
    act(() => release?.());
    expect(await screen.findByText("已保存")).toBeInTheDocument();
    expect(screen.queryByText("保存中…")).not.toBeInTheDocument();
  });

  it("runs an audio capture test and renders level, duration and recognized text", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SettingsPage section="audio" />, { pipeline: true });

    await screen.findByRole("heading", { name: "音频" });
    expect(screen.getByText("切换会重启会话")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "试音 3 秒" }));
    expect(await screen.findByText(/试音结果/)).toBeInTheDocument();
    expect(screen.getByText(/电平 5.0% · 阈值 1.0%/)).toBeInTheDocument();
    expect(screen.getByText("你好世界")).toBeInTheDocument();
  });

  it("lists translation memory entries and deletes one", async () => {
    const user = userEvent.setup();
    const remove = vi.fn(() => 1);
    setupInvoke({
      list_translation_memory: [{ id: 7, source: "hello", targetLang: "zh-CN", translated: "你好", updatedAt: "2026-01-01T00:00:00Z" }],
      delete_translation_memory: remove,
    });
    renderWithProviders(<SettingsPage section="translation" />, { pipeline: true });

    const memoryRow = (await screen.findByText("hello")).closest("li");
    expect(memoryRow).toHaveTextContent("你好");
    expect(memoryRow).toHaveTextContent("简体中文");
    await user.click(screen.getByRole("button", { name: "删除译文记忆" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith({ id: 7 }));
  });

  it("shows an error panel with retry when settings fail to load", async () => {
    let attempts = 0;
    setupInvoke({
      get_settings: () => {
        attempts += 1;
        if (attempts === 1) throw { kind: "storage", message: "数据库已损坏" };
        return settings;
      },
    });
    renderWithProviders(<SettingsPage section="appearance" />, { pipeline: true });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("无法加载设置");
    expect(alert).toHaveTextContent("数据库已损坏");

    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("heading", { name: "外观与行为" })).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("confirms before resetting a section and calls reset_settings_section with the active section", async () => {
    const user = userEvent.setup();
    const reset = vi.fn((args?: Record<string, unknown>) => ({ ...(settings as Settings), ...(args ? {} : {}) }));
    setupInvoke({ reset_settings_section: reset });
    renderWithProviders(<SettingsPage section="shortcuts" />, { pipeline: true });

    await screen.findByRole("heading", { name: "快捷键" });
    await user.click(screen.getByRole("button", { name: "恢复本节默认" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("确定恢复「快捷键」的默认设置吗？");

    await user.click(screen.getByRole("button", { name: "确认恢复" }));
    await waitFor(() => expect(reset).toHaveBeenCalledWith({ section: "shortcuts" }));
  });

  it("renders the privacy section and disables history controls in privacy mode", async () => {
    const privacySettings = makeSettings({ history: { ...settings.history, enabled: false } });
    setupInvoke({ get_settings: privacySettings });
    renderWithProviders(<SettingsPage section="privacy" />, { pipeline: true });

    expect(await screen.findByRole("heading", { name: "数据与隐私" })).toBeInTheDocument();
    expect(screen.getByTestId("privacy-mode-badge")).toBeInTheDocument();
    expect(await screen.findByTestId("data-stats")).toHaveTextContent("会话数量");
    expect(screen.getByRole("button", { name: "清理过期会话" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "清空历史…" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "保留会话音频" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "加密历史数据库" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "打开数据目录" })).toBeEnabled();
  });

  it("renders the sync section with sync controls disabled until enabled and backup disabled in privacy mode", async () => {
    const first = renderWithProviders(<SettingsPage section="sync" />, { pipeline: true });

    expect(await screen.findByRole("heading", { name: "备份与同步" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "立即备份" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "立即同步" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导出加密包" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导入加密包" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "自动同步间隔" })).toBeDisabled();
    expect(screen.getByText(/请先启用多设备同步/)).toBeInTheDocument();
    first.unmount();

    const privacySettings = makeSettings({ history: { ...settings.history, enabled: false } });
    setupInvoke({ get_settings: privacySettings });
    renderWithProviders(<SettingsPage section="sync" />, { pipeline: true });
    expect(await screen.findByRole("button", { name: "立即备份" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "选择备份文件…" })).toBeEnabled();
  });

  it("shows the sync status error with retry", async () => {
    let attempts = 0;
    setupInvoke({
      sync_status: () => {
        attempts += 1;
        if (attempts === 1) throw { kind: "storage", message: "同步状态不可用" };
        return null;
      },
    });
    renderWithProviders(<SettingsPage section="sync" />, { pipeline: true });

    const alert = await screen.findByText(/读取同步状态失败/);
    expect(alert).toHaveTextContent("同步状态不可用");
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(attempts).toBe(2));
    await waitFor(() => expect(screen.queryByText(/读取同步状态失败/)).not.toBeInTheDocument());
  });

  it("renders the about section without runtime stats and resets the presets section natively", async () => {
    const user = userEvent.setup();
    const reset = vi.fn((args?: Record<string, unknown>) => ({ ...(settings as Settings), ...(args ? {} : {}) }));
    setupInvoke({ reset_settings_section: reset });
    renderWithProviders(<SettingsPage section="about" />, { pipeline: true });

    expect(await screen.findByRole("heading", { name: "关于" })).toBeInTheDocument();
    expect(await screen.findByText("v0.1.0")).toBeInTheDocument();
    expect(screen.queryByTestId("runtime-stats")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "恢复本节默认" })).not.toBeInTheDocument();

    renderWithProviders(<SettingsPage section="presets" />, { pipeline: true });
    const resetButtons = await screen.findAllByRole("button", { name: "恢复本节默认" });
    await user.click(resetButtons[resetButtons.length - 1]);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("确定恢复「场景预设」的默认设置吗？该分区的自定义配置都会重置，且无法撤销。");
    await user.click(screen.getByRole("button", { name: "确认恢复" }));
    await waitFor(() => expect(reset).toHaveBeenCalledWith({ section: "presets" }));
  });
});
