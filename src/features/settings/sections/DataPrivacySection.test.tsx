import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { Settings } from "@/types";
import { DataPrivacySection } from "./DataPrivacySection";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const base = makeSettings();
const SECRET = {
  asrOpenai: false, translationDeepl: false, translationMicrosoft: false, translationLlm: false, translationLibreTranslate: false,
  translationBaidu: false, translationYoudao: false, translationTencent: false, translationAzure: false, translationVolcengine: false, translationCustom: false, keyringAvailable: true,
};
const STATS = { dbSizeBytes: 1024, modelSizeBytes: 2048, modelsDownloaded: 1, sessionCount: 2, segmentCount: 3 };
const INFO = { version: "0.1.0", dataDir: "/data/shio" };

function setup(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    app_info: INFO,
    data_stats: STATS,
    secret_status: SECRET,
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(base, args?.patch),
    set_history_encryption: (args?: Record<string, unknown>) => applySettingsPatch(base, { history: { encrypt: Boolean(args?.enabled) } }),
    prune_history: 5,
    clear_history: undefined,
    open_data_dir: undefined,
    open_logs_dir: undefined,
    export_diagnostics: "/tmp/diag.zip",
    ...overrides,
  }));
}

function renderSection(settings: Settings = base, running = false) {
  const client = createTestQueryClient();
  client.setQueryData<Settings>(["settings"], settings);
  return { ...renderWithProviders(<DataPrivacySection settings={settings} running={running} />, { client }), client };
}

const historySettings = (overrides: Partial<Settings["history"]> = {}) => makeSettings({ history: { ...base.history, ...overrides } });

beforeEach(() => {
  invokeMock.mockReset();
  setup();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.message).mockClear();
});

