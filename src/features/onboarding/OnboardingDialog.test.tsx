import { screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { AudioCaptureTestResult, EngineReadiness, Settings, SpeechModelStatus } from "@/types";
import { OnboardingDialog } from "./OnboardingDialog";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const settings = makeSettings();
const bilingual = makeSettings({ translation: { ...settings.translation, enabled: true } });
const asrReady = { ready: true, code: "asr.model_ready", detail: "模型已就绪" };
const translationReady = { ready: true, code: "translation.ready", detail: "可直接使用" };
const readyReadiness: EngineReadiness = { asr: asrReady, translation: translationReady, issues: [] };
const missingModel = { ready: false, code: "asr.sherpa_missing", detail: "尚未下载 X-ASR 识别模型，请在设置中下载" };
const missingTranslation = { ready: false, code: "translation.deepl_key_missing", detail: "请填写 DeepL API Key" };
const recognized: AudioCaptureTestResult = { text: "This came from my audio source.", detectedLanguage: "en", rms: 0.08, peak: 0.2, threshold: 0.012, voicedMs: 1100, durationMs: 3000 };
const captureButton = () => screen.getByRole("button", { name: "试音 3 秒" });
const finishButton = () => screen.getByRole("button", { name: "开始使用" });
const next = (user: UserEvent) => user.click(screen.getByRole("button", { name: "下一步" }));
const back = (user: UserEvent) => user.click(screen.getByRole("button", { name: "上一步" }));

async function open(overrides: Record<string, unknown> = {}, initial: Settings = settings) {
  let saved = initial;
  invokeMock.mockImplementation(handleInvoke({
    get_settings: () => saved,
    list_audio_devices: [{ id: "dev-1", name: "扬声器", isDefault: true }], list_audio_processes: [], list_speech_models: [],
    secret_status: { asrOpenai: false, translationDeepl: false, translationLlm: false, translationCustom: false, keyringAvailable: true },
    engine_readiness: readyReadiness, test_audio_capture: recognized,
    patch_settings: (args?: Record<string, unknown>) => saved = applySettingsPatch(saved, args?.patch),
    ...overrides,
  }));
  const user = userEvent.setup();
  renderWithProviders(<OnboardingDialog settings={initial} />);
  expect(await screen.findByRole("heading", { name: "欢迎使用 Shio" })).toBeInTheDocument();
  return user;
}

async function tryAudio(user: UserEvent) {
  await waitFor(() => expect(captureButton()).toBeEnabled());
  await user.click(captureButton());
}

beforeEach(() => { invokeMock.mockReset(); });

describe("OnboardingDialog", () => {
  it("requires a downloaded model before testing and offers an inline X-ASR download", async () => {
    let downloaded = false;
    const model: SpeechModelStatus = { id: "x-asr-zh-en", kind: "sherpa", label: "X-ASR-zh-en", dir: "C:/models/x-asr-zh-en", downloaded: false, sizeBytes: 0, active: false };
    const user = await open({
      engine_readiness: () => downloaded ? readyReadiness : { ...readyReadiness, asr: missingModel, issues: [{ ...missingModel, section: "asr" }] },
      list_speech_models: () => [{ ...model, downloaded, active: downloaded }],
      download_speech_model: () => { downloaded = true; return model.dir; },
    });
    await next(user);
    await user.click(screen.getByRole("button", { name: "X-ASR（推荐）" }));
    expect(await screen.findByText("Sherpa 模型未就绪，请下载模型")).toBeInTheDocument();
    expect(captureButton()).toBeDisabled();
    await user.click(await screen.findByRole("button", { name: "下载 X-ASR-zh-en" }));
    await waitFor(() => expect(captureButton()).toBeEnabled());
  });

  it("keeps finish locked on silence and unlocks it only with recognized text from the selected audio source", async () => {
    const capture = vi.fn()
      .mockResolvedValueOnce({ ...recognized, text: "", voicedMs: 0, rms: 0, peak: 0 })
      .mockResolvedValueOnce({ ...recognized, text: "   " })
      .mockResolvedValueOnce(recognized);
    const user = await open({ test_audio_capture: capture });
    await next(user);
    await tryAudio(user);
    expect(await screen.findByText(/没有检测到语音/)).toBeInTheDocument();
    await next(user);
    expect(finishButton()).toBeDisabled();
    await back(user);
    await tryAudio(user);
    expect(await screen.findByText(/没有识别出文字/)).toBeInTheDocument();
    await next(user);
    expect(finishButton()).toBeDisabled();
    await back(user);
    await tryAudio(user);
    expect(await screen.findByText(recognized.text)).toBeInTheDocument();
    await next(user);
    await user.click(finishButton());
    expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true }, translation: { enabled: false } } });
  });

  it.each(["麦克风", "X-ASR（推荐）"])("requires a new audio test after changing to %s", async (option) => {
    const user = await open();
    await next(user);
    await tryAudio(user);
    expect(await screen.findByText(recognized.text)).toBeInTheDocument();
    if (option === "麦克风") await back(user);
    await user.click(screen.getByRole("button", { name: option }));
    await waitFor(() => expect(screen.getByRole("button", { name: "下一步" })).toBeEnabled());
    if (option === "麦克风") await next(user);
    expect(screen.queryByText(recognized.text)).not.toBeInTheDocument();
    await next(user);
    expect(finishButton()).toBeDisabled();
  });

  it("can finish without translation when the configured provider has no API key", async () => {
    const initial = makeSettings({ translation: { ...settings.translation, provider: "deepl" } });
    const user = await open({ engine_readiness: { ...readyReadiness, translation: missingTranslation, issues: [{ ...missingTranslation, section: "translation" }] } }, initial);
    await next(user);
    await user.click(screen.getByRole("button", { name: "双语" }));
    expect(await screen.findByText("DeepL API Key 未配置")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "测试翻译" })).toBeDisabled();
    await tryAudio(user);
    expect(await screen.findByText(recognized.text)).toBeInTheDocument();
    await next(user);
    expect(finishButton()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "继续仅原文" }));
    await waitFor(() => expect(finishButton()).toBeEnabled());
    await user.click(finishButton());
    expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true }, translation: { enabled: false } } });
    expect(invokeMock.mock.calls.some(([command]) => command === "test_translation")).toBe(false);
  });

  it("discloses cloud audio and optional translation separately and limits the translation test to the selected provider", async () => {
    const initial = makeSettings({
      asr: { ...settings.asr, provider: "openai" },
      translation: { ...settings.translation },
    });
    const user = await open({ test_translation: { text: "你好", detectedSource: "en", provider: "google", tokensIn: null, tokensOut: null } }, initial);
    await next(user);
    expect(captureButton()).toHaveAccessibleDescription(/采集的音频.*OpenAI/);
    await user.click(screen.getByRole("button", { name: "双语" }));
    const translate = screen.getByRole("button", { name: "测试翻译" });
    expect(translate).toHaveAccessibleDescription(/Google 翻译.*示例文本.*不发送试音/);
    await waitFor(() => expect(translate).toBeEnabled());
    await user.click(translate);
    expect(await screen.findByText("翻译成功：你好")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("test_translation", expect.objectContaining({
      text: "Hello, how are you?", settings: expect.objectContaining({ translation: expect.objectContaining({ provider: "google", cacheEnabled: false }) }),
    }));
    expect(invokeMock.mock.calls.some(([command]) => command === "test_audio_capture")).toBe(false);
    await tryAudio(user);
    expect(await screen.findByText(recognized.text)).toBeInTheDocument();
    await next(user);
    await user.click(finishButton());
    expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true }, translation: { enabled: true } } });
  });

  it("can choose bilingual from disabled global translation without making the optional request", async () => {
    const initial = makeSettings({ translation: { ...settings.translation, enabled: false } });
    const user = await open({
      engine_readiness: (args?: Record<string, unknown>) => {
        const enabled = (args?.settings as Settings | undefined)?.translation.enabled === true;
        return { ...readyReadiness, translation: enabled ? translationReady : { ready: true, code: "translation.disabled", detail: "翻译已关闭（仅识别）" } };
      },
    }, initial);
    await next(user);
    await user.click(screen.getByRole("button", { name: "双语" }));
    await tryAudio(user);
    expect(await screen.findByText(recognized.text)).toBeInTheDocument();
    await next(user);
    await user.click(finishButton());
    expect(invokeMock).toHaveBeenCalledWith("engine_readiness", expect.objectContaining({ settings: expect.objectContaining({ translation: expect.objectContaining({ enabled: true }) }) }));
    expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true }, translation: { enabled: true } } });
    expect(invokeMock.mock.calls.some(([command]) => command === "test_translation")).toBe(false);
  });

  it("shows capture errors inline and allows retry without treating an error as proof", async () => {
    const user = await open({ test_audio_capture: vi.fn().mockRejectedValueOnce(new Error("device disconnected")).mockResolvedValueOnce(recognized) });
    await next(user);
    await tryAudio(user);
    expect(await screen.findByRole("alert")).toHaveTextContent("试音失败：device disconnected");
    await next(user);
    expect(finishButton()).toBeDisabled();
    await back(user);
    await tryAudio(user);
    expect(await screen.findByText(recognized.text)).toBeInTheDocument();
    await next(user);
    expect(finishButton()).toBeEnabled();
  });

  it("keeps capture locked after a readiness error and recovers after rechecking", async () => {
    const engine = vi.fn().mockRejectedValueOnce(new Error("check unavailable")).mockResolvedValueOnce(readyReadiness);
    const user = await open({ engine_readiness: engine });
    await next(user);
    expect(await screen.findByRole("alert")).toHaveTextContent("检测引擎失败：check unavailable");
    expect(captureButton()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect(captureButton()).toBeEnabled());
  });

  it("starts in bilingual mode when translation is already enabled", async () => {
    const user = await open({}, bilingual);
    await next(user);
    expect(screen.getByRole("button", { name: "双语" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "仅原文" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "测试翻译" })).toBeInTheDocument();
  });

  it("persists subtitle mode changes immediately so the description always matches the translation setting", async () => {
    const user = await open();
    await next(user);
    expect(screen.getByRole("button", { name: "仅原文" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("仅显示识别原文，无需配置翻译服务。之后也可在设置中开启翻译。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "双语" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { translation: { enabled: true } } }));
    expect(await screen.findByText(/可选测试：向 Google 翻译/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "仅原文" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "仅原文" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { translation: { enabled: false } } }));
    expect(screen.getByText("仅显示识别原文，无需配置翻译服务。之后也可在设置中开启翻译。")).toBeInTheDocument();
  });

  it("keeps the chosen subtitle mode when skipping after switching modes", async () => {
    const user = await open({}, bilingual);
    await next(user);
    await user.click(screen.getByRole("button", { name: "仅原文" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { translation: { enabled: false } } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "跳过引导" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "跳过引导" }));
    expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true } } });
  });

  it("lets users explicitly skip without changing translation mode", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "跳过引导" }));
    expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { onboarded: true } } });
  });

  it("shows the platform note on non-Windows systems", async () => {
    const userAgentSpy = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    try { await open(); expect(screen.getByRole("note")).toHaveTextContent(/音频采集仅完整支持 Windows/); }
    finally { userAgentSpy.mockRestore(); }
  });
});
