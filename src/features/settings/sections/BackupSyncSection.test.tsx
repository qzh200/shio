import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { Settings, SyncResult } from "@/types";
import { BackupSyncSection } from "./BackupSyncSection";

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
const RESULT: SyncResult = {
  importedSessions: 2, skippedSessions: 1, importedSegments: 10, exportedSessions: 3, path: "/sync/export.zip",
  conflicts: [{ syncId: "s1", title: "会话A", localSegments: 2, remoteSegments: 3, mergedSegments: 4 }], mergedSegments: 5,
};
const EMPTY_RESULT: SyncResult = { importedSessions: 0, skippedSessions: 0, importedSegments: 0, exportedSessions: 0, path: "", conflicts: [], mergedSegments: 0 };

function setup(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    sync_status: null,
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(base, args?.patch),
    backup_data: "/backup/shio.zip",
    restore_backup: "/backup/restore.zip",
    pick_directory: "/picked",
    set_sync_passphrase: undefined,
    sync_now: RESULT,
    sync_export: RESULT,
    sync_import: RESULT,
    ...overrides,
  }));
}

function renderSection(settings: Settings = base, running = false) {
  const client = createTestQueryClient();
  client.setQueryData<Settings>(["settings"], settings);
  return { ...renderWithProviders(<BackupSyncSection settings={settings} running={running} />, { client }), client };
}

const patchCalls = () => invokeMock.mock.calls.filter(([command]) => command === "patch_settings");
const syncSettings = (overrides: Partial<Settings["sync"]> = {}) => makeSettings({ sync: { enabled: true, dir: "/sync", autoSyncIntervalMin: 0, ...overrides } });

async function settleStatus() {
  await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("sync_status"));
}

async function chooseOption(label: string, option: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: label }));
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerUp(item);
  fireEvent.click(item);
}

beforeEach(() => {
  invokeMock.mockReset();
  setup();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.message).mockClear();
});

