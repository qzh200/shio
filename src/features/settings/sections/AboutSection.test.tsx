import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { Settings, UpdateInfo } from "@/types";
import { AboutSection } from "./AboutSection";

const invokeMock = vi.hoisted(() => vi.fn());
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const base = makeSettings();
const APP_INFO = { version: "0.1.0", dataDir: "/tmp/shio-data" };
const UPDATE: UpdateInfo = { version: "2.0.0", currentVersion: "0.1.0", date: "2026-01-02", body: "修复了一些问题" };
const subscribeMock = vi.mocked(bus.api.onUpdateProgress);
const originalSubscribe = subscribeMock.getMockImplementation();

function setup(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    app_info: APP_INFO,
    check_update: null,
    install_update: undefined,
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(base, args?.patch),
    reset_settings: base,
    ...overrides,
  }));
}

function renderAbout() {
  const client = createTestQueryClient();
  client.setQueryData<Settings>(["settings"], base);
  return { ...renderWithProviders(<AboutSection />, { client }), client };
}

async function ready(overrides: Record<string, unknown> = {}) {
  setup(overrides);
  const rendered = renderAbout();
  await screen.findByText("v0.1.0");
  return rendered;
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  subscribeMock.mockReset();
  if (originalSubscribe) subscribeMock.mockImplementation(originalSubscribe);
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.message).mockClear();
  setup();
});

