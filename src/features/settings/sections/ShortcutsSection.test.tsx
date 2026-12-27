import { useState } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { Settings, ShortcutRegistration, ShortcutSettings } from "@/types";
import { ShortcutsSection } from "./ShortcutsSection";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

const base = makeSettings();
const shortcuts = base.general.shortcuts;
let statusImpl: () => Promise<ShortcutRegistration[]>;

function setup(overrides: Record<string, unknown> = {}) {
  statusImpl = () => Promise.resolve([]);
  invokeMock.mockImplementation(handleInvoke({
    shortcut_status: () => statusImpl(),
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(base, args?.patch),
    ...overrides,
  }));
}

function renderSection(value: ShortcutSettings = shortcuts) {
  const client = createTestQueryClient();
  client.setQueryData<Settings>(["settings"], base);
  return { ...renderWithProviders(<ShortcutsSection value={value} />, { client }), client };
}

function ShortcutHarness({ initial }: { initial: ShortcutSettings }) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <button type="button" onClick={() => setValue((current) => ({ ...current, toggleClickThrough: "Ctrl+Alt+Z" }))}>update-shortcuts</button>
      <ShortcutsSection value={value} />
    </div>
  );
}

const actionRow = (label: string) => screen.getByRole("group", { name: label });
const patchCalls = () => invokeMock.mock.calls.filter(([command]) => command === "patch_settings");

beforeEach(() => { invokeMock.mockReset(); setup(); });

