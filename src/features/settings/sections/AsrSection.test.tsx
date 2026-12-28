import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import { AsrOpenAiFields } from "@/components/settings/AsrOpenAiFields";
import { AsrProviderFields } from "@/components/settings/AsrProviderFields";
import type { AsrSettings, SecretStatus, Settings, SpeechModelStatus } from "@/types";
import { SETTINGS_QUERY_KEY } from "../useSettings";
import { AsrSection } from "./AsrSection";

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: toastMock }));

const BASE_SETTINGS = makeSettings();
const SECRET_STATUS: SecretStatus = { asrOpenai: false, translationDeepl: false, translationLlm: false, translationCustom: false, keyringAvailable: true };
const WHISPER_TURBO: SpeechModelStatus = { id: "large-v3-turbo", kind: "whisper", label: "Large v3 Turbo · 高精度 · 547 MB", dir: "/models", downloaded: true, sizeBytes: 547_000_000, active: false };
const X_ASR: SpeechModelStatus = { id: "x-asr-zh-en", kind: "sherpa", label: "X-ASR-zh-en · 推荐（中英，带标点）· 168 MB", dir: "/models/sherpa/x-asr-zh-en", downloaded: true, sizeBytes: 168_000_000, active: false };
const TINY_ASR: SpeechModelStatus = { id: "tinyasr-zh", kind: "tinyasr", label: "TinyASR 中文（简体/繁体）· 43 MB", dir: "/models/tinyasr/tinyasr-zh", downloaded: true, sizeBytes: 45_000_000, active: false };
const ALL_MODELS: SpeechModelStatus[] = [WHISPER_TURBO, X_ASR, TINY_ASR];

function asrSettings(asr: Partial<AsrSettings> = {}, extra: Partial<Settings> = {}): Settings {
  return makeSettings({ ...extra, asr: { ...BASE_SETTINGS.asr, ...asr } });
}
const OPENAI_SETTINGS = asrSettings({ provider: "openai", openai: { baseUrl: "https://api.example.com/v1", apiKey: "", model: "whisper-1" } });
const SHERPA_SETTINGS = asrSettings({ provider: "sherpa" });

function setupHandlers(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(BASE_SETTINGS, args?.patch),
    list_speech_models: ALL_MODELS,
    secret_status: SECRET_STATUS,
    test_asr: { text: "你好世界", detectedLanguage: "zh-CN" },
    clear_api_key: BASE_SETTINGS,
    ...overrides,
  }));
}
function renderAsr(settings = BASE_SETTINGS, overrides: Record<string, unknown> = {}) {
  setupHandlers({ patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch), ...overrides });
  const client = createTestQueryClient();
  client.setQueryData(SETTINGS_QUERY_KEY, settings);
  return { ...renderWithProviders(<AsrSection settings={settings} />, { client }), client };
}
const patchCalls = () => invokeMock.mock.calls.filter(([command]) => command === "patch_settings").map(([, args]) => (args as { patch?: unknown } | undefined)?.patch);

beforeEach(() => {
  invokeMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  bus.reset();
});