describe("AboutSection", () => {
  it("shows a loading line while reading app info and then the version", async () => {
    const { promise, resolve } = deferred<typeof APP_INFO>();
    setup({ app_info: () => promise });
    renderAbout();
    expect(screen.getByText("正在读取应用信息…")).toBeInTheDocument();
    resolve(APP_INFO);
    expect(await screen.findByText("v0.1.0")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "检查更新" })).toBeEnabled();
  });

  it("shows an app info error with retry and recovers", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    setup({ app_info: () => { attempts += 1; if (attempts === 1) throw { kind: "storage", message: "信息读取失败" }; return APP_INFO; } });
    renderAbout();
    expect(await screen.findByText("读取应用信息失败：信息读取失败")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("v0.1.0")).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("checks for an update, displays date and body, and caches the result", async () => {
    const user = userEvent.setup();
    const { client } = await ready({ check_update: UPDATE });
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    const panel = await screen.findByTestId("update-panel");
    expect(panel).toHaveTextContent("发现新版本 v2.0.0");
    expect(panel).toHaveTextContent("发布日期：2026-01-02");
    expect(panel).toHaveTextContent("修复了一些问题");
    expect(panel).toHaveTextContent("当前版本 v0.1.0 · 更新完成后应用会自动重启。");
    expect(client.getQueryData(["update-info"])).toEqual(UPDATE);
  });

  it("omits optional date and body fields on the update panel", async () => {
    const user = userEvent.setup();
    await ready({ check_update: { ...UPDATE, date: null, body: null } });
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    const panel = await screen.findByTestId("update-panel");
    expect(panel).not.toHaveTextContent("发布日期");
    expect(panel).toHaveTextContent("发现新版本 v2.0.0");
    expect(panel).toHaveTextContent("当前版本 v0.1.0");
  });

  it("shows a busy state while checking updates and reports when already up to date", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<UpdateInfo | null>();
    await ready({ check_update: () => promise });
    const button = screen.getByRole("button", { name: "检查更新" });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    resolve(null);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已是最新版本"));
    expect(screen.queryByTestId("update-panel")).not.toBeInTheDocument();
  });

  it("clears a previously found update when a later check finds none", async () => {
    const user = userEvent.setup();
    let calls = 0;
    await ready({ check_update: () => { calls += 1; return calls === 1 ? UPDATE : null; } });
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    expect(await screen.findByTestId("update-panel")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    await waitFor(() => expect(screen.queryByTestId("update-panel")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("已是最新版本");
  });

  it("shows an error toast when checking for updates fails", async () => {
    const user = userEvent.setup();
    await ready({ check_update: () => { throw { kind: "network", message: "网络错误" }; } });
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("检查更新失败：网络错误"));
    expect(screen.queryByTestId("update-panel")).not.toBeInTheDocument();
  });

  it("installs an update and renders download progress from events", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<void>();
    const install = vi.fn(() => promise);
    await ready({ check_update: UPDATE, install_update: install });
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    await screen.findByTestId("update-panel");
    await user.click(screen.getByRole("button", { name: "立即更新" }));
    await waitFor(() => expect(install).toHaveBeenCalledTimes(1));

    expect(screen.getByText("准备下载…")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "更新下载进度" })).toHaveAttribute("aria-valuenow", "0");

    act(() => bus.emit("update-progress", { downloaded: 512, total: 0 }));
    expect(screen.getByText("已下载 512 B")).toBeInTheDocument();

    act(() => bus.emit("update-progress", { downloaded: 512, total: 1024 }));
    expect(screen.getByRole("progressbar", { name: "更新下载进度" })).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("512 B / 1.0 KB")).toBeInTheDocument();

    act(() => resolve());
    expect(await screen.findByText("更新已安装，应用即将重启…")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "更新下载进度" })).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByRole("button", { name: "立即更新" })).toBeDisabled();
  });

  it("shows an error toast when installing an update fails", async () => {
    const user = userEvent.setup();
    await ready({ check_update: UPDATE, install_update: () => { throw { kind: "io", message: "磁盘已满" }; } });
    await user.click(screen.getByRole("button", { name: "检查更新" }));
    await screen.findByTestId("update-panel");
    await user.click(screen.getByRole("button", { name: "立即更新" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("安装更新失败：磁盘已满"));
    expect(screen.getByRole("button", { name: "立即更新" })).toBeEnabled();
    expect(screen.queryByText("更新已安装，应用即将重启…")).not.toBeInTheDocument();
  });

  it("reopens onboarding by patching onboarded to false", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "重新打开" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: false } } }));
    expect(toast.success).toHaveBeenCalledWith("已重新打开使用引导");
  });

  it("reports a failure when reopening onboarding fails", async () => {
    const user = userEvent.setup();
    await ready({ patch_settings: () => { throw { kind: "storage", message: "保存失败" }; } });
    await user.click(screen.getByRole("button", { name: "重新打开" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("保存设置失败：保存失败"));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("confirms and resets all settings, supporting cancel", async () => {
    const user = userEvent.setup();
    const reset = vi.fn(() => base);
    await ready({ reset_settings: reset });
    await user.click(screen.getByRole("button", { name: "恢复默认…" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("恢复默认设置");
    expect(dialog).toHaveTextContent("所有自定义配置都会重置");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(reset).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "恢复默认…" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认恢复" }));
    await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("已恢复默认设置");
  });

  it("keeps the reset dialog open and shows a toast when resetting fails", async () => {
    const user = userEvent.setup();
    await ready({ reset_settings: () => { throw { kind: "storage", message: "重置失败" }; } });
    await user.click(screen.getByRole("button", { name: "恢复默认…" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认恢复" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("恢复默认失败：重置失败"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("unsubscribes from update progress when unmounting", async () => {
    const unlisten = vi.fn();
    subscribeMock.mockImplementationOnce(() => Promise.resolve(unlisten));
    const { unmount } = renderAbout();
    await waitFor(() => expect(subscribeMock).toHaveBeenCalledTimes(1));
    await act(async () => {});
    unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("unsubscribes immediately when the subscription resolves after unmount", async () => {
    const unlisten = vi.fn();
    const { promise, resolve } = deferred<typeof unlisten>();
    subscribeMock.mockImplementationOnce(() => promise);
    const { unmount } = renderAbout();
    await waitFor(() => expect(subscribeMock).toHaveBeenCalledTimes(1));
    unmount();
    resolve(unlisten);
    await waitFor(() => expect(unlisten).toHaveBeenCalledTimes(1));
  });

  it("logs when subscribing to update progress fails", async () => {
    const error = new Error("boom");
    subscribeMock.mockImplementationOnce(() => Promise.reject(error));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      renderAbout();
      await waitFor(() => expect(spy).toHaveBeenCalledWith("订阅 update-progress 事件失败", error));
    } finally {
      spy.mockRestore();
    }
  });

  it("does not fire keyboard or extra clicks after the reset confirm opens", async () => {
    const user = userEvent.setup();
    await ready();
    await user.click(screen.getByRole("button", { name: "恢复默认…" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
