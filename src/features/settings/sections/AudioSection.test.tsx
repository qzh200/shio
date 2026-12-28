import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { AudioCaptureTestResult, AudioSettings } from "@/types";
import { AudioSection, type AudioSectionProps } from "./AudioSection";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));

const SETTINGS = makeSettings();
const BASE_AUDIO = SETTINGS.audio;
const DEVICES: Record<string, Array<{ id: string; name: string; isDefault: boolean }>> = {
  loopback: [
    { id: "spk", name: "扬声器", isDefault: true },
    { id: "hd", name: "耳机", isDefault: false },
  ],
  microphone: [{ id: "mic", name: "麦克风", isDefault: false }],
};
const PROCESSES = [
  { pid: 1, name: "app-a", active: true },
  { pid: 2, name: "app-b", active: true },
  { pid: 3, name: "app-c", active: false },
];
const CAPTURE_RESULT: AudioCaptureTestResult = { text: "你好世界", detectedLanguage: "zh-CN", rms: 0.05, peak: 0.2, threshold: 0.01, voicedMs: 1200, durationMs: 3000 };

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: SETTINGS,
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(SETTINGS, args?.patch),
    list_audio_devices: (args?: Record<string, unknown>) => DEVICES[String(args?.kind)] ?? [],
    list_audio_processes: PROCESSES,
    test_audio_capture: CAPTURE_RESULT,
    ...overrides,
  }));
}

function renderSection(audioOverrides: Partial<AudioSettings> = {}, running = false, props: Pick<AudioSectionProps, "keepAudio"> = {}) {
  const value = { ...BASE_AUDIO, ...audioOverrides };
  return renderWithProviders(<AudioSection value={value} running={running} {...props} />);
}

const ORIGINAL_UA = navigator.userAgent;
beforeEach(() => {
  invokeMock.mockReset();
  setupInvoke();
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
});
afterEach(() => {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: ORIGINAL_UA });
});

