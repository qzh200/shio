import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { ProxySettings } from "@/types";
import { NetworkSection } from "./NetworkSection";

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: toastMock }));

const BASE_SETTINGS = makeSettings();
const patchCalls = () => invokeMock.mock.calls.filter(([command]) => command === "patch_settings").map(([, args]) => (args as { patch?: unknown } | undefined)?.patch);

function renderNetwork(value: ProxySettings, overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(BASE_SETTINGS, args?.patch),
    ...overrides,
  }));
  return renderWithProviders(<NetworkSection value={value} />);
}

beforeEach(() => {
  invokeMock.mockReset();
  toastMock.error.mockReset();
  bus.reset();
});

describe("NetworkSection", () => {
  it("renders auto mode hints and switches modes through patch_settings", async () => {
    const user = userEvent.setup();
    renderNetwork({ mode: "auto", url: "" });
    expect(screen.getByText("自动使用系统代理设置。")).toBeInTheDocument();
    expect(screen.queryByLabelText("代理地址")).not.toBeInTheDocument();
    const auto = screen.getByRole("button", { name: "自动识别" });
    expect(auto).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "自定义代理" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "关闭代理" })).toHaveAttribute("aria-pressed", "false");

    await user.click(auto);
    expect(patchCalls()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "自定义代理" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ proxy: { mode: "custom" } }));
    await user.click(screen.getByRole("button", { name: "关闭代理" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ proxy: { mode: "off" } }));
  });

  it("renders custom mode with the proxy URL field and commits on blur and Enter", async () => {
    renderNetwork({ mode: "custom", url: "http://127.0.0.1:7890" });
    expect(screen.getByText("通过指定代理访问网络。")).toBeInTheDocument();
    expect(screen.getByText(/支持 HTTP、HTTPS 与 SOCKS5/)).toBeInTheDocument();
    const input = screen.getByLabelText("代理地址");
    expect(input).toHaveValue("http://127.0.0.1:7890");
    expect(input).toHaveAttribute("placeholder", "http://127.0.0.1:7890");

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "socks5://127.0.0.1:1080" } });
    fireEvent.blur(input);
    await waitFor(() => expect(patchCalls()).toContainEqual({ proxy: { url: "socks5://127.0.0.1:1080" } }));

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "http://proxy.local:8080" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(patchCalls()).toContainEqual({ proxy: { url: "http://proxy.local:8080" } }));
  });

  it("reverts the proxy URL with Escape without patching", async () => {
    renderNetwork({ mode: "custom", url: "http://127.0.0.1:7890" });
    const input = screen.getByLabelText("代理地址");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "http://changed:9999" } });
    expect(input).toHaveValue("http://changed:9999");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue("http://127.0.0.1:7890");
    fireEvent.blur(input);
    expect(patchCalls()).toEqual([]);
  });

  it("renders off mode without the URL field and shows the shared note", () => {
    renderNetwork({ mode: "off", url: "http://127.0.0.1:7890" });
    expect(screen.getByText("不使用代理，直接连接。")).toBeInTheDocument();
    expect(screen.queryByLabelText("代理地址")).not.toBeInTheDocument();
    expect(screen.getByText("适用于翻译、语音识别、模型下载与更新；会话进行中修改将在下次开始会话时生效。")).toBeInTheDocument();
  });

  it("reports patch failures with a toast and keeps the field editable", async () => {
    const user = userEvent.setup();
    renderNetwork({ mode: "auto", url: "" }, { patch_settings: () => Promise.reject(new Error("磁盘已满")) });
    await user.click(screen.getByRole("button", { name: "自定义代理" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("保存设置失败：磁盘已满"));
    expect(screen.getByRole("button", { name: "自定义代理" })).toBeEnabled();
  });
});
