import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { Settings } from "@/types";
import { BackupSection } from "./BackupSection";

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

function setup(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    backup_data: "/backup/shio.zip",
    restore_backup: "/backup/restore.zip",
    ...overrides,
  }));
}

function renderSection(settings: Settings = base, running = false) {
  const client = createTestQueryClient();
  client.setQueryData<Settings>(["settings"], settings);
  return { ...renderWithProviders(<BackupSection settings={settings} running={running} />, { client }), client };
}

beforeEach(() => {
  invokeMock.mockReset();
  setup();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.message).mockClear();
});

describe("BackupSection", () => {
  it("disables backup in privacy mode and keeps restore available", () => {
    renderSection(makeSettings({ history: { ...base.history, enabled: false } }));
    expect(screen.getByText("隐私模式下无法备份历史数据，请先开启「保存历史记录」。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "立即备份" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "选择备份文件…" })).toBeEnabled();
  });

  it("disables restore while a session is running", () => {
    renderSection(base, true);
    expect(screen.getByRole("button", { name: "立即备份" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "选择备份文件…" })).toBeDisabled();
  });

  it("opens the backup dialog, cancels, and supports empty and typed passphrases", async () => {
    const user = userEvent.setup();
    const backup = vi.fn((args?: Record<string, unknown>) => args?.passphrase ? "/backup/enc.zip" : "/backup/plain.zip");
    setup({ backup_data: backup });
    renderSection();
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

  it("disables backup and restore while an operation is in flight", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<string | null>();
    setup({ backup_data: () => promise });
    renderSection();
    await user.click(screen.getByRole("button", { name: "立即备份" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "开始备份" }));
    expect(screen.getByRole("button", { name: "立即备份", hidden: true })).toBeDisabled();
    expect(screen.getByRole("button", { name: "选择备份文件…", hidden: true })).toBeDisabled();
    resolve("/backup/ok.zip");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "立即备份" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "选择备份文件…" })).toBeEnabled();
  });

  it("restores a backup with empty or typed passphrases and handles cancellation", async () => {
    const user = userEvent.setup();
    const restore = vi.fn((args?: Record<string, unknown>) => { if (args?.passphrase === "pw") return null; return "/backup/restored.zip"; });
    setup({ restore_backup: restore });
    renderSection();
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
    await user.click(screen.getByRole("button", { name: "选择备份文件…" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认恢复备份" }));
    expect(within(dialog).getByLabelText("备份口令（如已加密）")).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "取消" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "确认恢复备份" })).toBeDisabled();
    resolve("/backup/restored.zip");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已恢复备份，应用即将重启…"));
  });
});