describe("AudioSection", () => {
  it("keeps all segmentation fields available for streaming providers and the full silence range", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AudioSection value={{ ...BASE_AUDIO, silenceMs: 2500 }} />);
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByRole("slider", { name: "最短语音时长" })).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "语音检测阈值" })).toHaveValue(-38);
    expect(screen.getByText("音量低于该阈值视为静音；环境噪声较大时可适当调高。")).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "静音结束时长" })).toHaveAttribute("aria-valuemax", "3000");
  });

  it("shows auto segmentation for every provider and patches it", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    const toggle = screen.getByRole("switch", { name: "自动分段" });
    expect(toggle).toBeChecked();
    expect(screen.getByText("按句末标点与累计文本长度自动判断是否分段；分段结果直接输出，不再合并；开启后不受最长分段时长限制；非流式模型在整段识别后按同一规则拆分。")).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "最长分段时长" })).toBeDisabled();
    expect(screen.getByText("自动分段开启时由标点与文本长度自动判断，不受最长分段时长限制。")).toBeInTheDocument();
    await user.click(toggle);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { autoSegment: false } } }));
    expect(screen.getByText("分段参数对非流式模型即时生效、对流式模型在下次会话生效；音源、降噪、录音与自动重连设置在下次会话生效。")).toBeInTheDocument();
  });

  it("disables original-quality recording until session audio is kept and the source supports it", async () => {
    const user = userEvent.setup();
    const first = renderSection();
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByRole("switch", { name: "原始质量录音" })).toBeDisabled();
    expect(screen.getByText("需先在「数据与隐私」开启「保留会话音频」。")).toBeInTheDocument();
    first.unmount();

    const mix = renderSection({ source: "mix" }, false, { keepAudio: true });
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByRole("switch", { name: "原始质量录音" })).toBeDisabled();
    expect(screen.getByText("混音模式按 16 kHz 混合，不支持原始质量录音。")).toBeInTheDocument();
    mix.unmount();

    renderSection({}, false, { keepAudio: true });
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    const toggle = screen.getByRole("switch", { name: "原始质量录音" });
    expect(toggle).toBeEnabled();
    await user.click(toggle);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { recordOriginalQuality: true } } }));
  });
  it("switches the audio source, patches settings, and clears previous capture feedback", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "试音 3 秒" }));
    expect(await screen.findByText(/试音结果/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "麦克风" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { source: "microphone" } } }));
    expect(screen.queryByText(/试音结果/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "系统声音" }));
    expect(invokeMock.mock.calls.filter(([command]) => command === "patch_settings")).toHaveLength(1);
  });

  it("clears a previous capture failure when switching the audio source", async () => {
    const user = userEvent.setup();
    setupInvoke({ test_audio_capture: () => { throw { message: "采集失败" }; } });
    renderSection();
    await user.click(screen.getByRole("button", { name: "试音 3 秒" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("试音失败：采集失败");
    await user.click(screen.getByRole("button", { name: "指定应用" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { source: "process" } } }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders loopback device selection and patches the chosen device", async () => {
    const user = userEvent.setup();
    renderSection();
    const select = screen.getByRole("combobox", { name: "输入设备" });
    await waitFor(() => expect(select).toBeEnabled());
    expect(invokeMock).toHaveBeenCalledWith("list_audio_devices", { kind: "loopback" });
    await user.click(select);
    expect(await screen.findByRole("option", { name: "扬声器（默认）" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "耳机" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { deviceId: "hd" } } }));
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.queryByRole("switch", { name: "回声消除" })).not.toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "麦克风增益" })).not.toBeInTheDocument();
  });

  it("renders microphone device selection and patches the chosen device", async () => {
    const user = userEvent.setup();
    renderSection({ source: "microphone" });
    const select = screen.getByRole("combobox", { name: "输入设备" });
    await waitFor(() => expect(select).toBeEnabled());
    expect(invokeMock).toHaveBeenCalledWith("list_audio_devices", { kind: "microphone" });
    await user.click(select);
    await user.click(await screen.findByRole("option", { name: "麦克风" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { deviceId: "mic" } } }));
  });

  it("renders mix mode controls, echo cancellation, and commits mic gain", async () => {
    const user = userEvent.setup();
    renderSection({ source: "mix", deviceId: null, micDeviceId: null, micGain: 1, echoCancel: false });
    const loopbackSelect = screen.getByRole("combobox", { name: "系统声音设备" });
    const micSelect = screen.getByRole("combobox", { name: "麦克风设备" });
    await waitFor(() => expect(loopbackSelect).toBeEnabled());
    await waitFor(() => expect(micSelect).toBeEnabled());

    await user.click(loopbackSelect);
    await user.click(await screen.findByRole("option", { name: "扬声器（默认）" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { deviceId: "spk" } } }));

    await user.click(micSelect);
    await user.click(await screen.findByRole("option", { name: "麦克风" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { micDeviceId: "mic" } } }));

    await user.click(screen.getByRole("button", { name: "高级选项" }));
    const echoCancel = screen.getByRole("switch", { name: "回声消除" });
    await user.click(echoCancel);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { echoCancel: true } } }));

    const gain = screen.getByRole("spinbutton", { name: "麦克风增益" });
    await user.clear(gain);
    await user.type(gain, "1.5{Enter}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { micGain: 1.5 } } }));
  });

  it("renders process mode controls and patches process and exclude selections", async () => {
    const user = userEvent.setup();
    renderSection({ source: "process", processNames: ["app-a"], excludeProcesses: ["app-b"] });
    const group = screen.getByRole("group", { name: "目标应用" });
    expect(await within(group).findByRole("button", { name: "app-c" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消排除 app-b" })).toBeInTheDocument();

    await user.click(within(group).getByRole("button", { name: "app-c" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { processNames: ["app-a", "app-c"] } } }));

    await user.click(screen.getByRole("button", { name: "移除 app-a" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { processNames: [] } } }));

    await user.click(screen.getByRole("button", { name: "取消排除 app-b" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { excludeProcesses: [] } } }));

    const excludeSelect = screen.getByRole("combobox", { name: "添加排除应用" });
    await user.click(excludeSelect);
    expect(screen.queryByRole("option", { name: "app-b" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: "app-a" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { excludeProcesses: ["app-b", "app-a"] } } }));
  });

  it("toggles audio processing and advanced switches", async () => {
    const user = userEvent.setup();
    renderSection({}, false, { keepAudio: true });
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    await user.click(screen.getByRole("switch", { name: "噪声抑制" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { noiseSuppression: false } } }));
    await user.click(screen.getByRole("switch", { name: "自动增益" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { autoGain: false } } }));
    await user.click(screen.getByRole("switch", { name: "原始质量录音" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { recordOriginalQuality: true } } }));
    await user.click(screen.getByRole("switch", { name: "检测到语音自动开始" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { autoStartOnVoice: true } } }));
    await user.click(screen.getByRole("switch", { name: "自动重连" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { autoReconnect: false } } }));
  });

  it("commits queue capacity and VAD slider inputs", async () => {
    const user = userEvent.setup();
    renderSection({ autoSegment: false });
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByRole("spinbutton", { name: "最长分段时长" })).toHaveValue(10000);
    const commit = async (label: string, value: string, patch: Record<string, unknown>) => {
      const input = screen.getByRole("spinbutton", { name: label });
      await user.clear(input);
      await user.type(input, `${value}{Enter}`);
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: patch } }));
    };
    await commit("静音结束时长", "600", { silenceMs: 600 });
    await commit("最短语音时长", "800", { minSpeechMs: 800 });
    await commit("最长分段时长", "7000", { maxSegmentMs: 7000 });
    await commit("语音检测阈值", "-38", { threshold: 0.01259 });
  });

  it("hides advanced audio controls until expanded and shows mix-only controls in mix mode", async () => {
    const user = userEvent.setup();
    const first = renderSection();
    expect(screen.queryByRole("switch", { name: "噪声抑制" })).not.toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "静音结束时长" })).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "高级选项" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("switch", { name: "噪声抑制" })).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "静音结束时长" })).toHaveValue(150);
    expect(screen.queryByRole("switch", { name: "回声消除" })).not.toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "麦克风增益" })).not.toBeInTheDocument();
    first.unmount();

    renderSection({ source: "mix" });
    await user.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByRole("switch", { name: "回声消除" })).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "麦克风增益" })).toHaveValue(1);
  });

  it("shows pending and success capture feedback with detected language", async () => {
    const pending = deferred<AudioCaptureTestResult>();
    setupInvoke({ test_audio_capture: () => pending.promise });
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "试音 3 秒" }));
    expect(screen.getByRole("status")).toHaveTextContent("正在采集并识别…");
    expect(screen.getByRole("button", { name: "试音 3 秒" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "试音 3 秒" })).toHaveAttribute("aria-busy", "true");
    await act(async () => {
      pending.resolve(CAPTURE_RESULT);
    });
    expect(await screen.findByText("试音结果 · 简体中文")).toBeInTheDocument();
    expect(screen.getByText("电平 -26 dBFS · 阈值 -40 dBFS · 峰值 -14 dBFS")).toBeInTheDocument();
    expect(screen.getByText("有效语音 1200 ms / 共 3000 ms")).toBeInTheDocument();
    expect(screen.getByText("你好世界")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "试音 3 秒" })).toBeEnabled();
    expect(screen.getByText("使用当前音频来源与识别配置采集 3 秒语音。")).toBeInTheDocument();
  });

  it("shows capture feedback without a detected language and handles empty text", async () => {
    setupInvoke({ test_audio_capture: { text: "   ", detectedLanguage: null, rms: 0.1234, peak: 0.5, threshold: 0.0123, voicedMs: 0, durationMs: 100 } });
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "试音 3 秒" }));
    expect(await screen.findByText("试音结果")).toBeInTheDocument();
    expect(screen.queryByText(/试音结果 ·/)).not.toBeInTheDocument();
    expect(screen.getByText("电平 -18 dBFS · 阈值 -38 dBFS · 峰值 -6 dBFS")).toBeInTheDocument();
    expect(screen.getByText("未识别到语音")).toBeInTheDocument();
  });

  it("shows capture failure in an alert and can retry successfully", async () => {
    let attempts = 0;
    setupInvoke({
      test_audio_capture: () => {
        attempts += 1;
        if (attempts === 1) throw { message: "麦克风被占用" };
        return CAPTURE_RESULT;
      },
    });
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "试音 3 秒" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("试音失败：麦克风被占用");
    expect(screen.getByRole("button", { name: "试音 3 秒" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "试音 3 秒" }));
    expect(await screen.findByText(/试音结果/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("disables capture while a session is running", async () => {
    renderSection({}, true);
    expect(screen.getByRole("button", { name: "试音 3 秒" })).toBeDisabled();
    expect(screen.getByText("会话进行中无法试音")).toBeInTheDocument();
    expect(screen.queryByText("正在采集并识别…")).not.toBeInTheDocument();
  });

  it("shows the platform notice only for non-Windows user agents", async () => {
    const original = navigator.userAgent;
    try {
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
      const windows = renderSection();
      expect(screen.queryByText(/仅完整支持 Windows/)).not.toBeInTheDocument();
      windows.unmount();
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (X11; Linux x86_64)" });
      renderSection();
      expect(screen.getByText(/仅完整支持 Windows/)).toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: original });
    }
  });
});