describe("AsrSection provider and model configuration", () => {
  it("renders whisper local cards, hides advanced params until expanded, and patches them", async () => {
    const user = userEvent.setup();
    renderAsr(asrSettings({}, {}), { list_speech_models: [WHISPER_TURBO, X_ASR] });
    expect(screen.getByRole("button", { name: "本地 Whisper" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "OpenAI 兼容" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Sherpa 本地" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("下次会话生效")).toBeInTheDocument();

    const list = await screen.findByRole("list", { name: "模型列表" });
    expect(within(list).getByRole("listitem", { name: WHISPER_TURBO.label })).toBeInTheDocument();
    expect(within(list).queryByRole("listitem", { name: X_ASR.label })).not.toBeInTheDocument();

    const advanced = screen.getByRole("button", { name: "高级选项" });
    expect(advanced).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("switch", { name: "使用 GPU 加速" })).not.toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "推理线程数" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("当前模型路径")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "国内镜像 hf-mirror" })).not.toBeInTheDocument();

    await user.click(advanced);
    expect(advanced).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("默认构建已启用 Vulkan；无可用 GPU 时自动回退到 CPU 推理。")).toBeInTheDocument();

    const modelPath = screen.getByLabelText("当前模型路径");
    expect(modelPath).toHaveValue("~/.shio/models/ggml-large-v3-turbo-q5_0.bin");
    expect(modelPath).not.toHaveAttribute("readonly");
    fireEvent.focus(modelPath);
    fireEvent.change(modelPath, { target: { value: "/custom/ggml-custom.bin" } });
    fireEvent.keyDown(modelPath, { key: "Enter" });
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { modelPath: "/custom/ggml-custom.bin" } } }));

    const threads = screen.getByRole("spinbutton", { name: "推理线程数" });
    expect(threads).toHaveValue(0);
    fireEvent.focus(threads);
    fireEvent.change(threads, { target: { value: "6" } });
    fireEvent.blur(threads);
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { numThreads: 6 } } }));

    await user.click(screen.getByRole("switch", { name: "使用 GPU 加速" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { useGpu: true } } }));

    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { downloadSource: "mirror" } } }));

    await user.click(screen.getByRole("button", { name: `设为当前 ${WHISPER_TURBO.label}` }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { provider: "whisper_local", local: { modelPath: "/models/ggml-large-v3-turbo-q5_0.bin" } } }));
  });

  it("renders sherpa fields, commits threads and model directory, and selects X-ASR", async () => {
    const user = userEvent.setup();
    renderAsr(SHERPA_SETTINGS, { list_speech_models: [WHISPER_TURBO, X_ASR] });
    expect(screen.getByRole("button", { name: "Sherpa 本地" })).toHaveAttribute("aria-pressed", "true");

    const list = await screen.findByRole("list", { name: "模型列表" });
    expect(within(list).getByRole("listitem", { name: X_ASR.label })).toBeInTheDocument();
    expect(within(list).queryByRole("listitem", { name: WHISPER_TURBO.label })).not.toBeInTheDocument();

    const advanced = screen.getByRole("button", { name: "高级选项" });
    expect(advanced).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("模型目录")).not.toBeInTheDocument();
    await user.click(advanced);

    expect(screen.queryByRole("switch", { name: "使用 GPU 加速" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("模型目录")).toHaveValue("~/.shio/models/sherpa/x-asr-zh-en");
    expect(screen.getByText("本地模型目录；当前模型不可用时下载会自动切换。")).toBeInTheDocument();

    const threads = screen.getByRole("spinbutton", { name: "推理线程数" });
    expect(threads).toHaveValue(8);
    fireEvent.focus(threads);
    fireEvent.change(threads, { target: { value: "12" } });
    fireEvent.blur(threads);
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { sherpa: { numThreads: 12 } } }));

    const dirInput = screen.getByLabelText("模型目录");
    fireEvent.focus(dirInput);
    fireEvent.change(dirInput, { target: { value: "/custom/x-asr-zh-en" } });
    fireEvent.keyDown(dirInput, { key: "Enter" });
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { sherpa: { modelDir: "/custom/x-asr-zh-en" } } }));

    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { sherpa: { downloadSource: "mirror" } } }));

    await user.click(screen.getByRole("button", { name: `设为当前 ${X_ASR.label}` }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { provider: "sherpa", sherpa: { modelDir: "/models/sherpa/x-asr-zh-en" } } }));
  });

  it("renders tinyasr fields, threads and model selection", async () => {
    const user = userEvent.setup();
    renderAsr(asrSettings({ provider: "tinyasr" }), { list_speech_models: ALL_MODELS });
    expect(screen.getByRole("button", { name: "TinyASR 本地" })).toHaveAttribute("aria-pressed", "true");
    const list = await screen.findByRole("list", { name: "模型列表" });
    expect(within(list).getByRole("listitem", { name: TINY_ASR.label })).toBeInTheDocument();
    expect(within(list).queryByRole("listitem", { name: X_ASR.label })).not.toBeInTheDocument();
    const advanced = screen.getByRole("button", { name: "高级选项" });
    await user.click(advanced);
    expect(screen.getByText("TinyASR 每个语言包只识别一种语言；源语言为「自动」时按语音自动识别。")).toBeInTheDocument();
    const threads = screen.getByRole("spinbutton", { name: "推理线程数" });
    expect(threads).toHaveValue(4);
    fireEvent.focus(threads);
    fireEvent.change(threads, { target: { value: "6" } });
    fireEvent.blur(threads);
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { tinyasr: { numThreads: 6 } } }));
    const dirInput = screen.getByLabelText("模型目录");
    expect(dirInput).toHaveValue("~/.shio/models/tinyasr/tinyasr-zh");
    fireEvent.focus(dirInput);
    fireEvent.change(dirInput, { target: { value: "/custom/tinyasr-zh" } });
    fireEvent.keyDown(dirInput, { key: "Enter" });
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { tinyasr: { modelDir: "/custom/tinyasr-zh" } } }));
    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { tinyasr: { downloadSource: "mirror" } } }));
    await user.click(screen.getByRole("button", { name: `设为当前 ${TINY_ASR.label}` }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { provider: "tinyasr", tinyasr: { modelDir: "/models/tinyasr/tinyasr-zh" } } }));
  });

  it("renders openai fields and commits base URL, API key and model", async () => {
    const user = userEvent.setup();
    renderAsr(OPENAI_SETTINGS, { secret_status: { ...SECRET_STATUS, asrOpenai: true } });
    expect(screen.getByRole("button", { name: "OpenAI 兼容" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("已保存")).toBeInTheDocument();

    const baseUrl = screen.getByLabelText("服务地址");
    expect(baseUrl).toHaveValue("https://api.example.com/v1");
    fireEvent.focus(baseUrl);
    fireEvent.change(baseUrl, { target: { value: "https://asr.example.com/v1" } });
    fireEvent.blur(baseUrl);
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { openai: { baseUrl: "https://asr.example.com/v1" } } }));

    const apiKey = screen.getByLabelText("API Key");
    expect(apiKey).toHaveAttribute("type", "password");
    expect(apiKey).toHaveAttribute("placeholder", "sk-…");
    fireEvent.focus(apiKey);
    fireEvent.change(apiKey, { target: { value: "sk-secret" } });
    fireEvent.blur(apiKey);
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { openai: { apiKey: "sk-secret" } } }));

    const model = screen.getByLabelText("模型");
    expect(model).toHaveValue("whisper-1");
    fireEvent.focus(model);
    fireEvent.change(model, { target: { value: "gpt-4o-transcribe" } });
    fireEvent.keyDown(model, { key: "Enter" });
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { openai: { model: "gpt-4o-transcribe" } } }));

    await user.click(screen.getByRole("button", { name: "显示 API Key" }));
    expect(apiKey).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "隐藏 API Key" }));
    expect(apiKey).toHaveAttribute("type", "password");

    await user.click(screen.getByRole("button", { name: "清除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("clear_api_key", { field: "asrOpenai" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已清除 API Key"));
  });

  it("switches providers, patches the provider and clears a previous test result", async () => {
    const user = userEvent.setup();
    renderAsr();
    await user.click(screen.getByRole("button", { name: "本地 Whisper" }));
    expect(patchCalls()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "测试识别" }));
    expect(await screen.findByText("识别结果 · 简体中文")).toBeInTheDocument();
    expect(screen.getByText("你好世界")).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("识别成功：你好世界");

    await user.click(screen.getByRole("button", { name: "OpenAI 兼容" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { provider: "openai" } }));
    expect(screen.queryByText("识别结果 · 简体中文")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sherpa 本地" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { provider: "sherpa" } }));
  });

  it("does not render removed speaker-related controls", async () => {
    renderAsr();
    await screen.findByRole("list", { name: "模型列表" });
    expect(screen.queryByRole("switch", { name: "启用说话人分离" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "启用声纹识别" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "说话人嵌入模型" })).not.toBeInTheDocument();
  });
});