describe("ShortcutsSection", () => {
  it("renders every global shortcut action with bound keys, unbound state and disabled clear", async () => {
    renderSection({ ...shortcuts, toggleClickThrough: "" });
    expect(screen.getAllByRole("group")).toHaveLength(4);
    const sessionRow = actionRow("开始/停止翻译");
    expect(within(sessionRow).getByText("Ctrl")).toBeInTheDocument();
    expect(within(sessionRow).getByText("Shift")).toBeInTheDocument();
    expect(within(sessionRow).getByText("Space")).toBeInTheDocument();
    expect(within(sessionRow).getByRole("button", { name: "清除" })).toBeEnabled();
    expect(actionRow("暂停/继续翻译")).toBeInTheDocument();
    expect(actionRow("显示/隐藏悬浮字幕窗")).toBeInTheDocument();

    const clickRow = actionRow("切换点击穿透");
    expect(within(clickRow).getByText("未绑定")).toBeInTheDocument();
    expect(within(clickRow).getByRole("button", { name: "清除" })).toBeDisabled();
    expect(screen.getByText("窗口内快捷键请按 ? 查看。")).toBeInTheDocument();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("shortcut_status"));
  });

  it("records a new shortcut with modifiers and patches settings", async () => {
    const user = userEvent.setup();
    renderSection();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("shortcut_status"));
    await user.click(within(actionRow("开始/停止翻译")).getByRole("button", { name: "修改" }));
    expect(within(actionRow("开始/停止翻译")).getByRole("button", { name: "修改" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("请按下新的快捷键，按 Esc 取消")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true, altKey: true });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { shortcuts: { toggleSession: "Ctrl+Alt+K" } } } }));
    expect(screen.queryByText("请按下新的快捷键，按 Esc 取消")).not.toBeInTheDocument();
  });

  it("cancels recording with Escape and toggling the record button", async () => {
    const user = userEvent.setup();
    renderSection();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("shortcut_status"));
    const button = within(actionRow("开始/停止翻译")).getByRole("button", { name: "修改" });
    await user.click(button);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("请按下新的快捷键，按 Esc 取消")).not.toBeInTheDocument();
    expect(patchCalls()).toHaveLength(0);

    await user.click(button);
    expect(screen.getByText("请按下新的快捷键，按 Esc 取消")).toBeInTheDocument();
    await user.click(button);
    expect(screen.queryByText("请按下新的快捷键，按 Esc 取消")).not.toBeInTheDocument();
    expect(patchCalls()).toHaveLength(0);
  });

  it("ignores modifier-only and unmodified keys while recording", async () => {
    const user = userEvent.setup();
    renderSection();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("shortcut_status"));
    await user.click(within(actionRow("暂停/继续翻译")).getByRole("button", { name: "修改" }));
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
    fireEvent.keyDown(window, { key: "a" });
    fireEvent.keyDown(window, { key: "Shift", shiftKey: true });
    expect(screen.getByText("请按下新的快捷键，按 Esc 取消")).toBeInTheDocument();
    expect(patchCalls()).toHaveLength(0);
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("clears bindings with Backspace, Delete and the clear button", async () => {
    const user = userEvent.setup();
    renderSection();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("shortcut_status"));
    await user.click(within(actionRow("开始/停止翻译")).getByRole("button", { name: "修改" }));
    fireEvent.keyDown(window, { key: "Backspace" });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { shortcuts: { toggleSession: "" } } } }));

    await user.click(within(actionRow("暂停/继续翻译")).getByRole("button", { name: "修改" }));
    fireEvent.keyDown(window, { key: "Delete" });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { shortcuts: { togglePause: "" } } } }));

    await user.click(within(actionRow("显示/隐藏悬浮字幕窗")).getByRole("button", { name: "清除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { shortcuts: { toggleOverlay: "" } } } }));
  });

  it("treats modified Backspace/Delete as a shortcut combination", async () => {
    const user = userEvent.setup();
    renderSection();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("shortcut_status"));
    await user.click(within(actionRow("开始/停止翻译")).getByRole("button", { name: "修改" }));
    fireEvent.keyDown(window, { key: "Delete", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { shortcuts: { toggleSession: "Ctrl+Shift+Delete" } } } }));
  });

  it("validates shortcut conflicts and clears the error when the value changes", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();
    client.setQueryData<Settings>(["settings"], base);
    renderWithProviders(<ShortcutHarness initial={shortcuts} />, { client });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("shortcut_status"));

    await user.click(within(actionRow("显示/隐藏悬浮字幕窗")).getByRole("button", { name: "修改" }));
    fireEvent.keyDown(window, { key: " ", ctrlKey: true, shiftKey: true });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("「显示/隐藏悬浮字幕窗」与「开始/停止翻译」的快捷键冲突");
    expect(patchCalls()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "update-shortcuts" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("shows a loading indicator while reading shortcut status", async () => {
    let resolve!: (value: ShortcutRegistration[]) => void;
    statusImpl = () => new Promise<ShortcutRegistration[]>((res) => { resolve = res; });
    renderSection();
    expect(screen.getByText("正在读取快捷键状态…")).toBeInTheDocument();
    resolve([]);
    await waitFor(() => expect(screen.queryByText("正在读取快捷键状态…")).not.toBeInTheDocument());
  });

  it("shows shortcut status errors with retry and lists only failed registrations", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    const failed: ShortcutRegistration[] = [
      { action: "toggleSession", accelerator: "Ctrl+Shift+Space", registered: false, error: "busy" },
      { action: "toggleOverlay", accelerator: "Ctrl+Shift+H", registered: true, error: null },
      { action: "togglePause", accelerator: "Ctrl+Shift+P", registered: false, error: null },
    ];
    statusImpl = () => { attempts += 1; if (attempts === 1) return Promise.reject({ kind: "storage", message: "状态读取失败" }); return Promise.resolve(failed); };
    renderSection();
    const error = await screen.findByText("读取快捷键状态失败：状态读取失败");
    expect(error).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    const list = await screen.findByRole("list", { name: "未生效的快捷键" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list).toHaveTextContent("Ctrl+Shift+Space 无法注册，可能已被其他程序占用");
    expect(screen.getByText("部分全局快捷键未生效")).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("hides the warning when all registrations succeeded", async () => {
    statusImpl = () => Promise.resolve([{ action: "toggleSession", accelerator: "Ctrl+Shift+Space", registered: true, error: null }]);
    renderSection();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("shortcut_status"));
    await waitFor(() => expect(screen.queryByText("正在读取快捷键状态…")).not.toBeInTheDocument());
    expect(screen.queryByText("部分全局快捷键未生效")).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "未生效的快捷键" })).not.toBeInTheDocument();
  });
});
