import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import { OnboardingDialog } from "./OnboardingDialog";

const invokeMock = vi.hoisted(() => vi.fn());
// vi.hoisted 在静态 import 之前执行，只能用动态 import 复用测试辅助模块。
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);

const settings = makeSettings({ general: { ...makeSettings().general, onboarded: false } });

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(
    handleInvoke({
      get_settings: settings,
      pipeline_state: IDLE_PIPELINE_STATE,
      list_audio_devices: [{ id: "dev-1", name: "扬声器", isDefault: true }],
      list_audio_processes: [],
      engine_readiness: {
        asr: { ready: true, detail: "Whisper 模型已就绪" },
        translation: { ready: true, detail: "Google 可用" },
        issues: [],
      },
      patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch),
      ...overrides,
    }),
  );
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  setupInvoke();
});

describe("OnboardingDialog", () => {
  it("walks through audio, engine and shortcut steps and completes onboarding", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OnboardingDialog settings={settings} onNavigate={vi.fn()} />);

    expect(await screen.findByText("欢迎使用 Shio")).toBeInTheDocument();
    expect(screen.getByText("选择音频来源，Shio 会实时捕获声音并生成双语字幕。")).toBeInTheDocument();
    expect(await screen.findByText("输入设备")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(await screen.findByText("配置引擎")).toBeInTheDocument();
    expect(await screen.findByText("一切就绪，可以开始翻译了。")).toBeInTheDocument();
    expect(screen.getByText("Whisper 模型已就绪")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(await screen.findByText("完成设置")).toBeInTheDocument();
    expect(screen.getByText("开始/停止翻译")).toBeInTheDocument();
    expect(screen.getAllByText("Ctrl").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Space").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "开始使用" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true } } }));
  });

  it("skips onboarding and persists onboarded true", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OnboardingDialog settings={settings} onNavigate={vi.fn()} />);
    await screen.findByText("欢迎使用 Shio");

    await user.click(screen.getByRole("button", { name: "跳过引导" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true } } }));
  });

  it("switches audio source through patch_settings", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OnboardingDialog settings={settings} onNavigate={vi.fn()} />);
    await screen.findByText("欢迎使用 Shio");

    await user.click(screen.getByRole("button", { name: "麦克风" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { source: "microphone", deviceId: null } } }),
    );
    expect(await screen.findByText("输入设备")).toBeInTheDocument();
  });

  it("lists readiness issues and jumps to the translation settings section", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    setupInvoke({
      engine_readiness: {
        asr: { ready: true, detail: "Whisper 模型已就绪" },
        translation: { ready: false, detail: "未配置 API Key" },
        issues: ["翻译服务未就绪"],
      },
    });
    renderWithProviders(<OnboardingDialog settings={settings} onNavigate={onNavigate} />);
    await screen.findByText("欢迎使用 Shio");
    await user.click(screen.getByRole("button", { name: "下一步" }));

    expect(await screen.findByText("翻译服务未就绪")).toBeInTheDocument();
    expect(screen.getByText("未配置 API Key")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "前往设置：翻译服务" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true } } }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("settings", "translation"));
  });
});
