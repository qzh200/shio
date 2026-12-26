import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { CommandPalette } from "./CommandPalette";
import { PipelineProvider } from "@/features/live/usePipeline";
import {
  resetOverlayPosition,
  setOverlayClickThrough,
  setOverlayPreset,
  toggleOverlay,
  toggleOverlayShowOriginal,
} from "@/lib/api/overlay";
import { checkUpdate, exportDiagnostics } from "@/lib/api/app";
import { getSettings, patchSettings } from "@/lib/api/settings";
import {
  getPipelineState,
  openDataDir,
  pauseSession,
  resumeSession,
  startSession,
  stopSession,
} from "@/lib/api/session";
import type { PageKey } from "@/lib/navigation";
import type { PipelineState, Settings, SettingsPatch } from "@/types";

vi.mock("@/lib/api/events", () => ({
  onNavigate: vi.fn(() => Promise.resolve(vi.fn())),
  onSettingsChanged: vi.fn(() => Promise.resolve(vi.fn())),
  onModelDownload: vi.fn(() => Promise.resolve(vi.fn())),
  onSubtitle: vi.fn(() => Promise.resolve(vi.fn())),
  onSubtitleInterim: vi.fn(() => Promise.resolve(vi.fn())),
  onPipelineState: vi.fn(() => Promise.resolve(vi.fn())),
  onPipelineError: vi.fn(() => Promise.resolve(vi.fn())),
  onAudioLevel: vi.fn(() => Promise.resolve(vi.fn())),
  onUpdateProgress: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("@/lib/api/session", () => ({
  listAudioDevices: vi.fn(),
  getPipelineState: vi.fn(),
  startSession: vi.fn(),
  stopSession: vi.fn(),
  pauseSession: vi.fn(),
  resumeSession: vi.fn(),
  testAsr: vi.fn(),
  testTranslation: vi.fn(),
  appInfo: vi.fn(),
  openDataDir: vi.fn(),
}));

vi.mock("@/lib/api/settings", () => ({
  getSettings: vi.fn(),
  patchSettings: vi.fn(),
  resetSettings: vi.fn(),
  resetSettingsSection: vi.fn(),
  secretStatus: vi.fn(),
  clearApiKey: vi.fn(),
}));

vi.mock("@/lib/api/app", () => ({
  shortcutStatus: vi.fn(),
  checkUpdate: vi.fn(),
  installUpdate: vi.fn(),
  exportDiagnostics: vi.fn(),
  dataStats: vi.fn(),
  openLogsDir: vi.fn(),
  UPDATE_INFO_QUERY_KEY: ["update-info"],
}));

vi.mock("@/lib/api/overlay", () => ({
  showOverlay: vi.fn(),
  hideOverlay: vi.fn(),
  toggleOverlay: vi.fn(),
  showMainWindow: vi.fn(),
  setOverlayClickThrough: vi.fn(),
  resetOverlayPosition: vi.fn(),
  setOverlayPreset: vi.fn(),
  toggleOverlayShowOriginal: vi.fn(),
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

const PAUSED_STATE: PipelineState = {
  running: true,
  sessionId: 3,
  phase: "paused",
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
      local: { modelPath: "~/.shio/models/ggml-tiny.bin", downloadSource: "official" },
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
      x: 420,
      y: 180,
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
      onboarded: true,
      trayHintShown: false,
      mainWindowWidth: 980,
      mainWindowHeight: 680,
    },
  };
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

let queryClient: QueryClient | undefined;

async function renderPalette(initialSettings: Settings = buildSettings()) {
  const onNavigate = vi.fn<(page: PageKey, section?: string) => void>();
  const onOpenChange = vi.fn();
  const onOpenOnboarding = vi.fn();
  const onOpenShortcutHelp = vi.fn();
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
          onOpenOnboarding={onOpenOnboarding}
          onOpenShortcutHelp={onOpenShortcutHelp}
        />
      </PipelineProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(queryClient?.getQueryData(["settings"])).toBeDefined());
  return { onNavigate, onOpenChange, onOpenOnboarding, onOpenShortcutHelp };
}

async function runCommand(user: UserEvent, query: string, optionName: RegExp) {
  const input = screen.getByLabelText("搜索命令");
  await user.clear(input);
  await user.type(input, query);
  const option = await screen.findByRole("option", { name: optionName });
  await user.click(option);
}

beforeEach(() => {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: createMemoryStorage(),
  });
  window.localStorage.removeItem("shio.palette.mru");
  vi.mocked(getPipelineState).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(startSession).mockReset().mockResolvedValue(RUNNING_STATE);
  vi.mocked(stopSession).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(pauseSession).mockReset().mockResolvedValue(PAUSED_STATE);
  vi.mocked(resumeSession).mockReset().mockResolvedValue(RUNNING_STATE);
  vi.mocked(getSettings).mockReset().mockResolvedValue(buildSettings());
  vi.mocked(patchSettings)
    .mockReset()
    .mockImplementation(async (patch: SettingsPatch): Promise<Settings> => {
      const base = buildSettings();
      return {
        ...base,
        audio: { ...base.audio, ...(patch.audio ?? {}) },
        overlay: { ...base.overlay, ...(patch.overlay ?? {}) },
        general: { ...base.general, ...(patch.general ?? {}) } as Settings["general"],
      };
    });
  vi.mocked(checkUpdate).mockReset().mockResolvedValue(null);
  vi.mocked(openDataDir).mockReset().mockResolvedValue(undefined);
  vi.mocked(exportDiagnostics).mockReset().mockResolvedValue(null);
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
  vi.mocked(setOverlayPreset).mockReset().mockImplementation(async (preset) => {
    const current = buildSettings();
    return {
      ...current,
      overlay: {
        ...current.overlay,
        x: preset === "top-center" ? 10 : preset === "bottom-center" ? 20 : 30,
      },
    };
  });
  vi.mocked(toggleOverlayShowOriginal).mockReset().mockImplementation(async () => {
    const current = buildSettings();
    return {
      ...current,
      overlay: { ...current.overlay, showOriginal: !current.overlay.showOriginal },
    };
  });
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.message).mockReset();
});

afterEach(() => {
  queryClient?.clear();
  queryClient = undefined;
  window.localStorage.removeItem("shio.palette.mru");
});

test("microphone command patches audio source with cleared device and updates cache", async () => {
  const settings = buildSettings();
  settings.audio.deviceId = "spk-1";
  await renderPalette(settings);
  const user = userEvent.setup();

  await runCommand(user, "麦克风", /音频来源：麦克风/);

  await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(patchSettings).mock.calls[0][0]).toEqual({
    audio: { source: "microphone", deviceId: null },
  });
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
  expect(patchSettings).not.toHaveBeenCalled();
});