describe("AsrSection test recognition", () => {
  it("shows success results with and without detected language and empty text", async () => {
    const user = userEvent.setup();
    const first = renderAsr(BASE_SETTINGS, { test_asr: { text: "hello", detectedLanguage: null } });
    await user.click(screen.getByRole("button", { name: "测试识别" }));
    expect(await screen.findByText("识别结果")).toBeInTheDocument();
    expect(screen.queryByText(/识别结果 ·/)).not.toBeInTheDocument();
    expect(screen.getByText("hello")).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("识别成功：hello");
    expect(invokeMock).toHaveBeenCalledWith("test_asr", { settings: BASE_SETTINGS });
    first.unmount();

    toastMock.success.mockReset();
    renderAsr(BASE_SETTINGS, { test_asr: { text: "   ", detectedLanguage: "en" } });
    await user.click(screen.getByRole("button", { name: "测试识别" }));
    expect(await screen.findByText("识别结果 · English")).toBeInTheDocument();
    expect(screen.getByText("（未识别到文本）")).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("识别完成，但未识别到文本");
  });

  it("shows busy state while testing and displays failures with a retryable alert", async () => {
    const user = userEvent.setup();
    let rejectTest!: (reason?: unknown) => void;
    const pending = new Promise<never>((_, reject) => { rejectTest = reject; });
    renderAsr(BASE_SETTINGS, { test_asr: () => pending });
    const button = screen.getByRole("button", { name: "测试识别" });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    rejectTest(new Error("音频读取失败"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("测试识别失败：音频读取失败");
    expect(toastMock.error).toHaveBeenCalledWith("测试识别失败：音频读取失败");
    expect(button).toBeEnabled();
  });
});

describe("AsrProviderFields", () => {
  it("renders whisper local cards, handles disabled state and patches advanced params and model path", async () => {
    const user = userEvent.setup();
    setupHandlers();
    const onPatch = vi.fn();
    const disabled = renderWithProviders(<AsrProviderFields idPrefix="guide" value={BASE_SETTINGS.asr} onPatch={onPatch} disabled />);
    expect(await screen.findByRole("button", { name: `设为当前 ${WHISPER_TURBO.label}` })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByRole("switch", { name: "使用 GPU 加速" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "推理线程数" })).toBeDisabled();
    expect(screen.getByLabelText("当前模型路径")).toBeDisabled();
    expect(screen.getByRole("button", { name: "国内镜像 hf-mirror" })).toBeDisabled();
    disabled.unmount();

    renderWithProviders(<AsrProviderFields idPrefix="guide" value={BASE_SETTINGS.asr} onPatch={onPatch} />);
    expect(screen.queryByRole("switch", { name: "使用 GPU 加速" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    const whisperThreads = screen.getByRole("spinbutton", { name: "推理线程数" });
    fireEvent.focus(whisperThreads);
    fireEvent.change(whisperThreads, { target: { value: "4" } });
    fireEvent.blur(whisperThreads);
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ local: { numThreads: 4 } }));
    await user.click(screen.getByRole("switch", { name: "使用 GPU 加速" }));
    expect(onPatch).toHaveBeenCalledWith({ local: { useGpu: true } });
    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    expect(onPatch).toHaveBeenCalledWith({ local: { downloadSource: "mirror" } });
    const modelPath = screen.getByLabelText("当前模型路径");
    fireEvent.focus(modelPath);
    fireEvent.change(modelPath, { target: { value: "/custom/ggml-custom.bin" } });
    fireEvent.keyDown(modelPath, { key: "Enter" });
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ local: { modelPath: "/custom/ggml-custom.bin" } }));
    await user.click(await screen.findByRole("button", { name: `设为当前 ${WHISPER_TURBO.label}` }));
    expect(onPatch).toHaveBeenCalledWith({ provider: "whisper_local", local: { modelPath: "/models/ggml-large-v3-turbo-q5_0.bin" } });
  });

  it("renders sherpa fields, threads slider and model selection with disabled state", async () => {
    const user = userEvent.setup();
    setupHandlers();
    const onPatch = vi.fn();
    const disabled = renderWithProviders(<AsrProviderFields idPrefix="guide" value={SHERPA_SETTINGS.asr} onPatch={onPatch} disabled />);
    expect(await screen.findByRole("button", { name: `设为当前 ${X_ASR.label}` })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByLabelText("模型目录")).toHaveValue("~/.shio/models/sherpa/x-asr-zh-en");
    expect(screen.getByLabelText("模型目录")).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "推理线程数" })).toBeDisabled();
    disabled.unmount();

    renderWithProviders(<AsrProviderFields idPrefix="guide" value={SHERPA_SETTINGS.asr} onPatch={onPatch} />);
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    const threads = screen.getByRole("spinbutton", { name: "推理线程数" });
    fireEvent.focus(threads);
    fireEvent.change(threads, { target: { value: "10" } });
    fireEvent.blur(threads);
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ sherpa: { numThreads: 10 } }));
    await user.click(await screen.findByRole("button", { name: `设为当前 ${X_ASR.label}` }));
    expect(onPatch).toHaveBeenCalledWith({ provider: "sherpa", sherpa: { modelDir: "/models/sherpa/x-asr-zh-en" } });
    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    expect(onPatch).toHaveBeenCalledWith({ sherpa: { downloadSource: "mirror" } });
    const dirInput = screen.getByLabelText("模型目录");
    fireEvent.focus(dirInput);
    fireEvent.change(dirInput, { target: { value: "/custom/x-asr-zh-en" } });
    fireEvent.keyDown(dirInput, { key: "Enter" });
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ sherpa: { modelDir: "/custom/x-asr-zh-en" } }));
  });

  it("renders tinyasr fields through AsrProviderFields with disabled state", async () => {
    const user = userEvent.setup();
    setupHandlers();
    const onPatch = vi.fn();
    const TINY_SETTINGS = asrSettings({ provider: "tinyasr" });
    const disabled = renderWithProviders(<AsrProviderFields idPrefix="guide" value={TINY_SETTINGS.asr} onPatch={onPatch} disabled />);
    expect(await screen.findByRole("button", { name: `设为当前 ${TINY_ASR.label}` })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByRole("spinbutton", { name: "推理线程数" })).toBeDisabled();
    expect(screen.getByLabelText("模型目录")).toBeDisabled();
    disabled.unmount();

    renderWithProviders(<AsrProviderFields idPrefix="guide" value={TINY_SETTINGS.asr} onPatch={onPatch} />);
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    const threads = screen.getByRole("spinbutton", { name: "推理线程数" });
    fireEvent.focus(threads);
    fireEvent.change(threads, { target: { value: "2" } });
    fireEvent.blur(threads);
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ tinyasr: { numThreads: 2 } }));
    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    expect(onPatch).toHaveBeenCalledWith({ tinyasr: { downloadSource: "mirror" } });
  });

  it("renders openai fields through AsrProviderFields with an id prefix", async () => {
    setupHandlers();
    const onPatch = vi.fn();
    renderWithProviders(<AsrProviderFields idPrefix="guide" value={OPENAI_SETTINGS.asr} onPatch={onPatch} />);
    expect(screen.getByLabelText("服务地址")).toHaveValue("https://api.example.com/v1");
    expect(screen.getByLabelText("API Key")).toBeInTheDocument();
    expect(screen.getByLabelText("模型")).toHaveValue("whisper-1");
    fireEvent.focus(screen.getByLabelText("模型"));
    fireEvent.change(screen.getByLabelText("模型"), { target: { value: "whisper-large" } });
    fireEvent.blur(screen.getByLabelText("模型"));
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ openai: { model: "whisper-large" } }));
  });
});

