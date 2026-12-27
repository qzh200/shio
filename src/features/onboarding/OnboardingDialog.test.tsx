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
const readyReadiness = {
  asr: { ready: true, detail: "Whisper 模型已就绪" },
  translation: { ready: true, detail: "Google 可用" },
  issues: [],
};

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(
    handleInvoke({
      get_settings: settings,
      pipeline_state: IDLE_PIPELINE_STATE,
      list_audio_devices: [{ id: "dev-1", name: "扬声器", isDefault: true }],
      list_audio_processes: [],
      list_speech_models: [],
      test_asr: { text: "hello", detectedLanguage: "en" },
      test_translation: { text: "你好", detectedSource: "en", provider: "google", tokensIn: null, tokensOut: null },
      engine_readiness: readyReadiness,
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
  it("walks through audio, engine and completion steps and completes onboarding", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OnboardingDialog settings={settings} />);

    expect(await screen.findByText("欢迎使用 Shio")).toBeInTheDocument();
    expect(screen.getByText("选择音频来源，Shio 会实时捕获声音并生成双语字幕。")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "步骤 1 / 3" })).toBeInTheDocument();
    expect(await screen.findByText("输入设备")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(await screen.findByText("配置引擎")).toBeInTheDocument();
    expect(await screen.findByText("一切就绪，可以开始翻译了。")).toBeInTheDocument();
    expect(screen.getByText("Whisper 模型已就绪")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(await screen.findByText("完成设置")).toBeInTheDocument();
    expect(screen.getByText("随时按 ? 查看快捷键")).toBeInTheDocument();
    expect(screen.queryByText("开始/停止翻译")).not.toBeInTheDocument();
    expect(screen.queryByText("Ctrl")).not.toBeInTheDocument();

    const finish = screen.getByRole("button", { name: "开始使用" });
    await waitFor(() => expect(finish).toBeEnabled());
    await user.click(finish);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true } } }));
  });

  it("skips onboarding and persists onboarded true", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OnboardingDialog settings={settings} />);
    await screen.findByText("欢迎使用 Shio");

    await user.click(screen.getByRole("button", { name: "跳过引导" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true } } }));
  });

  it("switches audio source through patch_settings", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OnboardingDialog settings={settings} />);
    await screen.findByText("欢迎使用 Shio");

    await user.click(screen.getByRole("button", { name: "麦克风" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { source: "microphone" } } }),
    );
    expect(await screen.findByText("输入设备")).toBeInTheDocument();
  });

  it("lists readiness issues inline without a settings shortcut", async () => {
    const user = userEvent.setup();
    setupInvoke({
      engine_readiness: {
        asr: { ready: true, detail: "Whisper 模型已就绪" },
        translation: { ready: false, detail: "未配置 API Key" },
        issues: [{ section: "translation", code: "translation.deepl_key_missing", detail: "未配置 API Key" }],
      },
    });
    renderWithProviders(<OnboardingDialog settings={settings} />);
    await screen.findByText("欢迎使用 Shio");
    await user.click(screen.getByRole("button", { name: "下一步" }));

    expect(await screen.findByText("DeepL API Key 未配置")).toBeInTheDocument();
    expect(screen.getByText("未配置 API Key")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /前往设置/ })).not.toBeInTheDocument();
  });

  it("shows inline model management and patches the selected whisper model path", async () => {
    const user = userEvent.setup();
    setupInvoke({
      list_speech_models: [
        { id: "small", kind: "whisper", label: "Whisper Small", dir: "C:/models/small", downloaded: true, sizeBytes: 1024, active: false },
      ],
    });
    renderWithProviders(<OnboardingDialog settings={settings} />);
    await screen.findByText("欢迎使用 Shio");
    await user.click(screen.getByRole("button", { name: "下一步" }));

    expect(await screen.findByText("Whisper Small")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "设为当前 Whisper Small" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { asr: { local: { modelPath: "C:/models/small/ggml-small.bin" } } } }));
  });

  it("runs inline recognition and translation tests and hides recheck until needed", async () => {
    const user = userEvent.setup();
    renderWithProviders(<OnboardingDialog settings={settings} />);
    await screen.findByText("欢迎使用 Shio");
    await user.click(screen.getByRole("button", { name: "下一步" }));

    expect(await screen.findByText("一切就绪，可以开始翻译了。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重新检测" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "测试识别" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("test_asr"));
    await user.click(screen.getByRole("button", { name: "测试翻译" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("test_translation", { text: "Hello, how are you?" }));
  });

  it("disables finishing when readiness issues remain", async () => {
    const user = userEvent.setup();
    setupInvoke({
      engine_readiness: {
        asr: { ready: true, detail: "Whisper 模型已就绪" },
        translation: { ready: false, detail: "未配置 API Key" },
        issues: [{ section: "translation", code: "translation.deepl_key_missing", detail: "未配置 API Key" }],
      },
    });
    renderWithProviders(<OnboardingDialog settings={settings} />);
    await screen.findByText("欢迎使用 Shio");
    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(await screen.findByText("DeepL API Key 未配置")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "下一步" }));

    expect(await screen.findByTestId("onboarding-blocking-hint")).toHaveTextContent("仍有未解决的配置问题，请返回上一步修复，或点击「跳过引导」。");
    expect(screen.getByRole("button", { name: "开始使用" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "跳过引导" })).toBeEnabled();
  });

  it("blocks finishing while readiness is still loading", async () => {
    const user = userEvent.setup();
    let resolveReadiness!: (value: unknown) => void;
    setupInvoke({ engine_readiness: () => new Promise<unknown>((resolve) => { resolveReadiness = resolve; }) });
    renderWithProviders(<OnboardingDialog settings={settings} />);
    await screen.findByText("欢迎使用 Shio");
    await user.click(screen.getByRole("button", { name: "下一步" }));
    await user.click(screen.getByRole("button", { name: "下一步" }));

    expect(await screen.findByText("正在检查配置…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开始使用" })).toBeDisabled();

    resolveReadiness(readyReadiness);
    await waitFor(() => expect(screen.getByRole("button", { name: "开始使用" })).toBeEnabled());
  });

  it("blocks finishing on readiness error and recovers after retry", async () => {
    const user = userEvent.setup();
    const readiness = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(readyReadiness);
    setupInvoke({ engine_readiness: readiness });
    renderWithProviders(<OnboardingDialog settings={settings} />);
    await screen.findByText("欢迎使用 Shio");
    await user.click(screen.getByRole("button", { name: "下一步" }));

    expect(await screen.findByText("检测引擎失败：boom")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新检测" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "下一步" }));

    expect(await screen.findByText("配置检查失败，无法完成引导")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开始使用" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "开始使用" })).toBeEnabled());
    expect(screen.queryByText("配置检查失败，无法完成引导")).not.toBeInTheDocument();
  });

  it("shows the Windows-only audio note on non-Windows platforms", async () => {
    const userAgentSpy = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    try {
      renderWithProviders(<OnboardingDialog settings={settings} />);
      expect(await screen.findByText("当前版本音频采集仅完整支持 Windows；Linux 为尽力实现，macOS 暂不支持。")).toBeInTheDocument();
    } finally {
      userAgentSpy.mockRestore();
    }
  });
});