describe("DataPrivacySection", () => {
  it("renders data stats, data directory and toggles the history and general switches", async () => {
    const user = userEvent.setup();
    renderSection();
    const stats = await screen.findByTestId("data-stats");
    expect(stats).toHaveTextContent("数据库大小");
    expect(stats).toHaveTextContent("1.0 KB");
    expect(stats).toHaveTextContent("2.0 KB");
    expect(stats).toHaveTextContent("会话数量");
    expect(await screen.findByText("/data/shio")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "保存历史记录" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "会话结束后自动生成摘要" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "保留会话音频" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "加密历史数据库" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "诊断信息包含字幕内容" })).not.toBeChecked();

    await user.click(screen.getByRole("switch", { name: "保存历史记录" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { history: { enabled: false } } }));
    await user.click(screen.getByRole("switch", { name: "会话结束后自动生成摘要" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { autoSummary: true } } }));
    await user.click(screen.getByRole("switch", { name: "保留会话音频" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { history: { keepAudio: true } } }));
    await user.click(screen.getByRole("switch", { name: "诊断信息包含字幕内容" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { diagnosticsIncludeContent: true } } }));
  });

  it("commits retention days and max sessions fields", async () => {
    renderSection();
    await screen.findByTestId("data-stats");
    const days = screen.getByRole("spinbutton", { name: "历史保留天数" });
    fireEvent.change(days, { target: { value: "30" } });
    fireEvent.blur(days);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { history: { retentionDays: 30 } } }));

    const max = screen.getByRole("spinbutton", { name: "最多保留会话数" });
    fireEvent.change(max, { target: { value: "100" } });
    fireEvent.blur(max);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { history: { retentionMaxSessions: 100 } } }));
  });

  it("shows privacy mode badge and disables history controls", async () => {
    renderSection(historySettings({ enabled: false }));
    expect(screen.getByTestId("privacy-mode-badge")).toHaveTextContent("隐私模式：不保存历史记录、字幕、音频与用量统计，悬浮窗仍会实时显示字幕。");
    expect(screen.getAllByText("隐私模式下不可用，请先开启「保存历史记录」。").length).toBeGreaterThan(0);
    expect(screen.getByRole("switch", { name: "保存历史记录" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "保存历史记录" })).toBeEnabled();
    expect(screen.getByRole("switch", { name: "会话结束后自动生成摘要" })).toBeEnabled();
    expect(screen.getByRole("switch", { name: "保留会话音频" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "加密历史数据库" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "历史保留天数" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "最多保留会话数" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "清理过期会话" })).toBeDisabled();
    const clear = screen.getByRole("button", { name: "清空历史…" });
    expect(clear).toBeDisabled();
    expect(clear).toHaveAttribute("title", "隐私模式下不可用，请先开启「保存历史记录」。");
    expect(await screen.findByTestId("data-stats")).toBeInTheDocument();
  });

  it("disables prune and clear while a session is running and explains why", async () => {
    renderSection(base, true);
    await screen.findByTestId("data-stats");
    expect(screen.getByText("会话进行中无法清理历史记录，请先停止翻译。")).toBeInTheDocument();
    expect(screen.getByText("会话进行中无法清空历史记录，请先停止翻译。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清理过期会话" })).toBeDisabled();
    const clear = screen.getByRole("button", { name: "清空历史…" });
    expect(clear).toBeDisabled();
    expect(clear).toHaveAttribute("title", "会话进行中无法清空历史记录");
    expect(screen.getByRole("switch", { name: "保留会话音频" })).toBeEnabled();
  });

  it("shows a keyring warning and disables encryption when the keyring is unavailable", async () => {
    setup({ secret_status: { ...SECRET, keyringAvailable: false } });
    renderSection();
    expect(await screen.findByTestId("keyring-warning")).toHaveTextContent("系统凭据库不可用：无法保存 API 密钥，也无法开启历史数据库加密。");
    expect(screen.getByRole("switch", { name: "加密历史数据库" })).toBeDisabled();
    expect(screen.getByText("系统凭据库不可用，无法开启加密。")).toBeInTheDocument();
  });

  it("treats a pending secret status as keyring available until it resolves", async () => {
    const { promise, resolve } = deferred<typeof SECRET>();
    setup({ secret_status: () => promise });
    renderSection();
    await screen.findByTestId("data-stats");
    expect(screen.getByRole("switch", { name: "加密历史数据库" })).toBeEnabled();
    expect(screen.queryByTestId("keyring-warning")).not.toBeInTheDocument();
    resolve({ ...SECRET, keyringAvailable: false });
    expect(await screen.findByTestId("keyring-warning")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "加密历史数据库" })).toBeDisabled();
  });

  it("enables history encryption after confirmation and updates the cached settings", async () => {
    const user = userEvent.setup();
    const { client } = renderSection();
    await screen.findByTestId("data-stats");
    await user.click(screen.getByRole("switch", { name: "加密历史数据库" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("开启历史加密");
    expect(dialog).toHaveTextContent("将使用 SQLCipher 加密本地历史数据库，迁移完成后应用会自动重启。");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("set_history_encryption", expect.anything());

    await user.click(screen.getByRole("switch", { name: "加密历史数据库" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认并重启" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_history_encryption", { enabled: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("历史加密已开启，应用即将重启…");
    expect((client.getQueryData(["settings"]) as Settings).history.encrypt).toBe(true);
  });

  it("disables history encryption after confirmation", async () => {
    const user = userEvent.setup();
    renderSection(historySettings({ encrypt: true }));
    await screen.findByTestId("data-stats");
    expect(screen.getByRole("switch", { name: "加密历史数据库" })).toBeChecked();
    await user.click(screen.getByRole("switch", { name: "加密历史数据库" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("关闭历史加密");
    expect(dialog).toHaveTextContent("将把加密数据库迁移为明文数据库，完成后应用会自动重启。");
    await user.click(within(dialog).getByRole("button", { name: "确认并重启" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_history_encryption", { enabled: false }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("历史加密已关闭，应用即将重启…"));
  });

  it("shows encryption errors in the dialog and clears them when reopened", async () => {
    const user = userEvent.setup();
    setup({ set_history_encryption: () => { throw { kind: "storage", message: "加密失败" }; } });
    renderSection();
    await screen.findByTestId("data-stats");
    await user.click(screen.getByRole("switch", { name: "加密历史数据库" }));
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认并重启" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("切换历史加密失败：加密失败"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("加密失败");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    await user.click(screen.getByRole("switch", { name: "加密历史数据库" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
  });

  it("disables encryption controls while encryption is being toggled", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<Settings>();
    setup({ set_history_encryption: () => promise });
    renderSection();
    await screen.findByTestId("data-stats");
    await user.click(screen.getByRole("switch", { name: "加密历史数据库" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认并重启" }));
    const confirm = within(dialog).getByRole("button", { name: "确认并重启" });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute("aria-busy", "true");
    expect(document.getElementById("settings-history-encrypt")).toBeDisabled();
    resolve(applySettingsPatch(base, { history: { encrypt: true } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("prunes expired sessions after confirmation and supports cancel", async () => {
    const user = userEvent.setup();
    const prune = vi.fn(() => 5);
    setup({ prune_history: prune });
    const { client } = renderSection();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await screen.findByTestId("data-stats");
    await user.click(screen.getByRole("button", { name: "清理过期会话" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("清理过期会话");
    expect(dialog).toHaveTextContent("确定按当前保留天数与会话数限制清理过期会话吗？此操作无法撤销。");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(prune).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "清理过期会话" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清理" }));
    await waitFor(() => expect(prune).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("已清理 5 条历史会话");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["sessions"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["data-stats"] });
  });

  it("shows prune errors in the dialog and clears them when reopened", async () => {
    const user = userEvent.setup();
    setup({ prune_history: () => { throw { kind: "storage", message: "清理失败" }; } });
    renderSection();
    await screen.findByTestId("data-stats");
    await user.click(screen.getByRole("button", { name: "清理过期会话" }));
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清理" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("清理历史失败：清理失败"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("清理失败");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    await user.click(screen.getByRole("button", { name: "清理过期会话" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
  });

  it("clears history after confirmation and supports cancel", async () => {
    const user = userEvent.setup();
    const clear = vi.fn();
    setup({ clear_history: clear });
    const { client } = renderSection();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await screen.findByTestId("data-stats");
    await user.click(screen.getByRole("button", { name: "清空历史…" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("清空历史记录");
    expect(dialog).toHaveTextContent("确定清空全部历史记录吗？所有会话与字幕都会被删除，且无法撤销。");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(clear).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "清空历史…" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("历史记录已清空");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["history-search"] });
  });

  it("shows clear errors in the dialog and clears them when reopened", async () => {
    const user = userEvent.setup();
    setup({ clear_history: () => { throw { kind: "storage", message: "清空失败" }; } });
    renderSection();
    await screen.findByTestId("data-stats");
    await user.click(screen.getByRole("button", { name: "清空历史…" }));
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("清空历史记录失败：清空失败"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("清空失败");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    await user.click(screen.getByRole("button", { name: "清空历史…" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
  });

  it("shows loading indicators for data stats and app info before resolving", async () => {
    const stats = deferred<typeof STATS>();
    const info = deferred<typeof INFO>();
    setup({ data_stats: () => stats.promise, app_info: () => info.promise });
    renderSection();
    expect(screen.getByText("正在读取数据占用…")).toBeInTheDocument();
    expect(screen.getByText("正在读取应用信息…")).toBeInTheDocument();
    stats.resolve(STATS);
    info.resolve(INFO);
    expect(await screen.findByTestId("data-stats")).toBeInTheDocument();
    expect(await screen.findByText("/data/shio")).toBeInTheDocument();
    expect(screen.queryByText("正在读取数据占用…")).not.toBeInTheDocument();
    expect(screen.queryByText("正在读取应用信息…")).not.toBeInTheDocument();
  });

  it("shows data stats and app info errors with retry", async () => {
    const user = userEvent.setup();
    let statsAttempts = 0, infoAttempts = 0;
    setup({
      data_stats: () => { statsAttempts += 1; if (statsAttempts === 1) throw { kind: "storage", message: "占用失败" }; return STATS; },
      app_info: () => { infoAttempts += 1; if (infoAttempts === 1) throw { kind: "storage", message: "信息失败" }; return INFO; },
    });
    renderSection();
    expect(await screen.findByText("读取数据占用失败：占用失败")).toBeInTheDocument();
    expect(screen.getByText("读取应用信息失败：信息失败")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "重试" })[0]);
    expect(await screen.findByTestId("data-stats")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("/data/shio")).toBeInTheDocument();
    expect(statsAttempts).toBe(2);
    expect(infoAttempts).toBe(2);
  });

  it("opens data and logs directories", async () => {
    const user = userEvent.setup();
    const openData = vi.fn();
    const openLogs = vi.fn();
    setup({ open_data_dir: openData, open_logs_dir: openLogs });
    renderSection();
    await screen.findByText("/data/shio");
    await user.click(screen.getByRole("button", { name: "打开数据目录" }));
    await waitFor(() => expect(openData).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "打开日志目录" }));
    await waitFor(() => expect(openLogs).toHaveBeenCalledTimes(1));
  });

  it("reports failures when opening data and logs directories", async () => {
    const user = userEvent.setup();
    setup({ open_data_dir: () => { throw { kind: "io", message: "目录失败" }; }, open_logs_dir: () => { throw { kind: "io", message: "日志失败" }; } });
    renderSection();
    await screen.findByText("/data/shio");
    await user.click(screen.getByRole("button", { name: "打开数据目录" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("打开数据目录失败：目录失败"));
    await user.click(screen.getByRole("button", { name: "打开日志目录" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("打开日志目录失败：日志失败"));
  });

  it("shows busy state on directory buttons while opening", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<void>();
    setup({ open_data_dir: () => promise });
    renderSection();
    await screen.findByText("/data/shio");
    const button = screen.getByRole("button", { name: "打开数据目录" });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    resolve();
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("exports diagnostics for a path, cancelled dialog and error", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setup({ export_diagnostics: () => { calls += 1; if (calls === 1) return "/tmp/diag.zip"; if (calls === 2) return null; throw { kind: "io", message: "导出失败" }; } });
    renderSection();
    await screen.findByTestId("data-stats");
    await user.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("诊断信息已保存：/tmp/diag.zip"));
    await user.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已取消导出诊断信息"));
    await user.click(screen.getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("导出诊断信息失败：导出失败"));
  });

  it("shows a busy export button while diagnostics are being exported", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<string | null>();
    setup({ export_diagnostics: () => promise });
    renderSection();
    await screen.findByTestId("data-stats");
    const button = screen.getByRole("button", { name: "导出" });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    resolve(null);
    await waitFor(() => expect(button).toBeEnabled());
    expect(toast.message).toHaveBeenCalledWith("已取消导出诊断信息");
  });
});