describe("AsrOpenAiFields", () => {
  it("renders prefixed labels, commits fields and supports disabled state", async () => {
    setupHandlers();
    const onCommit = vi.fn();
    const disabled = renderWithProviders(<AsrOpenAiFields idPrefix="onboarding" labelPrefix="识别" value={OPENAI_SETTINGS.asr.openai} disabled onCommit={onCommit} />);
    expect(screen.getByLabelText("识别 服务地址")).toBeDisabled();
    expect(screen.getByLabelText("识别 API Key")).toBeDisabled();
    expect(screen.getByLabelText("识别模型")).toBeDisabled();
    expect(screen.getByRole("button", { name: "显示 识别 API Key" })).toBeDisabled();
    disabled.unmount();

    renderWithProviders(<AsrOpenAiFields idPrefix="onboarding" labelPrefix="识别" value={OPENAI_SETTINGS.asr.openai} onCommit={onCommit} />);
    expect(screen.getByLabelText("识别 服务地址")).toHaveValue("https://api.example.com/v1");
    const baseUrl = screen.getByLabelText("识别 服务地址");
    fireEvent.focus(baseUrl);
    fireEvent.change(baseUrl, { target: { value: "https://new.example.com/v1" } });
    fireEvent.blur(baseUrl);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ baseUrl: "https://new.example.com/v1" }));

    const apiKey = screen.getByLabelText("识别 API Key");
    fireEvent.focus(apiKey);
    fireEvent.change(apiKey, { target: { value: "sk-onboarding" } });
    fireEvent.keyDown(apiKey, { key: "Enter" });
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ apiKey: "sk-onboarding" }));

    const model = screen.getByLabelText("识别模型");
    fireEvent.focus(model);
    fireEvent.change(model, { target: { value: "whisper-2" } });
    fireEvent.blur(model);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith({ model: "whisper-2" }));
  });

  it("shows unconfigured state when no API key is saved and disables clearing", async () => {
    setupHandlers();
    renderWithProviders(<AsrOpenAiFields idPrefix="onboarding" value={OPENAI_SETTINGS.asr.openai} onCommit={vi.fn()} />);
    expect(await screen.findByText("未配置")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清除" })).toBeDisabled();
  });
});
