import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { OnboardingDialog } from "./OnboardingDialog";
import { engineReadiness } from "@/lib/api/providers";
import { listAudioDevices } from "@/lib/api/session";
import { saveSettings } from "@/lib/api/settings";
import type {
  AudioDeviceInfo,
  AudioSourceKind,
  EngineReadiness,
  Settings,
} from "@/types";

vi.mock("@/lib/api/session", () => ({
  listAudioDevices: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  resetSettings: vi.fn(),
}));

vi.mock("@/lib/api/providers", () => ({
  engineReadiness: vi.fn(),
  listWhisperModels: vi.fn(),
  downloadWhisperModel: vi.fn(),
  deleteWhisperModel: vi.fn(),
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

function renderDialog(initialSettings: Settings = buildSettings()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(["settings"], initialSettings);
  const onNavigate = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <OnboardingDialog settings={initialSettings} onNavigate={onNavigate} />
    </QueryClientProvider>,
  );
  return { queryClient, onNavigate };
}

beforeEach(() => {
  vi.mocked(listAudioDevices)
    .mockReset()
    .mockImplementation(async (kind) => DEVICES[kind]);
  vi.mocked(saveSettings)
    .mockReset()
    .mockImplementation(async (next) => next);
  vi.mocked(engineReadiness).mockReset().mockResolvedValue(READY_READINESS);
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.message).mockReset();
});

test("switching audio source saves settings and updates the cache", async () => {
  const { queryClient } = renderDialog();
  const user = userEvent.setup();

  expect(screen.getByRole("dialog", { name: "欢迎使用 Shio" })).toBeInTheDocument();
  const sourceGroup = screen.getByRole("group", { name: "音频来源" });
  await user.click(within(sourceGroup).getByRole("button", { name: "麦克风" }));

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.audio.source).toBe("microphone");
  expect(next.audio.deviceId).toBeNull();
  expect(next.general.onboarded).toBe(false);
  expect(queryClient.getQueryData<Settings>(["settings"])?.audio.source).toBe("microphone");
  await waitFor(() => expect(listAudioDevices).toHaveBeenCalledWith("microphone"));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith("音频来源已切换：麦克风"),
  );
});

test("selecting an input device saves the device id", async () => {
  const { queryClient } = renderDialog();
  const user = userEvent.setup();

  const trigger = screen.getByRole("combobox", { name: "输入设备" });
  await waitFor(() => expect(trigger).toBeEnabled());
  await user.click(trigger);
  await user.click(await screen.findByRole("option", { name: /扬声器/ }));

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].audio.deviceId).toBe(
    "loopback-speakers",
  );
  expect(queryClient.getQueryData<Settings>(["settings"])?.audio.deviceId).toBe(
    "loopback-speakers",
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
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.general.onboarded).toBe(true);
  expect(queryClient.getQueryData<Settings>(["settings"])?.general.onboarded).toBe(true);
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
  expect(saveSettings).toHaveBeenCalledTimes(1);
  expect(vi.mocked(saveSettings).mock.calls[0][0].general.onboarded).toBe(true);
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
  expect(dialog).toHaveTextContent("可随时在「设置 → 通用」中修改");

  await user.click(screen.getByRole("button", { name: "开始使用" }));

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].general.onboarded).toBe(true);
  expect(queryClient.getQueryData<Settings>(["settings"])?.general.onboarded).toBe(true);
});

test("skip persists onboarded true and updates the cache", async () => {
  const { queryClient } = renderDialog();
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "跳过引导" }));

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].general.onboarded).toBe(true);
  expect(queryClient.getQueryData<Settings>(["settings"])?.general.onboarded).toBe(true);
});

test("skip exposes a pending aria-busy state while saving", async () => {
  vi.mocked(saveSettings).mockImplementation(
    () => new Promise<Settings>(() => undefined),
  );
  renderDialog();
  const user = userEvent.setup();

  const skip = screen.getByRole("button", { name: "跳过引导" });
  await user.click(skip);

  await waitFor(() => expect(skip).toHaveAttribute("aria-busy", "true"));
  expect(skip).toBeDisabled();
  expect(screen.getByRole("button", { name: "下一步" })).toBeDisabled();
  expect(vi.mocked(saveSettings).mock.calls[0][0].general.onboarded).toBe(true);
});
