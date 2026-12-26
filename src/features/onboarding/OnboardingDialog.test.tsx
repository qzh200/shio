import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { OnboardingDialog } from "./OnboardingDialog";
import { engineReadiness, listWhisperModels } from "@/lib/api/providers";
import { listAudioDevices } from "@/lib/api/session";
import {
  clearApiKey,
  getSettings,
  patchSettings,
  resetSettings,
  resetSettingsSection,
  secretStatus,
} from "@/lib/api/settings";
import type {
  AudioDeviceInfo,
  AudioSourceKind,
  EngineReadiness,
  SecretStatus,
  Settings,
  SettingsPatch,
  WhisperModelStatus,
} from "@/types";

vi.mock("@/lib/api/session", () => ({
  listAudioDevices: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({
  getSettings: vi.fn(),
  patchSettings: vi.fn(),
  resetSettings: vi.fn(),
  resetSettingsSection: vi.fn(),
  secretStatus: vi.fn(),
  clearApiKey: vi.fn(),
}));

vi.mock("@/lib/api/providers", () => ({
  engineReadiness: vi.fn(),
  listWhisperModels: vi.fn(),
  downloadWhisperModel: vi.fn(),
  deleteWhisperModel: vi.fn(),
}));

vi.mock("@/lib/api/events", () => ({
  onSettingsChanged: vi.fn(() => Promise.resolve(() => {})),
  onModelDownload: vi.fn(() => Promise.resolve(() => {})),
  onSubtitle: vi.fn(() => Promise.resolve(() => {})),
  onSubtitleInterim: vi.fn(() => Promise.resolve(() => {})),
  onPipelineState: vi.fn(() => Promise.resolve(() => {})),
  onPipelineError: vi.fn(() => Promise.resolve(() => {})),
  onAudioLevel: vi.fn(() => Promise.resolve(() => {})),
  onUpdateProgress: vi.fn(() => Promise.resolve(() => {})),
  onNavigate: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));

const DEVICES: Record<AudioSourceKind, AudioDeviceInfo[]> = {
  loopback: [{ id: "loopback-speakers", name: "扬声器 (Realtek)", isDefault: true }],
  microphone: [
    { id: "mic-array", name: "麦克风阵列", isDefault: true },
    { id: "mic-usb", name: "USB 麦克风", isDefault: false },
  ],
};

const MODELS: WhisperModelStatus[] = [
  {
    id: "base",
    label: "Base · 142 MB",
    path: "~/.shio/models/ggml-base.bin",
    downloaded: true,
    sizeBytes: 142 * 1024 * 1024,
    active: true,
  },
  {
    id: "small",
    label: "Small · 466 MB",
    path: "~/.shio/models/ggml-small.bin",
    downloaded: true,
    sizeBytes: 466 * 1024 * 1024,
    active: false,
  },
];

const READY_READINESS: EngineReadiness = {
  asr: { ready: true, detail: "本地 Whisper 模型已就绪" },
  translation: { ready: true, detail: "Google 翻译可用" },
  issues: [],
};

const NOT_READY_READINESS: EngineReadiness = {
  asr: { ready: false, detail: "未找到模型文件" },
  translation: { ready: true, detail: "Google 翻译可用" },
  issues: ["请先下载语音识别模型"],
};

function buildSettings(): Settings {
  return {
    audio: {
      source: "loopback",
      deviceId: null,
      silenceMs: 450,
      minSpeechMs: 600,
      maxSegmentMs: 6000,
      threshold: 0.012,
    },
    asr: {
      provider: "whisper_local",
      openai: { baseUrl: "https://api.openai.com/v1", apiKey: "", model: "whisper-1" },
      local: { modelPath: "~/.shio/models/ggml-base.bin", downloadSource: "official" },
    },
    translation: {
      provider: "google",
      sourceLanguage: "auto",
      targetLanguage: "zh-CN",
      glossary: "",
      deepl: { apiKey: "", pro: false },
      microsoft: { apiKey: "", region: "" },
      llm: {
        baseUrl: "http://localhost:11434/v1",
        apiKey: "",
        model: "qwen3:4b-instruct-2507-q4_K_M",
      },
      libretranslate: { baseUrl: "https://libretranslate.com", apiKey: "" },
    },
    overlay: {
      opacity: 0.86,
      fontSize: 22,
      showOriginal: true,
      maxLines: 3,
      width: 760,
      height: 260,
      x: 100,
      y: 100,
      clickThrough: false,
      locked: false,
      contrast: "normal",
    },
    general: {
      theme: "system",
      shortcuts: {
        toggleSession: "Ctrl+Shift+Space",
        toggleOverlay: "Ctrl+Shift+H",
        toggleClickThrough: "Ctrl+Shift+L",
        toggleOriginal: "Ctrl+Shift+O",
        togglePause: "Ctrl+Shift+P",
      },
      closeBehavior: "tray",
      launchAtLogin: false,
      onboarded: false,
      trayHintShown: false,
      mainWindowWidth: 980,
      mainWindowHeight: 680,
    },
  };
}

function cloneSettings(value: Settings): Settings {
  return JSON.parse(JSON.stringify(value)) as Settings;
}

let serverSettings = buildSettings();
let secretFlags: SecretStatus = {
  asrOpenai: false,
  translationDeepl: false,
  translationMicrosoft: false,
  translationLlm: false,
  translationLibretranslate: false,
};

function applySecret(field: keyof SecretStatus, key: string | undefined) {
  if (key === undefined) return;
  if (key.trim() !== "") secretFlags[field] = true;
}

function applyPatch(base: Settings, patch: SettingsPatch): Settings {
  const next = cloneSettings(base);
  if (patch.audio) next.audio = { ...next.audio, ...patch.audio };
  if (patch.asr) {
    next.asr.provider = patch.asr.provider ?? next.asr.provider;
    if (patch.asr.openai) {
      applySecret("asrOpenai", patch.asr.openai.apiKey);
      next.asr.openai = { ...next.asr.openai, ...patch.asr.openai, apiKey: "" };
    }
    if (patch.asr.local) next.asr.local = { ...next.asr.local, ...patch.asr.local };
  }
  if (patch.translation) {
    next.translation.provider = patch.translation.provider ?? next.translation.provider;
    next.translation.sourceLanguage =
      patch.translation.sourceLanguage ?? next.translation.sourceLanguage;
    next.translation.targetLanguage =
      patch.translation.targetLanguage ?? next.translation.targetLanguage;
    next.translation.glossary = patch.translation.glossary ?? next.translation.glossary;
    if (patch.translation.deepl) {
      applySecret("translationDeepl", patch.translation.deepl.apiKey);
      next.translation.deepl = { ...next.translation.deepl, ...patch.translation.deepl, apiKey: "" };
    }
    if (patch.translation.microsoft) {
      applySecret("translationMicrosoft", patch.translation.microsoft.apiKey);
      next.translation.microsoft = {
        ...next.translation.microsoft,
        ...patch.translation.microsoft,
        apiKey: "",
      };
    }
    if (patch.translation.llm) {
      applySecret("translationLlm", patch.translation.llm.apiKey);
      next.translation.llm = { ...next.translation.llm, ...patch.translation.llm, apiKey: "" };
    }
    if (patch.translation.libretranslate) {
      applySecret("translationLibretranslate", patch.translation.libretranslate.apiKey);
      next.translation.libretranslate = {
        ...next.translation.libretranslate,
        ...patch.translation.libretranslate,
        apiKey: "",
      };
    }
  }
  if (patch.overlay) next.overlay = { ...next.overlay, ...patch.overlay };
  if (patch.general) {
    const { shortcuts, ...rest } = patch.general;
    next.general = {
      ...next.general,
      ...rest,
      shortcuts: { ...next.general.shortcuts, ...(shortcuts ?? {}) },
    };
  }
  return next;
}

function renderDialog(initialSettings: Settings = buildSettings()) {
  serverSettings = cloneSettings(initialSettings);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(["settings"], cloneSettings(initialSettings));
  const onNavigate = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <OnboardingDialog settings={initialSettings} onNavigate={onNavigate} />
    </QueryClientProvider>,
  );
  return { queryClient, onNavigate };
}

beforeEach(() => {
  serverSettings = buildSettings();
  secretFlags = {
    asrOpenai: false,
    translationDeepl: false,
    translationMicrosoft: false,
    translationLlm: false,
    translationLibretranslate: false,
  };
  vi.mocked(listAudioDevices)
    .mockReset()
    .mockImplementation(async (kind) => DEVICES[kind]);
  vi.mocked(getSettings).mockReset().mockImplementation(async () => cloneSettings(serverSettings));
  vi.mocked(patchSettings).mockReset().mockImplementation(async (patch) => {
    serverSettings = applyPatch(serverSettings, patch);
    return cloneSettings(serverSettings);
  });
  vi.mocked(resetSettings)
    .mockReset()
    .mockImplementation(async () => cloneSettings(buildSettings()));
  vi.mocked(resetSettingsSection)
    .mockReset()
    .mockImplementation(async () => cloneSettings(serverSettings));
  vi.mocked(secretStatus).mockReset().mockImplementation(async () => ({ ...secretFlags }));
  vi.mocked(clearApiKey).mockReset().mockImplementation(async (field) => {
    secretFlags[field] = false;
    return cloneSettings(serverSettings);
  });
  vi.mocked(engineReadiness).mockReset().mockResolvedValue(READY_READINESS);
  vi.mocked(listWhisperModels).mockReset().mockResolvedValue(MODELS.map((model) => ({ ...model })));
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.message).mockReset();
});

test("switching audio source patches settings and refreshes devices", async () => {
  renderDialog();
  const user = userEvent.setup();

  expect(screen.getByRole("dialog", { name: "欢迎使用 Shio" })).toBeInTheDocument();
  const sourceGroup = screen.getByRole("group", { name: "音频来源" });
  await user.click(within(sourceGroup).getByRole("button", { name: "麦克风" }));

  await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(patchSettings).mock.calls[0][0]).toEqual({
    audio: { source: "microphone", deviceId: null },
  });
  expect(patchSettings).not.toHaveBeenCalledWith(expect.objectContaining({ general: expect.anything() }));
  await waitFor(() => expect(listAudioDevices).toHaveBeenCalledWith("microphone"));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("音频来源已切换：麦克风"));
  expect(within(sourceGroup).getByRole("button", { name: "麦克风" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("selecting an input device patches the device id", async () => {
  const { queryClient } = renderDialog();
  const user = userEvent.setup();

  const trigger = screen.getByRole("combobox", { name: "输入设备" });
  await waitFor(() => expect(trigger).toBeEnabled());
  await user.click(trigger);
  await user.click(await screen.findByRole("option", { name: /扬声器/ }));

  await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(patchSettings).mock.calls[0][0]).toEqual({
    audio: { deviceId: "loopback-speakers" },
  });
  await waitFor(() =>
    expect(queryClient.getQueryData<Settings>(["settings"])?.audio.deviceId).toBe(
      "loopback-speakers",
    ),
  );
});

test("engine step offers actionable ASR provider, model selection and OpenAI fields", async () => {
  renderDialog();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "下一步" }));
  expect(await screen.findByRole("dialog", { name: "配置引擎" })).toBeInTheDocument();

  const asrGroup = screen.getByRole("group", { name: "识别后端" });
  expect(within(asrGroup).getByRole("button", { name: "本地 Whisper" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  const smallRow = await screen.findByRole("listitem", { name: "Small · 466 MB" });
  await user.click(within(smallRow).getByRole("button", { name: "设为当前 Small · 466 MB" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      asr: { local: { modelPath: "~/.shio/models/ggml-small.bin" } },
    }),
  );
  await waitFor(() =>
    expect(within(smallRow).getByText("当前使用")).toBeInTheDocument(),
  );

  await user.click(within(asrGroup).getByRole("button", { name: "OpenAI 兼容" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ asr: { provider: "openai" } }),
  );
  expect(await screen.findByLabelText("识别 Base URL")).toBeInTheDocument();
  expect(screen.getByLabelText("识别模型")).toBeInTheDocument();

  const baseUrl = screen.getByLabelText("识别 Base URL");
  await user.clear(baseUrl);
  await user.type(baseUrl, "https://example.test/v1");
  await user.tab();
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      asr: { openai: { baseUrl: "https://example.test/v1" } },
    }),
  );

  const apiKey = screen.getByLabelText("识别 API Key");
  await user.type(apiKey, "sk-onboarding");
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      asr: { openai: { apiKey: "sk-onboarding" } },
    }),
  );
  await waitFor(() => expect(apiKey).toHaveValue(""));
  await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
});

