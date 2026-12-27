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
const SECRET_STATUS: SecretStatus = {
  asrOpenai: false, translationDeepl: false, translationMicrosoft: false, translationLlm: false, translationLibretranslate: false,
  translationBaidu: false, translationYoudao: false, translationTencent: false, translationAzure: false, translationVolcengine: false,
  translationCustom: false, keyringAvailable: true,
};
const WHISPER_MODELS: SpeechModelStatus[] = [
  { id: "base", kind: "whisper", label: "Whisper Base", dir: "/models/whisper/base", downloaded: true, sizeBytes: 150_000_000, active: true },
  { id: "medium", kind: "whisper", label: "Whisper Medium", dir: "/models/whisper/medium/", downloaded: true, sizeBytes: 500_000_000, active: false },
  { id: "small", kind: "whisper", label: "Whisper Small", dir: "/models/whisper/small", downloaded: false, sizeBytes: 0, active: false },
  { id: "custom-bin", kind: "whisper", label: "自定义模型", dir: "/models/custom.bin", downloaded: true, sizeBytes: 2048, active: false },
  { id: "custom-folder", kind: "whisper", label: "自定义目录模型", dir: "/models/custom-folder", downloaded: true, sizeBytes: 1024, active: false },
];
const SHERPA_MODELS: SpeechModelStatus[] = [
  { id: "zipformer", kind: "sherpa_streaming", label: "Zipformer 流式", dir: "/models/sherpa/zipformer", downloaded: true, sizeBytes: 100_000_000, active: true },
  { id: "sensevoice", kind: "sherpa_streaming", label: "SenseVoice 流式", dir: "/models/sherpa/sensevoice", downloaded: true, sizeBytes: 200_000_000, active: false },
  { id: "sense-voice", kind: "sherpa_offline", label: "SenseVoice 离线", dir: "/models/sherpa/sense-voice", downloaded: true, sizeBytes: 228_000_000, active: false },
];
const SPEAKER_MODELS: SpeechModelStatus[] = [
  { id: "3dspeaker-embedding", kind: "speaker_embedding", label: "3D-Speaker 声纹", dir: "/models/speaker/3dspeaker", downloaded: true, sizeBytes: 25_000_000, active: true },
  { id: "campplus", kind: "speaker_embedding", label: "CAM++ 声纹", dir: "/models/speaker/campplus", downloaded: false, sizeBytes: 0, active: false },
  { id: "ecapa", kind: "speaker_embedding", label: "ECAPA 声纹", dir: "/models/speaker/ecapa", downloaded: true, sizeBytes: 10_000_000, active: false },
];
const ALL_MODELS = [...WHISPER_MODELS, ...SHERPA_MODELS, ...SPEAKER_MODELS];

