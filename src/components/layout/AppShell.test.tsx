import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { AppShell } from "./AppShell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { appInfo, getPipelineState } from "@/lib/api/session";
import { getSettings, saveSettings } from "@/lib/api/settings";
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
  appInfo: vi.fn(),
  getPipelineState: vi.fn(),
  startSession: vi.fn(),
  stopSession: vi.fn(),
  pauseSession: vi.fn(),
  resumeSession: vi.fn(),
  listAudioDevices: vi.fn(),
  testAsr: vi.fn(),
  testTranslation: vi.fn(),
  openDataDir: vi.fn(),
}));

vi.mock("@/lib/api/history", () => ({
  retranslateSegment: vi.fn(),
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
  setOverlayPreset: vi.fn(),
  toggleOverlayShowOriginal: vi.fn(),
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

vi.mock("@/features/live/LivePage", () => ({
  LivePage: () => <div>live-page</div>,
}));

vi.mock("@/features/history/HistoryPage", () => ({
  HistoryPage: () => <div>history-page</div>,
}));

vi.mock("@/features/settings/SettingsPage", () => ({
  SettingsPage: ({
    focusSection,
  }: {
    focusSection?: { section: string; nonce: number } | null;
  }) => (
    <div data-testid="settings-page" data-focus={focusSection?.section ?? ""}>
      settings-page
    </div>
  ),
}));

vi.mock("@/features/onboarding/OnboardingDialog", () => ({
  OnboardingDialog: ({
    settings,
  }: {
    settings: { general: { onboarded: boolean } };
  }) => (
    <div role="dialog" aria-label="使用引导">
      onboarding:{settings.general.onboarded ? "done" : "open"}
    </div>
  ),
}));

const IDLE_STATE: PipelineState = {
  running: false,
  sessionId: null,
  phase: "idle",
  error: null,
};

function buildSettings(onboarded = true): Settings {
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
      onboarded,
      trayHintShown: false,
      mainWindowWidth: 980,
      mainWindowHeight: 680,
    },
  };
}

let activeQueryClient: QueryClient | undefined;

function renderShell() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  activeQueryClient = queryClient;
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AppShell />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { queryClient, unmount };
}

async function waitForSettingsLoaded() {
  await waitFor(() =>
    expect(activeQueryClient?.getQueryState(["settings"])?.status).toBe("success"),
  );
}

beforeEach(() => {
  activeQueryClient = undefined;
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => Array.from(store.keys())[index] ?? null,
      removeItem: (key: string) => void store.delete(key),
      setItem: (key: string, value: string) => void store.set(key, String(value)),
    },
  });
  vi.mocked(appInfo)
    .mockReset()
    .mockResolvedValue({ version: "0.2.0", dataDir: "C:\\Shio" });
  vi.mocked(getPipelineState).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(getSettings).mockReset().mockResolvedValue(buildSettings(true));
  vi.mocked(saveSettings)
    .mockReset()
    .mockImplementation(async (next) => next);
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.message).mockReset();
});

test("shows onboarding when settings loaded with onboarded false", async () => {
  vi.mocked(getSettings).mockResolvedValue(buildSettings(false));
  renderShell();

  expect(await screen.findByRole("dialog", { name: "使用引导" })).toBeInTheDocument();
});

test("hides onboarding when settings loaded with onboarded true", async () => {
  renderShell();
  await waitForSettingsLoaded();

  expect(screen.queryByRole("dialog", { name: "使用引导" })).not.toBeInTheDocument();
});

test("does not show onboarding while settings are loading", async () => {
  vi.mocked(getSettings).mockImplementation(() => new Promise<Settings>(() => undefined));
  renderShell();

  expect(screen.getByText("live-page")).toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: "使用引导" })).not.toBeInTheDocument();
  await act(async () => {
    await Promise.resolve();
  });
});

test("does not show onboarding when settings fail to load", async () => {
  vi.mocked(getSettings).mockRejectedValue(new Error("settings unavailable"));
  const { queryClient } = renderShell();

  await waitFor(() =>
    expect(queryClient.getQueryState(["settings"])?.status).toBe("error"),
  );
  expect(screen.getByText("live-page")).toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: "使用引导" })).not.toBeInTheDocument();
});

test("question mark opens shortcut help with window and global shortcuts", async () => {
  const settings = buildSettings(true);
  settings.general.shortcuts.togglePause = "";
  vi.mocked(getSettings).mockResolvedValue(settings);
  renderShell();
  await waitForSettingsLoaded();

  fireEvent.keyDown(window, { key: "?", shiftKey: true });

  const dialog = await screen.findByRole("dialog", { name: "快捷键" });
  for (const label of ["命令面板", "实时翻译", "历史记录", "设置"]) {
    expect(within(dialog).getByText(label)).toBeInTheDocument();
  }
  for (const label of [
    "开始/停止翻译",
    "暂停/继续翻译",
    "显示/隐藏悬浮字幕窗",
    "显示/隐藏原文",
    "切换点击穿透",
  ]) {
    expect(within(dialog).getByText(label)).toBeInTheDocument();
  }
  expect(within(dialog).getByText("Space")).toBeInTheDocument();
  expect(within(dialog).getByText("未绑定")).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "在设置中修改" })).toBeInTheDocument();
});