test("click-through command uses returned settings and updates cache", async () => {
  await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "点击穿透", /切换点击穿透/);

  await waitFor(() => expect(setOverlayClickThrough).toHaveBeenCalledWith(true));
  await waitFor(() =>
    expect(queryClient?.getQueryData<Settings>(["settings"])?.overlay.clickThrough).toBe(true),
  );
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      "已开启点击穿透，使用全局快捷键或托盘菜单关闭",
    ),
  );
});

test("lock command toggles overlay locked through patch", async () => {
  await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "锁定悬浮窗", /锁定悬浮窗位置/);

  await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(patchSettings).mock.calls[0][0]).toEqual({ overlay: { locked: true } });
  expect(queryClient?.getQueryData<Settings>(["settings"])?.overlay.locked).toBe(true);
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已锁定悬浮窗位置"));
});

test("lock command offers unlock label when overlay is already locked", async () => {
  const settings = buildSettings();
  settings.overlay.locked = true;
  await renderPalette(settings);
  const user = userEvent.setup();

  await runCommand(user, "解锁悬浮窗", /解锁悬浮窗位置/);

  await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(patchSettings).mock.calls[0][0]).toEqual({ overlay: { locked: false } });
  expect(queryClient?.getQueryData<Settings>(["settings"])?.overlay.locked).toBe(false);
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
    ["打开外观与行为设置", /打开外观与行为设置/, "appearance"],
    ["打开快捷键设置", /打开快捷键设置/, "shortcuts"],
    ["打开数据与关于设置", /打开数据与关于设置/, "about"],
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

test("pause command pauses a running session", async () => {
  vi.mocked(getPipelineState).mockResolvedValue(RUNNING_STATE);
  await renderPalette();
  const user = userEvent.setup();

  await waitFor(() =>
    expect(screen.getByRole("option", { name: /暂停翻译/ })).toBeInTheDocument(),
  );
  await runCommand(user, "暂停翻译", /暂停翻译/);

  await waitFor(() => expect(pauseSession).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已暂停翻译"));
});

test("resume command continues a paused session", async () => {
  vi.mocked(getPipelineState).mockResolvedValue(PAUSED_STATE);
  await renderPalette();
  const user = userEvent.setup();

  await waitFor(() =>
    expect(screen.getByRole("option", { name: /继续翻译/ })).toBeInTheDocument(),
  );
  await runCommand(user, "继续翻译", /继续翻译/);

  await waitFor(() => expect(resumeSession).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已继续翻译"));
});

test("pause command is absent while idle", async () => {
  await renderPalette();

  expect(screen.queryByRole("option", { name: /暂停翻译/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: /继续翻译/ })).not.toBeInTheDocument();
});

test("toggle original command uses returned settings and reflects new state", async () => {
  await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "隐藏原文", /隐藏原文/);

  await waitFor(() => expect(toggleOverlayShowOriginal).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(queryClient?.getQueryData<Settings>(["settings"])?.overlay.showOriginal).toBe(false),
  );
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已隐藏原文"));
  await waitFor(() =>
    expect(screen.getByRole("option", { name: /显示原文/ })).toBeInTheDocument(),
  );
});

test("overlay preset commands apply presets and update cache", async () => {
  await renderPalette();
  const user = userEvent.setup();
  const presets: ReadonlyArray<
    [string, RegExp, "top-center" | "bottom-center" | "top-right", number]
  > = [
    ["顶部居中", /悬浮窗位置：顶部居中/, "top-center", 10],
    ["底部居中", /悬浮窗位置：底部居中/, "bottom-center", 20],
    ["右上角", /悬浮窗位置：右上角/, "top-right", 30],
  ];

  for (const [label, optionName, preset, x] of presets) {
    await runCommand(user, label, optionName);
    await waitFor(() => expect(setOverlayPreset).toHaveBeenLastCalledWith(preset));
    await waitFor(() =>
      expect(queryClient?.getQueryData<Settings>(["settings"])?.overlay.x).toBe(x),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith(`悬浮窗位置已调整为${label}`),
    );
    await act(async () => {
      await Promise.resolve();
    });
  }
  expect(setOverlayPreset).toHaveBeenCalledTimes(3);
});

test("reopen onboarding command calls the AppShell callback", async () => {
  const { onOpenOnboarding } = await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "重新打开使用引导", /重新打开使用引导/);

  await waitFor(() => expect(onOpenOnboarding).toHaveBeenCalledTimes(1));
});

test("view shortcuts command opens the shortcut help dialog", async () => {
  const { onOpenShortcutHelp } = await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "查看快捷键", /查看快捷键/);

  await waitFor(() => expect(onOpenShortcutHelp).toHaveBeenCalledTimes(1));
});