function asrSettings(asr: Partial<AsrSettings> = {}, extra: Partial<Settings> = {}): Settings {
  const diarization = { ...BASE_SETTINGS.asr.diarization, ...(asr.diarization ?? {}) };
  return makeSettings({ ...extra, asr: { ...BASE_SETTINGS.asr, ...asr, diarization } });
}
const OPENAI_SETTINGS = asrSettings({ provider: "openai", openai: { baseUrl: "https://api.example.com/v1", apiKey: "", model: "whisper-1" } });
const SHERPA_SETTINGS = asrSettings({ provider: "sherpa" });
function diarizationSettings(provider: AsrSettings["provider"], diarization: Partial<AsrSettings["diarization"]> = {}): Settings {
  return asrSettings({ provider, diarization: { ...BASE_SETTINGS.asr.diarization, enabled: true, ...diarization } });
}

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
  it("renders whisper local fields, patches GPU and changes models and download source", async () => {
    const user = userEvent.setup();
    renderAsr();
    expect(screen.getByRole("button", { name: "本地 Whisper" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "OpenAI 兼容" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Sherpa 本地" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("下次会话生效")).toBeInTheDocument();
    expect(screen.getByText("默认构建已启用 Vulkan；无可用 GPU 时自动回退到 CPU 推理。")).toBeInTheDocument();

    const modelPath = screen.getByLabelText("当前模型路径");
    expect(modelPath).toHaveValue("~/.shio/models/ggml-base.bin");
    expect(modelPath).toHaveAttribute("readonly");

    const threads = screen.getByRole("spinbutton", { name: "推理线程数" });
    expect(threads).toHaveValue(0);
    fireEvent.focus(threads);
    fireEvent.change(threads, { target: { value: "6" } });
    fireEvent.blur(threads);
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { numThreads: 6 } } }));

    await user.click(screen.getByRole("switch", { name: "使用 GPU 加速" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { useGpu: true } } }));

    expect(screen.getByRole("list", { name: "本地 Whisper 模型列表" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "自定义模型列表" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "流式识别（旧版） 模型列表" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "说话人分离 模型列表" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("listitem", { name: "自定义模型" })).getByText("自定义")).toBeInTheDocument();
    expect(within(screen.getByRole("listitem", { name: "Whisper Base" })).getByText("当前使用")).toBeInTheDocument();
    expect(within(screen.getByRole("listitem", { name: "Whisper Small" })).getByText("尚未下载")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "设为当前 Whisper Medium" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { modelPath: "/models/whisper/medium/ggml-medium-q5_0.bin" } } }));
    await user.click(screen.getByRole("button", { name: "设为当前 自定义模型" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { modelPath: "/models/custom.bin" } } }));
    await user.click(screen.getByRole("button", { name: "设为当前 自定义目录模型" }));
    expect(patchCalls()).not.toContainEqual({ asr: { local: { modelPath: "/models/custom-folder" } } });

    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { downloadSource: "mirror" } } }));
  });

  it("renders sherpa fields, commits threads and selects a sherpa model", async () => {
    const user = userEvent.setup();
    renderAsr(SHERPA_SETTINGS);
    expect(screen.getByRole("button", { name: "Sherpa 本地" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("模型目录")).toHaveValue("~/.shio/models/sherpa/sense-voice");
    expect(screen.getByText("Sherpa-ONNX 模型：推荐实时 SenseVoice；Zipformer 流式为旧版。当前模型不可用时下载会自动切换。")).toBeInTheDocument();
    expect(await screen.findByRole("list", { name: "实时识别（推荐） 模型列表" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "流式识别（旧版） 模型列表" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "本地 Whisper 模型列表" })).not.toBeInTheDocument();

    const threads = screen.getByRole("spinbutton", { name: "推理线程数" });
    expect(threads).toHaveValue(8);
    fireEvent.focus(threads);
    fireEvent.change(threads, { target: { value: "12" } });
    fireEvent.blur(threads);
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { sherpa: { numThreads: 12 } } }));

    await user.click(screen.getByRole("button", { name: "设为当前 SenseVoice 流式" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { sherpa: { modelDir: "/models/sherpa/sensevoice" } } }));
    await user.click(screen.getByRole("button", { name: "设为当前 SenseVoice 离线" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { sherpa: { modelDir: "/models/sherpa/sense-voice" } } }));
    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { sherpa: { downloadSource: "mirror" } } }));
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