test("question mark is ignored in editable targets", async () => {
  renderShell();
  await waitForSettingsLoaded();

  const input = document.createElement("input");
  const textarea = document.createElement("textarea");
  const editable = document.createElement("div");
  editable.setAttribute("contenteditable", "true");
  document.body.append(input, textarea, editable);

  for (const target of [input, textarea, editable]) {
    fireEvent.keyDown(target, { key: "?", shiftKey: true, bubbles: true });
  }
  expect(screen.queryByRole("dialog", { name: "快捷键" })).not.toBeInTheDocument();

  input.remove();
  textarea.remove();
  editable.remove();

  fireEvent.keyDown(window, { key: "?", shiftKey: true });
  expect(await screen.findByRole("dialog", { name: "快捷键" })).toBeInTheDocument();
});

test("Escape closes the shortcut help dialog", async () => {
  renderShell();
  await waitForSettingsLoaded();
  const user = userEvent.setup();

  fireEvent.keyDown(window, { key: "?", shiftKey: true });
  await screen.findByRole("dialog", { name: "快捷键" });

  await user.keyboard("{Escape}");

  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "快捷键" })).not.toBeInTheDocument(),
  );
});

test("shortcut help edit button navigates to settings general and closes", async () => {
  renderShell();
  await waitForSettingsLoaded();
  const user = userEvent.setup();

  fireEvent.keyDown(window, { key: "?", shiftKey: true });
  await screen.findByRole("dialog", { name: "快捷键" });

  await user.click(screen.getByRole("button", { name: "在设置中修改" }));

  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "快捷键" })).not.toBeInTheDocument(),
  );
  const settingsPage = await screen.findByTestId("settings-page", undefined, {
    timeout: 3000,
  });
  expect(settingsPage).toHaveAttribute("data-focus", "general");
});

test("Ctrl+K and Ctrl+2 shortcuts keep working", async () => {
  renderShell();
  await waitForSettingsLoaded();

  expect(screen.getAllByRole("button", { name: "打开命令面板" })).toHaveLength(1);
  expect(screen.queryByText("本地 Whisper → Google 翻译")).not.toBeInTheDocument();

  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  expect(await screen.findByRole("dialog", { name: "命令面板" })).toBeInTheDocument();

  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "命令面板" })).not.toBeInTheDocument(),
  );

  fireEvent.keyDown(window, { key: "2", ctrlKey: true });
  expect(
    await screen.findByText("history-page", undefined, { timeout: 3000 }),
  ).toBeInTheDocument();
  expect(await screen.findByText("本地 Whisper → Google 翻译")).toBeInTheDocument();
});

test("view shortcuts palette command opens the shortcut help dialog", async () => {
  renderShell();
  await waitForSettingsLoaded();
  const user = userEvent.setup();

  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const search = await screen.findByLabelText("搜索命令");
  await user.type(search, "查看快捷键");
  await user.click(await screen.findByRole("option", { name: /查看快捷键/ }));

  expect(await screen.findByRole("dialog", { name: "快捷键" })).toBeInTheDocument();
});

test("reopen onboarding palette command persists onboarded false and shows dialog", async () => {
  renderShell();
  await waitForSettingsLoaded();
  const user = userEvent.setup();

  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const search = await screen.findByLabelText("搜索命令");
  await user.type(search, "重新打开使用引导");
  await user.click(await screen.findByRole("option", { name: /重新打开使用引导/ }));

  await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
  expect(vi.mocked(saveSettings).mock.calls[0][0].general.onboarded).toBe(false);
  expect(await screen.findByRole("dialog", { name: "使用引导" })).toBeInTheDocument();
});

test("sidebar collapses, persists across remount, and keeps nav accessible names", async () => {
  const user = userEvent.setup();
  const first = renderShell();
  await waitForSettingsLoaded();

  let sidebar = document.getElementById("app-sidebar");
  expect(sidebar).not.toBeNull();
  expect(sidebar).toHaveAttribute("data-collapsed", "false");

  const nav = within(sidebar!).getByRole("navigation", { name: "主导航" });
  const settingsLabel = within(nav).getByText("设置");
  expect(settingsLabel).not.toHaveClass("sr-only");

  const collapseToggle = within(sidebar!).getByRole("button", { name: "收起侧边栏" });
  expect(collapseToggle).toHaveAttribute("aria-expanded", "true");

  await user.click(collapseToggle);

  sidebar = document.getElementById("app-sidebar");
  expect(sidebar).toHaveAttribute("data-collapsed", "true");
  expect(window.localStorage.getItem("shio.sidebar.collapsed")).toBe("1");
  expect(
    within(sidebar!).getByRole("button", { name: "展开侧边栏" }),
  ).toHaveAttribute("aria-expanded", "false");
  for (const name of ["实时翻译", "历史记录", "设置"]) {
    expect(within(nav).getByRole("button", { name })).toBeInTheDocument();
  }
  expect(within(nav).getByText("设置")).toHaveClass("sr-only");

  first.unmount();
  renderShell();
  await waitForSettingsLoaded();

  sidebar = document.getElementById("app-sidebar");
  expect(sidebar).toHaveAttribute("data-collapsed", "true");
  expect(
    within(sidebar!).getByRole("button", { name: "展开侧边栏" }),
  ).toBeInTheDocument();
});