describe("BackupSyncSection", () => {
  it("disables backup in privacy mode and disables sync controls until enabled", async () => {
    const privacy = makeSettings({ history: { ...base.history, enabled: false } });
    renderSection(privacy);
    await settleStatus();
    expect(screen.getByText("隐私模式下无法备份历史数据，请先开启「保存历史记录」。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "立即备份" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "选择备份文件…" })).toBeEnabled();
    expect(screen.getByRole("switch", { name: "启用同步" })).not.toBeChecked();
    expect(screen.getByText(/请先启用多设备同步/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "自动同步间隔" })).toBeDisabled();
    expect(screen.getByLabelText("同步口令")).toBeDisabled();
    expect(screen.getByRole("button", { name: "立即同步" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导出加密包" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导入加密包" })).toBeDisabled();
  });

  it("enables sync controls when sync is enabled and disables restore while running", async () => {
    renderSection(syncSettings(), true);
    await settleStatus();
    expect(screen.queryByText(/请先启用多设备同步/)).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "自动同步间隔" })).toBeEnabled();
    expect(screen.getByLabelText("同步口令")).toBeEnabled();
    expect(screen.getByRole("button", { name: "立即同步" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "导出加密包" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "导入加密包" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "立即备份" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "选择备份文件…" })).toBeDisabled();
  });

  it("requires a sync directory before enabling sync and otherwise patches the flag", async () => {
    const user = userEvent.setup();
    renderSection();
    await settleStatus();
    const toggle = screen.getByRole("switch", { name: "启用同步" });
    await user.click(toggle);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("开启同步前请先选择同步目录"));
    expect(patchCalls()).toHaveLength(0);
  });

  it("patches sync enabled when a directory is configured", async () => {
    const user = userEvent.setup();
    renderSection(syncSettings({ enabled: false }));
    await settleStatus();
    await user.click(screen.getByRole("switch", { name: "启用同步" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { sync: { enabled: true } } }));
  });

  it("patches sync enabled to false when disabling", async () => {
    const user = userEvent.setup();
    renderSection(syncSettings({ enabled: true }));
    await settleStatus();
    await user.click(screen.getByRole("switch", { name: "启用同步" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { sync: { enabled: false } } }));
  });

  it("commits the sync directory input on blur", async () => {
    renderSection(syncSettings());
    await settleStatus();
    const input = screen.getByLabelText("同步目录");
    fireEvent.change(input, { target: { value: "/new-sync" } });
    fireEvent.blur(input);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { sync: { dir: "/new-sync" } } }));
  });

  it("picks a sync directory and patches settings on success", async () => {
    const user = userEvent.setup();
    renderSection(syncSettings());
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "选择目录" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("pick_directory"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { sync: { dir: "/picked" } } }));
    expect(toast.success).toHaveBeenCalledWith("已设置同步目录");
  });

  it("ignores a cancelled directory picker and reports picker errors", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setup({ pick_directory: () => { calls += 1; if (calls === 1) return null; throw { kind: "io", message: "无法打开目录" }; } });
    renderSection(syncSettings());
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "选择目录" }));
    await waitFor(() => expect(calls).toBe(1));
    expect(patchCalls()).toHaveLength(0);
    expect(toast.success).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "选择目录" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("选择同步目录失败：无法打开目录"));
    expect(patchCalls()).toHaveLength(0);
  });

  it("shows a busy picker button while the directory dialog is open", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<string | null>();
    setup({ pick_directory: () => promise });
    renderSection(syncSettings());
    await settleStatus();
    const button = screen.getByRole("button", { name: "选择目录" });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    resolve(null);
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("patches the auto-sync interval from the select options", async () => {
    renderSection(syncSettings());
    await settleStatus();
    await chooseOption("自动同步间隔", "15 分钟");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { sync: { autoSyncIntervalMin: 15 } } }));
  });

  it("validates required passphrases before sync export, import and sync now", async () => {
    const user = userEvent.setup();
    renderSection(syncSettings({ dir: "" }));
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "导出加密包" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("导出加密包前请输入同步口令");

    fireEvent.change(screen.getByLabelText("同步口令"), { target: { value: "x" } });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("同步口令"), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "导入加密包" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("导入加密包前请输入同步口令");

    await user.click(screen.getByRole("button", { name: "立即同步" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请先设置同步目录");
    expect(invokeMock).not.toHaveBeenCalledWith("sync_export", expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith("sync_import", expect.anything());
    expect(invokeMock).not.toHaveBeenCalledWith("sync_now");
  });

  it("runs sync now with a passphrase, shows conflicts and refreshes data", async () => {
    const user = userEvent.setup();
    const { client } = renderSection(syncSettings());
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await settleStatus();
    fireEvent.change(screen.getByLabelText("同步口令"), { target: { value: " secret " } });
    await user.click(screen.getByRole("button", { name: "立即同步" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_sync_passphrase", { passphrase: "secret" }));
    expect(invokeMock).toHaveBeenCalledWith("sync_now");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("同步完成：导入 2 个会话（跳过 1），导出 3 个会话，合并 5 段")));
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("冲突 1 个"));
    const result = await screen.findByTestId("sync-result");
    expect(result).toHaveTextContent("导入会话");
    expect(result).toHaveTextContent("跳过会话");
    expect(result).toHaveTextContent("导入字幕段");
    expect(result).toHaveTextContent("导出会话");
    expect(result).toHaveTextContent("合并字幕段");
    expect(result).toHaveTextContent("/sync/export.zip");
    expect(screen.getByTestId("sync-conflicts")).toHaveTextContent("会话A");
    expect(screen.getByTestId("sync-conflicts")).toHaveTextContent("本地 2 段 / 远端 3 段 / 新增 4 段");
    expect(screen.getByLabelText("同步口令")).toHaveValue("");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["sessions"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["data-stats"] });
  });

  it("runs sync now without a passphrase and handles missing optional result fields", async () => {
    const user = userEvent.setup();
    const result = { importedSessions: 1, skippedSessions: 0, importedSegments: 0, exportedSessions: 0, path: "", conflicts: undefined, mergedSegments: undefined } as unknown as SyncResult;
    setup({ sync_now: result });
    renderSection(syncSettings());
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "立即同步" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("同步完成：导入 1 个会话（跳过 0），导出 0 个会话，合并 0 段"));
    expect(invokeMock).not.toHaveBeenCalledWith("set_sync_passphrase", expect.anything());
    const panel = await screen.findByTestId("sync-result");
    expect(panel).toHaveTextContent("合并字幕段");
    expect(panel).toHaveTextContent("0");
    expect(screen.queryByTestId("sync-conflicts")).not.toBeInTheDocument();
  });

  it("shows sync now errors in an alert and as a toast", async () => {
    const user = userEvent.setup();
    setup({ sync_now: () => { throw { kind: "io", message: "磁盘错误" }; } });
    renderSection(syncSettings());
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "立即同步" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("立即同步失败：磁盘错误"));
    expect(await screen.findByRole("alert")).toHaveTextContent("磁盘错误");
    expect(screen.queryByTestId("sync-result")).not.toBeInTheDocument();
  });

  it("disables sync actions while a sync operation is in flight", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<SyncResult>();
    setup({ sync_now: () => promise });
    renderSection(syncSettings());
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "立即同步" }));
    const nowButton = screen.getByRole("button", { name: "立即同步" });
    expect(nowButton).toBeDisabled();
    expect(nowButton).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "导出加密包" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导入加密包" })).toBeDisabled();
    expect(screen.getByLabelText("同步口令")).toBeDisabled();
    resolve(EMPTY_RESULT);
    await waitFor(() => expect(screen.getByRole("button", { name: "立即同步" })).toBeEnabled());
  });

  it("exports an encrypted package with passphrase and displays the result", async () => {
    const user = userEvent.setup();
    renderSection(syncSettings());
    await settleStatus();
    fireEvent.change(screen.getByLabelText("同步口令"), { target: { value: "pw" } });
    await user.click(screen.getByRole("button", { name: "导出加密包" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("sync_export", { passphrase: "pw" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("加密包已导出：/sync/export.zip")));
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("冲突 1 个"));
    expect(await screen.findByTestId("sync-result")).toHaveTextContent("/sync/export.zip");
    expect(screen.getByLabelText("同步口令")).toHaveValue("");
  });

  it("handles a cancelled export, keeping the passphrase", async () => {
    const user = userEvent.setup();
    setup({ sync_export: null });
    renderSection(syncSettings());
    await settleStatus();
    fireEvent.change(screen.getByLabelText("同步口令"), { target: { value: "pw" } });
    await user.click(screen.getByRole("button", { name: "导出加密包" }));
    await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已取消"));
    expect(screen.getByLabelText("同步口令")).toHaveValue("pw");
    expect(screen.queryByTestId("sync-result")).not.toBeInTheDocument();
  });

  it("reports export errors", async () => {
    const user = userEvent.setup();
    setup({ sync_export: () => { throw { kind: "io", message: "导出失败" }; } });
    renderSection(syncSettings());
    await settleStatus();
    fireEvent.change(screen.getByLabelText("同步口令"), { target: { value: "pw" } });
    await user.click(screen.getByRole("button", { name: "导出加密包" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("导出加密包失败：导出失败"));
    expect(await screen.findByRole("alert")).toHaveTextContent("导出失败");
  });

  it("imports an encrypted package with passphrase and displays the result", async () => {
    const user = userEvent.setup();
    setup({ sync_import: EMPTY_RESULT });
    renderSection(syncSettings());
    await settleStatus();
    fireEvent.change(screen.getByLabelText("同步口令"), { target: { value: "pw" } });
    await user.click(screen.getByRole("button", { name: "导入加密包" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("sync_import", { passphrase: "pw" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已导入 0 个会话（跳过 0）"));
    expect(await screen.findByTestId("sync-result")).toBeInTheDocument();
    expect(screen.getByLabelText("同步口令")).toHaveValue("");
  });

  it("handles a cancelled import and import errors", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setup({ sync_import: () => { calls += 1; if (calls === 1) return null; throw { kind: "io", message: "导入失败" }; } });
    renderSection(syncSettings());
    await settleStatus();
    fireEvent.change(screen.getByLabelText("同步口令"), { target: { value: "pw" } });
    await user.click(screen.getByRole("button", { name: "导入加密包" }));
    await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已取消"));
    expect(screen.getByLabelText("同步口令")).toHaveValue("pw");

    await user.click(screen.getByRole("button", { name: "导入加密包" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("导入加密包失败：导入失败"));
    expect(await screen.findByRole("alert")).toHaveTextContent("导入失败");
  });

  it("opens the backup dialog, cancels, and supports empty and typed passphrases", async () => {
    const user = userEvent.setup();
    const backup = vi.fn((args?: Record<string, unknown>) => args?.passphrase ? "/backup/enc.zip" : "/backup/plain.zip");
    setup({ backup_data: backup });
    renderSection();
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "立即备份" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("备份数据");
    expect(within(dialog).getByLabelText("备份口令（可选）")).toHaveValue("");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "立即备份" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "开始备份" }));
    await waitFor(() => expect(backup).toHaveBeenCalledTimes(1));
    expect(invokeMock).toHaveBeenCalledWith("backup_data");
    expect(backup).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("备份已保存到 /backup/plain.zip"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "立即备份" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("备份口令（可选）"), { target: { value: " secret " } });
    fireEvent.keyDown(within(dialog).getByLabelText("备份口令（可选）"), { key: "Enter" });
    await waitFor(() => expect(backup).toHaveBeenCalledWith({ passphrase: "secret" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("备份已保存到 /backup/enc.zip"));
  });

  it("keeps the backup dialog open when cancelled and shows backup errors that clear on typing", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setup({ backup_data: () => { calls += 1; if (calls === 1) return null; throw { kind: "io", message: "写入失败" }; } });
    renderSection();
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "立即备份" }));
    let dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("备份口令（可选）"), { target: { value: "pw" } });
    await user.click(within(dialog).getByRole("button", { name: "开始备份" }));
    await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已取消"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("备份口令（可选）")).toHaveValue("pw");

    await user.click(within(dialog).getByRole("button", { name: "开始备份" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("备份数据失败：写入失败"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("写入失败");

    fireEvent.change(within(dialog).getByLabelText("备份口令（可选）"), { target: { value: "pw2" } });
    await waitFor(() => expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument());
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "立即备份" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("备份口令（可选）")).toHaveValue("");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
  });

  it("shows busy state inside the backup dialog while backing up", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<string | null>();
    setup({ backup_data: () => promise });
    renderSection();
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "立即备份" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "开始备份" }));
    expect(within(dialog).getByLabelText("备份口令（可选）")).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "取消" })).toBeDisabled();
    const confirm = within(dialog).getByRole("button", { name: "开始备份" });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute("aria-busy", "true");
    resolve("/backup/ok.zip");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("备份已保存到 /backup/ok.zip"));
  });

  it("restores a backup with empty or typed passphrases and handles cancellation", async () => {
    const user = userEvent.setup();
    const restore = vi.fn((args?: Record<string, unknown>) => { if (args?.passphrase === "pw") return null; return "/backup/restored.zip"; });
    setup({ restore_backup: restore });
    renderSection();
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "选择备份文件…" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("恢复备份");
    expect(within(dialog).getByText("恢复备份会覆盖当前的历史数据库、设置与音频，并自动重启应用。此操作不可撤销。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "选择备份文件…" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认恢复备份" }));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
    expect(invokeMock).toHaveBeenCalledWith("restore_backup");
    expect(restore).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已恢复备份，应用即将重启…"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "选择备份文件…" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("备份口令（如已加密）"), { target: { value: "pw" } });
    fireEvent.keyDown(within(dialog).getByLabelText("备份口令（如已加密）"), { key: "Enter" });
    await waitFor(() => expect(restore).toHaveBeenCalledWith({ passphrase: "pw" }));
    await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已取消"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows restore errors in the dialog and clears them on typing", async () => {
    const user = userEvent.setup();
    setup({ restore_backup: () => { throw { kind: "io", message: "恢复失败" }; } });
    renderSection();
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "选择备份文件…" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认恢复备份" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("恢复备份失败：恢复失败"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("恢复失败");
    fireEvent.change(within(dialog).getByLabelText("备份口令（如已加密）"), { target: { value: "pw" } });
    await waitFor(() => expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument());
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
  });

  it("shows busy state inside the restore dialog while restoring", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<string | null>();
    setup({ restore_backup: () => promise });
    renderSection();
    await settleStatus();
    await user.click(screen.getByRole("button", { name: "选择备份文件…" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认恢复备份" }));
    expect(within(dialog).getByLabelText("备份口令（如已加密）")).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "取消" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "确认恢复备份" })).toBeDisabled();
    resolve("/backup/restored.zip");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已恢复备份，应用即将重启…"));
  });

  it("shows sync status loading and then renders the status result with conflicts", async () => {
    const { promise, resolve } = deferred<SyncResult | null>();
    setup({ sync_status: () => promise });
    renderSection(syncSettings());
    expect(screen.getByText("正在读取同步状态…")).toBeInTheDocument();
    const statusResult: SyncResult = {
      ...RESULT,
      conflicts: [
        { syncId: "s2", title: "", localSegments: 1, remoteSegments: 2, mergedSegments: 3 },
        { syncId: "s3", title: "远端标题", localSegments: 4, remoteSegments: 5, mergedSegments: 6 },
      ],
    };
    resolve(statusResult);
    const panel = await screen.findByTestId("sync-result");
    expect(panel).toHaveTextContent("上次同步结果");
    expect(panel).toHaveTextContent("/sync/export.zip");
    const conflicts = screen.getByTestId("sync-conflicts");
    expect(conflicts).toHaveTextContent("冲突 2 个");
    expect(conflicts).toHaveTextContent("s2");
    expect(conflicts).toHaveTextContent("远端标题");
    expect(conflicts).toHaveTextContent("本地 4 段 / 远端 5 段 / 新增 6 段");
  });

  it("shows a sync status error with retry and recovers", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    setup({ sync_status: () => { attempts += 1; if (attempts === 1) throw { kind: "storage", message: "不可用" }; return EMPTY_RESULT; } });
    renderSection(syncSettings());
    expect(await screen.findByText("读取同步状态失败：不可用")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("sync-result")).toBeInTheDocument();
    expect(attempts).toBe(2);
  });
});