describe("AsrSection diarization", () => {
  it("toggles diarization and shows the model selector, sliders, voiceprint and speaker model manager", async () => {
    const user = userEvent.setup();
    const first = renderAsr();
    await user.click(screen.getByRole("switch", { name: "启用说话人分离" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { diarization: { enabled: true } } }));
    first.unmount();

    renderAsr(diarizationSettings("openai"));
    const select = await screen.findByRole("combobox", { name: "说话人嵌入模型" });
    expect(select).toHaveTextContent("3D-Speaker 声纹");
    await user.click(select);
    expect(await screen.findByRole("option", { name: "CAM++ 声纹（未下载）" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "CAM++ 声纹（未下载）" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { diarization: { embeddingModelId: "campplus" } } }));

    const maxSpeakers = screen.getByRole("spinbutton", { name: "最大说话人数" });
    fireEvent.focus(maxSpeakers);
    fireEvent.change(maxSpeakers, { target: { value: "6" } });
    fireEvent.blur(maxSpeakers);
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { diarization: { maxSpeakers: 6 } } }));

    const threshold = screen.getByRole("spinbutton", { name: "说话人聚类阈值" });
    fireEvent.focus(threshold);
    fireEvent.change(threshold, { target: { value: "0.7" } });
    fireEvent.blur(threshold);
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { diarization: { threshold: 0.7 } } }));

    await user.click(screen.getByRole("switch", { name: "启用声纹识别" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { diarization: { voiceprintEnabled: true } } }));

    expect(screen.getByRole("list", { name: "说话人分离 模型列表" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "设为当前 ECAPA 声纹" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { diarization: { embeddingModelId: "ecapa" } } }));

    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ asr: { local: { downloadSource: "mirror" } } }));
  });

  it("shows an unknown current embedding model as a disabled option", async () => {
    const user = userEvent.setup();
    renderAsr(diarizationSettings("openai", { embeddingModelId: "legacy-embedding" }));
    await user.click(await screen.findByRole("combobox", { name: "说话人嵌入模型" }));
    const legacy = await screen.findByRole("option", { name: "legacy-embedding" });
    expect(legacy).toHaveAttribute("aria-disabled", "true");
  });

  it("shows loading, then an error with retry for the speech model list", async () => {
    const user = userEvent.setup();
    let resolveModels!: (value: SpeechModelStatus[]) => void;
    const pending = new Promise<SpeechModelStatus[]>((resolve) => { resolveModels = resolve; });
    const first = renderAsr(diarizationSettings("openai"), { list_speech_models: () => pending });
    expect(screen.getByText("正在读取模型列表…")).toBeInTheDocument();
    resolveModels(SPEAKER_MODELS);
    expect(await screen.findByRole("combobox", { name: "说话人嵌入模型" })).toBeInTheDocument();
    first.unmount();

    let attempts = 0;
    renderAsr(diarizationSettings("openai"), {
      list_speech_models: () => { attempts += 1; if (attempts === 1) return Promise.reject(new Error("磁盘错误")); return ALL_MODELS; },
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("读取模型列表失败：磁盘错误");
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("combobox", { name: "说话人嵌入模型" })).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it("hides the download source inside the speaker model manager when using whisper local", async () => {
    renderAsr(diarizationSettings("whisper_local"));
    const speakerList = await screen.findByRole("list", { name: "说话人分离 模型列表" });
    const modelManager = speakerList.parentElement?.parentElement;
    expect(modelManager).not.toBeNull();
    expect(within(modelManager as HTMLElement).queryByText("模型下载源")).not.toBeInTheDocument();
    expect(within(modelManager as HTMLElement).queryByRole("button", { name: "官方 HuggingFace" })).not.toBeInTheDocument();
  });
});

describe("AsrProviderFields", () => {
  it("renders whisper local fields, handles disabled state and patches GPU, source and model path", async () => {
    const user = userEvent.setup();
    setupHandlers();
    const onPatch = vi.fn();
    const disabled = renderWithProviders(<AsrProviderFields idPrefix="guide" value={BASE_SETTINGS.asr} onPatch={onPatch} disabled />);
    expect(screen.getByLabelText("当前模型路径")).toHaveAttribute("readonly");
    expect(screen.getByRole("switch", { name: "使用 GPU 加速" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "推理线程数" })).toBeDisabled();
    expect(await screen.findByRole("button", { name: "下载 Whisper Small" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "设为当前 Whisper Medium" })).toBeDisabled();
    disabled.unmount();

    renderWithProviders(<AsrProviderFields idPrefix="guide" value={BASE_SETTINGS.asr} onPatch={onPatch} />);
    const whisperThreads = screen.getByRole("spinbutton", { name: "推理线程数" });
    fireEvent.focus(whisperThreads);
    fireEvent.change(whisperThreads, { target: { value: "4" } });
    fireEvent.blur(whisperThreads);
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ local: { numThreads: 4 } }));
    await user.click(screen.getByRole("switch", { name: "使用 GPU 加速" }));
    expect(onPatch).toHaveBeenCalledWith({ local: { useGpu: true } });
    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    expect(onPatch).toHaveBeenCalledWith({ local: { downloadSource: "mirror" } });
    await user.click(await screen.findByRole("button", { name: "设为当前 Whisper Medium" }));
    expect(onPatch).toHaveBeenCalledWith({ local: { modelPath: "/models/whisper/medium/ggml-medium-q5_0.bin" } });
    await user.click(screen.getByRole("button", { name: "设为当前 自定义模型" }));
    expect(onPatch).toHaveBeenCalledWith({ local: { modelPath: "/models/custom.bin" } });
    onPatch.mockClear();
    await user.click(screen.getByRole("button", { name: "设为当前 自定义目录模型" }));
    expect(onPatch).not.toHaveBeenCalled();
  });

  it("renders sherpa fields, threads slider and model selection with disabled state", async () => {
    const user = userEvent.setup();
    setupHandlers();
    const onPatch = vi.fn();
    const disabled = renderWithProviders(<AsrProviderFields idPrefix="guide" value={SHERPA_SETTINGS.asr} onPatch={onPatch} disabled />);
    expect(screen.getByLabelText("模型目录")).toHaveValue("~/.shio/models/sherpa/sense-voice");
    expect(screen.getByRole("spinbutton", { name: "推理线程数" })).toBeDisabled();
    expect(await screen.findByRole("button", { name: "设为当前 SenseVoice 流式" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "设为当前 SenseVoice 离线" })).toBeDisabled();
    disabled.unmount();

    renderWithProviders(<AsrProviderFields idPrefix="guide" value={SHERPA_SETTINGS.asr} onPatch={onPatch} />);
    const threads = screen.getByRole("spinbutton", { name: "推理线程数" });
    fireEvent.focus(threads);
    fireEvent.change(threads, { target: { value: "10" } });
    fireEvent.blur(threads);
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ sherpa: { numThreads: 10 } }));
    await user.click(await screen.findByRole("button", { name: "设为当前 SenseVoice 流式" }));
    expect(onPatch).toHaveBeenCalledWith({ sherpa: { modelDir: "/models/sherpa/sensevoice" } });
    await user.click(screen.getByRole("button", { name: "设为当前 SenseVoice 离线" }));
    expect(onPatch).toHaveBeenCalledWith({ sherpa: { modelDir: "/models/sherpa/sense-voice" } });
    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    expect(onPatch).toHaveBeenCalledWith({ sherpa: { downloadSource: "mirror" } });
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