test("corrupt MRU storage is ignored", async () => {
  window.localStorage.setItem("shio.palette.mru", "{not-json");

  await renderPalette();

  expect(screen.queryByText("最近使用")).not.toBeInTheDocument();
  expect(screen.getByRole("option", { name: /前往 实时翻译/ })).toBeInTheDocument();
});

test("MRU shows recent commands first in stored order and caps at five", async () => {
  window.localStorage.setItem(
    "shio.palette.mru",
    JSON.stringify([
      "theme-dark",
      "overlay-reset-position",
      "theme-dark",
      "shortcuts-help",
      "nav-history",
      "onboarding-reopen",
      "theme-light",
    ]),
  );

  await renderPalette();

  expect(screen.getByText("最近使用")).toBeInTheDocument();
  const options = await screen.findAllByRole("option");
  const labels = options.map((option) => option.textContent ?? "");
  expect(labels[0]).toContain("主题：深色");
  expect(labels[1]).toContain("重置悬浮窗位置");
  expect(labels[2]).toContain("查看快捷键");
  expect(labels[3]).toContain("前往 历史记录");
  expect(labels[4]).toContain("重新打开使用引导");
  expect(labels[5]).toContain("前往 实时翻译");
});

test("searching hides the recent group and filters normally", async () => {
  window.localStorage.setItem("shio.palette.mru", JSON.stringify(["overlay-reset-position"]));
  await renderPalette();
  const user = userEvent.setup();

  expect(screen.getByText("最近使用")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索命令"), "主题");

  expect(screen.queryByText("最近使用")).not.toBeInTheDocument();
  expect(screen.getByRole("option", { name: /主题：深色/ })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: /重置悬浮窗位置/ })).not.toBeInTheDocument();

  const input = screen.getByLabelText("搜索命令");
  await user.clear(input);
  expect(screen.getByText("最近使用")).toBeInTheDocument();

  await user.type(input, "zzzz");
  expect(screen.getByText("没有匹配的命令")).toBeInTheDocument();
  expect(screen.queryByText("最近使用")).not.toBeInTheDocument();
});