test("engine step configures translation provider and key fields", async () => {
  renderDialog();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "下一步" }));
  const provider = await screen.findByRole("combobox", { name: "翻译服务" });
  expect(provider).toHaveTextContent("Google 翻译");

  await user.click(provider);
  await user.click(await screen.findByRole("option", { name: "DeepL" }));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ translation: { provider: "deepl" } }),
  );

  const keyInput = await screen.findByLabelText("翻译 DeepL API Key");
  await user.type(keyInput, "deepl-key-123");
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({
      translation: { deepl: { apiKey: "deepl-key-123" } },
    }),
  );

  const proSwitch = screen.getByRole("switch", { name: "使用 DeepL Pro" });
  await user.click(proSwitch);
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ translation: { deepl: { pro: true } } }),
  );
});

test("engine readiness step shows status, rechecks and jumps to ASR settings", async () => {
  const { onNavigate, queryClient } = renderDialog();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "下一步" }));
  await waitFor(() => expect(engineReadiness).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("本地 Whisper 模型已就绪")).toBeInTheDocument();
  expect(screen.getByText("Google 翻译可用")).toBeInTheDocument();
  expect(screen.getAllByText("已就绪")).toHaveLength(2);

  await user.click(screen.getByRole("button", { name: "重新检测" }));
  await waitFor(() => expect(engineReadiness).toHaveBeenCalledTimes(2));

  await user.click(screen.getByRole("button", { name: "前往设置：语音识别" }));

  await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("settings", "asr"));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ general: { onboarded: true } }),
  );
  await waitFor(() =>
    expect(queryClient.getQueryData<Settings>(["settings"])?.general.onboarded).toBe(true),
  );
});

