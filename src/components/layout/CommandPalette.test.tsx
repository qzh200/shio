import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { CommandPalette } from "./CommandPalette";
import { PipelineProvider } from "@/features/live/usePipeline";
import {
  resetOverlayPosition,
  setOverlayClickThrough,
  toggleOverlay,
} from "@/lib/api/overlay";
import { getSettings, saveSettings } from "@/lib/api/settings";
import { getPipelineState, startSession, stopSession } from "@/lib/api/session";
import type { PageKey } from "@/lib/navigation";
import type { PipelineState, Settings } from "@/types";

vi.mock("@/lib/api/events", () => ({
  onSettingsChanged: vi.fn(() => Promise.resolve(vi.fn())),
  onModelDownload: vi.fn(() => Promise.resolve(vi.fn())),
  onSubtitle: vi.fn(() => Promise.resolve(vi.fn())),
  onSubtitleInterim: vi.fn(() => Promise.resolve(vi.fn())),
  onPipelineState: vi.fn(() => Promise.resolve(vi.fn())),
  onPipelineError: vi.fn(() => Promise.resolve(vi.fn())),
  onAudioLevel: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("@/lib/api/session", () => ({
  listAudioDevices: vi.fn(),
  getPipelineState: vi.fn(),
  startSession: vi.fn(),
  stopSession: vi.fn(),
  testAsr: vi.fn(),
  testTranslation: vi.fn(),
  appInfo: vi.fn(),
  openDataDir: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  resetSettings: vi.fn(),
}));

vi.mock("@/lib/api/overlay", () => ({
  showOverlay: vi.fn(),
  hideOverlay: vi.fn(),
  toggleOverlay: vi.fn(),
  showMainWindow: vi.fn(),
  setOverlayClickThrough: vi.fn(),
  resetOverlayPosition: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));

const IDLE_STATE: PipelineState = {
  running: false,
  sessionId: null,
  phase: "idle",
  error: null,
};

const RUNNING_STATE: PipelineState = {
  running: true,
  sessionId: 3,
  phase: "listening",
  error: null,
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
      local: { modelPath: "~/.shio/models/ggml-tiny.bin" },
    },
    translation: {
      provider: "google",
      sourceLanguage: "auto",
      targetLanguage: "zh-CN",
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
      x: 420,
      y: 180,
      clickThrough: false,
      locked: false,
    },
    general: { theme: "system" },
  };
}

let queryClient: QueryClient | undefined;

async function renderPalette(initialSettings: Settings = buildSettings()) {
  const onNavigate = vi.fn<(page: PageKey, section?: string) => void>();
  const onOpenChange = vi.fn();
  vi.mocked(getSettings).mockResolvedValue(initialSettings);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <PipelineProvider>
        <CommandPalette
          open
          onOpenChange={onOpenChange}
          page="live"
          onNavigate={onNavigate}
        />
      </PipelineProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(queryClient?.getQueryData(["settings"])).toBeDefined());
  return { onNavigate, onOpenChange };
}

async function runCommand(user: UserEvent, query: string, optionName: RegExp) {
  const input = screen.getByLabelText("搜索命令");
  await user.clear(input);
  await user.type(input, query);
  const option = await screen.findByRole("option", { name: optionName });
  await user.click(option);
}

beforeEach(() => {
  vi.mocked(getPipelineState).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(startSession).mockReset().mockResolvedValue(RUNNING_STATE);
  vi.mocked(stopSession).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(getSettings).mockReset().mockResolvedValue(buildSettings());
  vi.mocked(saveSettings)
    .mockReset()
    .mockImplementation(async (next) => next);
  vi.mocked(toggleOverlay).mockReset().mockResolvedValue(undefined);
  vi.mocked(setOverlayClickThrough)
    .mockReset()
    .mockImplementation(async (enabled) => {
      const current = buildSettings();
      return { ...current, overlay: { ...current.overlay, clickThrough: enabled } };
    });
  vi.mocked(resetOverlayPosition).mockReset().mockResolvedValue({
    ...buildSettings(),
    overlay: { ...buildSettings().overlay, x: 100, y: 100 },
  });
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.message).mockReset();
});

afterEach(() => {
  queryClient?.clear();
  queryClient = undefined;
});

test("microphone command saves audio source with cleared device and updates cache", async () => {
  const settings = buildSettings();
  settings.audio.deviceId = "spk-1";
  await renderPalette(settings);
  const user = userEvent.setup();

  await runCommand(user, "麦克风", /音频来源：麦克风/);

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  const next = vi.mocked(saveSettings).mock.calls[0][0];
  expect(next.audio.source).toBe("microphone");
  expect(next.audio.deviceId).toBeNull();
  expect(queryClient?.getQueryData<Settings>(["settings"])?.audio.source).toBe("microphone");
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("麦克风")),
  );
});

test("audio source command refuses to switch while session is running", async () => {
  vi.mocked(getPipelineState).mockResolvedValue(RUNNING_STATE);
  await renderPalette();
  const user = userEvent.setup();

  await waitFor(() =>
    expect(screen.getByRole("option", { name: /停止翻译会话/ })).toBeInTheDocument(),
  );
  await runCommand(user, "系统声音", /音频来源：系统声音/);

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("会话进行中，请先停止再切换音频来源"),
  );
  expect(saveSettings).not.toHaveBeenCalled();
});

test("click-through command uses returned settings and updates cache", async () => {
  await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "点击穿透", /切换点击穿透/);

  await waitFor(() => expect(setOverlayClickThrough).toHaveBeenCalledWith(true));
  await waitFor(() =>
    expect(queryClient?.getQueryData<Settings>(["settings"])?.overlay.clickThrough).toBe(true),
  );
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已开启点击穿透"));
});

test("lock command toggles overlay locked through saveSettings", async () => {
  await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "锁定悬浮窗", /锁定悬浮窗位置/);

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].overlay.locked).toBe(true);
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已锁定悬浮窗位置"));
});

test("lock command offers unlock label when overlay is already locked", async () => {
  const settings = buildSettings();
  settings.overlay.locked = true;
  await renderPalette(settings);
  const user = userEvent.setup();

  await runCommand(user, "解锁悬浮窗", /解锁悬浮窗位置/);

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].overlay.locked).toBe(false);
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已解锁悬浮窗位置"));
});

test("reset overlay position command caches returned settings", async () => {
  await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "重置悬浮窗位置", /重置悬浮窗位置/);

  await waitFor(() => expect(resetOverlayPosition).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(queryClient?.getQueryData<Settings>(["settings"])?.overlay.x).toBe(100),
  );
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("悬浮窗位置已重置"));
});

test("settings jump commands navigate to their sections", async () => {
  const { onNavigate } = await renderPalette();
  const user = userEvent.setup();
  const jumps: ReadonlyArray<[string, RegExp, string]> = [
    ["打开音频设置", /打开音频设置/, "audio"],
    ["打开语音识别设置", /打开语音识别设置/, "asr"],
    ["打开翻译服务设置", /打开翻译服务设置/, "translation"],
    ["打开悬浮窗设置", /打开悬浮窗设置/, "overlay"],
    ["打开通用设置", /打开通用设置/, "general"],
  ];

  for (let index = 0; index < jumps.length; index += 1) {
    const [query, optionName, section] = jumps[index];
    await runCommand(user, query, optionName);
    await waitFor(() => expect(onNavigate).toHaveBeenLastCalledWith("settings", section));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledTimes(index + 1));
    // 等上一条命令执行完毕释放 busy 标志。
    await act(async () => {
      await Promise.resolve();
    });
  }
  expect(onNavigate).toHaveBeenCalledTimes(jumps.length);
});
