import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { Settings } from "@/types";
import { AppearanceSection } from "./AppearanceSection";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const base = makeSettings();
let current: Settings = base;

function setup(settings: Settings = base) {
  current = settings;
  invokeMock.mockImplementation(handleInvoke({
    patch_settings: (args?: Record<string, unknown>) => {
      current = applySettingsPatch(current, args?.patch);
      return current;
    },
  }));
}

function renderSection(settings: Settings = base) {
  const client = createTestQueryClient();
  client.setQueryData(["settings"], settings);
  return { ...renderWithProviders(<AppearanceSection value={settings.general} />, { client }), client };
}

beforeEach(() => { invokeMock.mockReset(); setup(); });

describe("AppearanceSection", () => {
  it("renders theme, language, close behavior and switches from the current settings", () => {
    renderSection(makeSettings({ general: { ...base.general, theme: "dark", closeBehavior: "quit", launchAtLogin: true, notifyOnError: false } }));
    const themeGroup = screen.getByRole("group", { name: "外观主题" });
    expect(themeGroup).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /深色/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /跟随系统/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: /退出程序/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("switch", { name: "开机自动启动" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "错误时发送系统通知" })).not.toBeChecked();
    expect(screen.getByText("立即切换主窗口与悬浮窗主题。")).toBeInTheDocument();
    expect(screen.getByText("登录系统后自动启动 Shio 并驻留托盘。")).toBeInTheDocument();
  });

  it("patches theme for each option click and ignores clicking the active option", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: /跟随系统/ }));
    expect(invokeMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /浅色/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { theme: "light" } } }));

    await user.click(screen.getByRole("button", { name: /深色/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { theme: "dark" } } }));
  });

  it("patches close behavior for both options", async () => {
    const user = userEvent.setup();
    const first = renderSection();
    await user.click(screen.getByRole("button", { name: /退出程序/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { closeBehavior: "quit" } } }));
    first.unmount();
    renderSection(makeSettings({ general: { ...base.general, closeBehavior: "quit" } }));
    await user.click(screen.getByRole("button", { name: /最小化到托盘/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { closeBehavior: "tray" } } }));
  });

  it("toggles launchAtLogin and notifyOnError switches", async () => {
    const user = userEvent.setup();
    renderSection();
    const launch = screen.getByRole("switch", { name: "开机自动启动" });
    const notify = screen.getByRole("switch", { name: "错误时发送系统通知" });
    expect(launch).not.toBeChecked();
    expect(notify).toBeChecked();

    await user.click(launch);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { launchAtLogin: true } } }));
    await user.click(notify);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { notifyOnError: false } } }));
  });

  it("switches the interface language in both directions", async () => {
    const user = userEvent.setup();
    const first = renderSection();
    await user.click(screen.getByRole("button", { name: "English" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { language: "en" } } }));
    first.unmount();
    renderSection(makeSettings({ general: { ...base.general, language: "en" } }));
    expect(screen.getByRole("button", { name: "English" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "简体中文" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { language: "zh" } } }));
  });

  it("keeps the current selection when patch fails", async () => {
    const user = userEvent.setup();
    setup();
    invokeMock.mockImplementation(handleInvoke({ patch_settings: () => { throw { kind: "storage", message: "保存失败" }; } }));
    renderSection();
    await user.click(screen.getByRole("button", { name: /深色/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { theme: "dark" } } }));
    expect(screen.getByRole("button", { name: /跟随系统/ })).toHaveAttribute("aria-pressed", "true");
  });
});