test("executing a command records MRU and restores it on reopen", async () => {
  await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "浅色", /主题：浅色/);
  await waitFor(() =>
    expect(patchSettings).toHaveBeenCalledWith({ general: { theme: "light" } }),
  );
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("外观已切换：浅色"));
  expect(JSON.parse(window.localStorage.getItem("shio.palette.mru") ?? "[]")).toEqual([
    "theme-light",
  ]);
  await act(async () => {
    await Promise.resolve();
  });

  cleanup();
  queryClient?.clear();
  queryClient = undefined;

  await renderPalette();
  expect(screen.getByText("最近使用")).toBeInTheDocument();
  const options = await screen.findAllByRole("option");
  expect(options[0]).toHaveTextContent("主题：浅色");
});

test("check update command reports latest, available, and failure", async () => {
  await renderPalette();
  const user = userEvent.setup();

  vi.mocked(checkUpdate).mockResolvedValueOnce(null);
  await runCommand(user, "检查更新", /检查更新/);
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已是最新版本"));
  await act(async () => {
    await Promise.resolve();
  });

  vi.mocked(checkUpdate).mockResolvedValueOnce({
    version: "0.3.0",
    currentVersion: "0.2.0",
    date: null,
    body: null,
  });
  await runCommand(user, "检查更新", /检查更新/);
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("发现新版本 v0.3.0"));
  await act(async () => {
    await Promise.resolve();
  });

  vi.mocked(checkUpdate).mockRejectedValueOnce(new Error("network down"));
  await runCommand(user, "检查更新", /检查更新/);
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("检查更新失败")),
  );
});

test("open data dir command opens directory and reports failure", async () => {
  await renderPalette();
  const user = userEvent.setup();

  await runCommand(user, "打开数据目录", /打开数据目录/);
  await waitFor(() => expect(openDataDir).toHaveBeenCalledTimes(1));
  await act(async () => {
    await Promise.resolve();
  });

  vi.mocked(openDataDir).mockRejectedValueOnce(new Error("denied"));
  await runCommand(user, "打开数据目录", /打开数据目录/);
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("打开数据目录失败")),
  );
});

test("export diagnostics command reports path, cancel, and failure", async () => {
  await renderPalette();
  const user = userEvent.setup();

  vi.mocked(exportDiagnostics).mockResolvedValueOnce("C:\\Shio\\diagnostics.json");
  await runCommand(user, "导出诊断信息", /导出诊断信息/);
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      "诊断信息已导出至 C:\\Shio\\diagnostics.json",
    ),
  );
  await act(async () => {
    await Promise.resolve();
  });

  vi.mocked(exportDiagnostics).mockResolvedValueOnce(null);
  await runCommand(user, "导出诊断信息", /导出诊断信息/);
  await waitFor(() =>
    expect(toast.message).toHaveBeenCalledWith("已取消导出诊断信息"),
  );
  await act(async () => {
    await Promise.resolve();
  });

  vi.mocked(exportDiagnostics).mockRejectedValueOnce(new Error("disk full"));
  await runCommand(user, "导出诊断信息", /导出诊断信息/);
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("导出诊断信息失败")),
  );
});
