import { screen, waitFor } from "@testing-library/react";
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
      patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch),
      reset_settings_section: settings,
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
    expect(invokeMock).toHaveBeenCalledWith("get_settings");
    expect(invokeMock).toHaveBeenCalledWith("pipeline_state");
  });

  it("renders the audio section with VAD fields and empty device hint", async () => {
    renderWithProviders(<SettingsPage section="audio" />, { pipeline: true });

    expect(await screen.findByRole("heading", { name: "音频" })).toBeInTheDocument();
    expect(screen.getByText("静音结束时长")).toBeInTheDocument();
    expect(screen.getByText("最长分段时长")).toBeInTheDocument();
    expect(await screen.findByText("未检测到可用设备，将使用系统默认设备。")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_audio_devices", { kind: "loopback" });
  });

  it("shows the running notice when the pipeline is active", async () => {
    setupInvoke({ pipeline_state: { running: true, sessionId: 1, phase: "listening", error: null } });
    renderWithProviders(<SettingsPage section="appearance" />, { pipeline: true });

    expect(await screen.findByText(/翻译服务、分段参数与术语表即时生效/)).toBeInTheDocument();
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
});