test("engine readiness step lists issues and jumps to translation settings", async () => {
  vi.mocked(engineReadiness).mockResolvedValue(NOT_READY_READINESS);
  const { onNavigate } = renderDialog();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "下一步" }));
  expect(await screen.findByText("未找到模型文件")).toBeInTheDocument();
  expect(screen.getByText("未就绪")).toBeInTheDocument();
  expect(screen.getByText("请先下载语音识别模型")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "前往设置：翻译服务" }));

  await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("settings", "translation"));
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ general: { onboarded: true } }),
  );
});

test("finish step lists global shortcuts and completes onboarding", async () => {
  const initial = buildSettings();
  initial.general.shortcuts.togglePause = "";
  const { queryClient } = renderDialog(initial);
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "下一步" }));
  await user.click(screen.getByRole("button", { name: "下一步" }));

  const dialog = screen.getByRole("dialog", { name: "完成设置" });
  expect(within(dialog).getByText("开始/停止翻译")).toBeInTheDocument();
  expect(within(dialog).getByText("暂停/继续翻译")).toBeInTheDocument();
  expect(within(dialog).getByText("Space")).toBeInTheDocument();
  expect(within(dialog).getByText("未绑定")).toBeInTheDocument();
  expect(dialog).toHaveTextContent("可随时在「设置 → 快捷键」中修改");

  await user.click(screen.getByRole("button", { name: "开始使用" }));

  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ general: { onboarded: true } }),
  );
  await waitFor(() =>
    expect(queryClient.getQueryData<Settings>(["settings"])?.general.onboarded).toBe(true),
  );
});

test("skip persists onboarded true and updates the cache", async () => {
  const { queryClient } = renderDialog();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "跳过引导" }));

  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ general: { onboarded: true } }),
  );
  await waitFor(() =>
    expect(queryClient.getQueryData<Settings>(["settings"])?.general.onboarded).toBe(true),
  );
});

test("skip exposes a pending aria-busy state while saving", async () => {
  vi.mocked(patchSettings).mockImplementation(() => new Promise<Settings>(() => undefined));
  renderDialog();
  const user = userEvent.setup();

  const skip = screen.getByRole("button", { name: "跳过引导" });
  await user.click(skip);

  await waitFor(() => expect(skip).toHaveAttribute("aria-busy", "true"));
  expect(skip).toBeDisabled();
  expect(screen.getByRole("button", { name: "下一步" })).toBeDisabled();
  expect(vi.mocked(patchSettings).mock.calls[0][0]).toEqual({
    general: { onboarded: true },
  });
});
