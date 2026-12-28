import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { Settings, SettingsPatch, TranslationTestOutput } from "@/types";
import { TranslationSection } from "./TranslationSection";

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: toastMock }));

const SECRET_STATUS = { asrOpenai: false, translationDeepl: false, translationLlm: false, translationCustom: false, keyringAvailable: true };
const TEST_OUTPUT: TranslationTestOutput = { text: "你好世界", detectedSource: "en", provider: "google", tokensIn: 10, tokensOut: 20 };

function translationSettings(patch: Partial<Settings["translation"]> = {}): Settings {
  const base = makeSettings();
  return { ...base, translation: { ...base.translation, enabled: true, ...patch } };
}

function setupInvoke(settings: Settings, overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: settings,
    secret_status: SECRET_STATUS,
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch),
    test_translation: TEST_OUTPUT,
    clear_translation_cache: 0,
    ...overrides,
  }));
}

function renderSection(settings: Settings = makeSettings(), overrides: Record<string, unknown> = {}) {
  invokeMock.mockClear();
  setupInvoke(settings, overrides);
  const client = createTestQueryClient();
  client.setQueryData(["settings"], settings);
  return { ...renderWithProviders(<TranslationSection settings={settings} />, { client }), client };
}

type TranslationPatch = NonNullable<SettingsPatch["translation"]>;

function patchCalls(): TranslationPatch[] {
  const calls: TranslationPatch[] = [];
  for (const [command, rawArgs] of invokeMock.mock.calls) {
    if (command !== "patch_settings") continue;
    // vi.fn call args are untyped; read the one field this test asserts on.
    const args = rawArgs as { patch?: SettingsPatch } | undefined;
    if (args?.patch?.translation) calls.push(args.patch.translation);
  }
  return calls;
}

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function typeAndEnter(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function typeAndBlur(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

async function chooseOption(user: UserEvent, triggerName: string, optionName: string) {
  await user.click(screen.getByRole("combobox", { name: triggerName }));
  await user.click(await screen.findByRole("option", { name: optionName }));
}

async function expandAdvanced(user: UserEvent) {
  const toggle = screen.getByRole("button", { name: "高级选项" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  toastMock.message.mockReset();
  setupInvoke(makeSettings());
});

describe("TranslationSection main controls", () => {
  it("lists only the four supported translation providers", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("combobox", { name: "翻译服务" }));
    expect(await screen.findByRole("option", { name: "Google 翻译" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "DeepL" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "LLM (OpenAI 兼容)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "自定义 HTTP" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Microsoft Translator" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "LibreTranslate" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "百度翻译" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "火山翻译" })).not.toBeInTheDocument();
  });

  it("hides advanced controls until expanded and omits removed sections", async () => {
    const user = userEvent.setup();
    renderSection();
    const toggle = screen.getByRole("button", { name: "高级选项" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("spinbutton", { name: "最大重试次数" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "备用翻译服务" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "测试翻译" })).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("group", { name: "备用翻译服务" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "额外目标语言" })).not.toBeInTheDocument();
    expect(screen.queryByText("译文偏好记忆")).not.toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "最大重试次数" })).toBeInTheDocument();
    expect(screen.queryByText("说话人语言映射")).not.toBeInTheDocument();
    expect(screen.queryByText("自托管 LibreTranslate")).not.toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "Web 悬浮窗端口" })).not.toBeInTheDocument();
  });

  it("changes provider and resets the test result", async () => {
    const user = userEvent.setup();
    renderSection(translationSettings({ provider: "google" }));
    await user.click(screen.getByRole("button", { name: "测试翻译" }));
    expect(await screen.findByText("你好世界")).toBeInTheDocument();
    await chooseOption(user, "翻译服务", "DeepL");
    await waitFor(() => expect(patchCalls()).toContainEqual({ provider: "deepl" }));
    expect(screen.queryByText("你好世界")).not.toBeInTheDocument();
  });

  it("changes source, target, and secondary languages including unknown values and bidirectional fallback", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({
      sourceLanguage: "xx", targetLanguage: "zh-CN", secondaryTargetLanguage: "en", bidirectional: false,
    }));
    await user.click(screen.getByRole("combobox", { name: "源语言" }));
    expect(await screen.findByRole("option", { name: "xx" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "English" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ sourceLanguage: "en" }));
    await chooseOption(user, "目标语言", "日本語");
    await waitFor(() => expect(patchCalls()).toContainEqual({ targetLanguage: "ja" }));
    first.unmount();

    const second = renderSection(translationSettings({
      targetLanguage: "zh-CN", secondaryTargetLanguage: "en", bidirectional: true,
    }));
    await chooseOption(user, "目标语言", "English");
    await waitFor(() => expect(patchCalls()).toContainEqual({
      targetLanguage: "en", secondaryTargetLanguage: "zh-CN",
    }));
    second.unmount();

    renderSection(translationSettings({
      targetLanguage: "zh-CN", secondaryTargetLanguage: "xx", bidirectional: true,
    }));
    await expandAdvanced(user);
    await user.click(screen.getByRole("combobox", { name: "次要目标语言" }));
    expect(await screen.findByRole("option", { name: "xx" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "日本語" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({
      secondaryTargetLanguage: "ja",
    }));
  });

  it("shows the DeepL target language warning only for unsupported DeepL targets", () => {
    const first = renderSection(translationSettings({ provider: "deepl", targetLanguage: "th" }));
    expect(screen.getByText("DeepL 不支持当前目标语言，译文可能失败；请更换目标语言或翻译服务。")).toBeInTheDocument();
    first.unmount();

    const second = renderSection(translationSettings({ provider: "deepl", targetLanguage: "zh-CN" }));
    expect(screen.queryByText("DeepL 不支持当前目标语言，译文可能失败；请更换目标语言或翻译服务。")).not.toBeInTheDocument();
    second.unmount();

    renderSection(translationSettings({ provider: "google", targetLanguage: "th" }));
    expect(screen.queryByText("DeepL 不支持当前目标语言，译文可能失败；请更换目标语言或翻译服务。")).not.toBeInTheDocument();
  });

  it("shows a disabled notice and disables dependent controls when translation is off", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({
      enabled: false,
    }));
    expect(screen.getByRole("status")).toHaveTextContent("翻译已关闭：字幕只显示原文，重试与缓存设置不会生效。");
    await expandAdvanced(user);
    expect(screen.getByRole("button", { name: "清空翻译缓存" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "启用翻译缓存" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "最大重试次数" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "双向翻译" })).toBeDisabled();
    first.unmount();

    renderSection(translationSettings({ enabled: true, cacheEnabled: false }));
    await expandAdvanced(user);
    expect(screen.queryByText(/翻译已关闭/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清空翻译缓存" })).toBeDisabled();
    await user.click(screen.getByRole("switch", { name: "启用翻译" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ enabled: false }));
  });

  it("runs the translation test with the latest settings and renders detected source, provider and tokens", async () => {
    const user = userEvent.setup();
    let captured: Settings | undefined;
    renderSection(makeSettings(), {
      test_translation: (args?: Record<string, unknown>) => {
        captured = args?.settings as Settings;
        return TEST_OUTPUT;
      },
    });
    await chooseOption(user, "源语言", "English");
    await waitFor(() => expect(patchCalls()).toContainEqual({ sourceLanguage: "en" }));
    await user.click(screen.getByRole("button", { name: "测试翻译" }));
    expect(await screen.findByText("你好世界")).toBeInTheDocument();
    expect(captured?.translation.sourceLanguage).toBe("en");
    expect(screen.getByText("译文 · 检测到 English · 服务商 Google 翻译 · Token 10/20")).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("测试翻译成功");
    expect(invokeMock).toHaveBeenCalledWith("test_translation", { text: "Hello, how are you?", settings: expect.objectContaining({ translation: expect.objectContaining({ sourceLanguage: "en" }) }) });
  });

  it("renders optional translation test result fields and handles fallback provider labels", async () => {
    const user = userEvent.setup();
    const first = renderSection(makeSettings(), {
      test_translation: { text: "bonjour", detectedSource: null, provider: "mystery", tokensIn: null, tokensOut: null },
    });
    await user.click(screen.getByRole("button", { name: "测试翻译" }));
    expect(await screen.findByText("bonjour")).toBeInTheDocument();
    expect(screen.getByText("译文 · 服务商 mystery")).toBeInTheDocument();
    first.unmount();

    const second = renderSection(makeSettings(), {
      test_translation: { text: "hola", detectedSource: "zh-CN", provider: "custom", tokensIn: null, tokensOut: 5 },
    });
    await user.click(screen.getByRole("button", { name: "测试翻译" }));
    expect(await screen.findByText("hola")).toBeInTheDocument();
    expect(screen.getByText("译文 · 检测到 简体中文 · 服务商 自定义 HTTP · Token 0/5")).toBeInTheDocument();
    second.unmount();

    renderSection(makeSettings(), {
      test_translation: { text: "plain", detectedSource: "en", provider: null, tokensIn: null, tokensOut: null },
    });
    await user.click(screen.getByRole("button", { name: "测试翻译" }));
    expect(await screen.findByText("plain")).toBeInTheDocument();
    expect(screen.getByText("译文 · 检测到 English")).toBeInTheDocument();
  });

  it("shows a pending test state and a failure alert when testing fails", async () => {
    const user = userEvent.setup();
    const pending = deferred<TranslationTestOutput>();
    const first = renderSection(makeSettings(), { test_translation: () => pending.promise });
    const button = screen.getByRole("button", { name: "测试翻译" });
    await user.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute("aria-busy", "true");
    await act(async () => { pending.resolve(TEST_OUTPUT); });
    expect(await screen.findByText("你好世界")).toBeInTheDocument();
    await waitFor(() => expect(button).not.toBeDisabled());
    first.unmount();

    renderSection(makeSettings(), { test_translation: () => { throw { kind: "provider", code: "provider.timeout", message: "timeout" }; } });
    await user.click(screen.getByRole("button", { name: "测试翻译" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("测试翻译失败：服务商请求超时");
    expect(toastMock.error).toHaveBeenCalledWith("测试翻译失败：服务商请求超时");
  });

  it("wires provider fields through the translation patch", async () => {
    renderSection(translationSettings({ provider: "deepl" }));
    typeAndEnter(screen.getByLabelText("DeepL API Key"), "deepl-key");
    await waitFor(() => expect(patchCalls()).toContainEqual({ deepl: { apiKey: "deepl-key" } }));
  });
});

describe("TranslationSection advanced options", () => {
  it("handles bidirectional toggles with secondary language fallback", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({
      targetLanguage: "zh-CN", secondaryTargetLanguage: "zh-CN", bidirectional: false,
    }));
    await expandAdvanced(user);
    await user.click(screen.getByRole("switch", { name: "双向翻译" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({
      bidirectional: true, secondaryTargetLanguage: "zh-TW",
    }));
    first.unmount();

    const second = renderSection(translationSettings({ targetLanguage: "zh-CN", secondaryTargetLanguage: "en", bidirectional: false }));
    await expandAdvanced(user);
    await user.click(screen.getByRole("switch", { name: "双向翻译" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ bidirectional: true }));
    second.unmount();

    renderSection(translationSettings({ targetLanguage: "zh-CN", secondaryTargetLanguage: "en", bidirectional: true }));
    await expandAdvanced(user);
    await user.click(screen.getByRole("switch", { name: "双向翻译" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ bidirectional: false }));
  });

  it("commits retry sliders and translation switches", async () => {
    const user = userEvent.setup();
    renderSection(translationSettings({ retryMaxAttempts: 3, retryBaseDelayMs: 500, cacheEnabled: true, speculativeTranslation: true }));
    await expandAdvanced(user);
    typeAndBlur(screen.getByRole("spinbutton", { name: "最大重试次数" }), "5");
    await waitFor(() => expect(patchCalls()).toContainEqual({ retryMaxAttempts: 5 }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "重试基础间隔" }), "1200");
    await waitFor(() => expect(patchCalls()).toContainEqual({ retryBaseDelayMs: 1200 }));
    await user.click(screen.getByRole("switch", { name: "启用翻译缓存" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ cacheEnabled: false }));
    await user.click(screen.getByRole("switch", { name: "推测翻译" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ speculativeTranslation: false }));
  });

  it("renders LLM advanced fields only for the llm provider", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({ provider: "llm" }));
    await expandAdvanced(user);
    expect(screen.getByRole("combobox", { name: "领域预设" })).toBeInTheDocument();
    await chooseOption(user, "领域预设", "游戏");
    await waitFor(() => expect(patchCalls()).toContainEqual({ llm: { domainPreset: "game" } }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "温度" }), "0.5");
    await waitFor(() => expect(patchCalls()).toContainEqual({ llm: { temperature: 0.5 } }));
    first.unmount();

    renderSection(translationSettings({ provider: "google" }));
    await expandAdvanced(user);
    expect(screen.queryByRole("combobox", { name: "领域预设" })).not.toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: "温度" })).not.toBeInTheDocument();
  });

  it("clears the translation cache with confirmation and shows errors inside the dialog", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings(), { clear_translation_cache: 12 });
    await expandAdvanced(user);
    await user.click(screen.getByRole("button", { name: "清空翻译缓存" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("确定清空翻译缓存吗？清空后相同原文会重新请求翻译服务。");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已清空 12 条缓存"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    first.unmount();

    renderSection(translationSettings(), { clear_translation_cache: () => { throw new Error("io error"); } });
    await expandAdvanced(user);
    await user.click(screen.getByRole("button", { name: "清空翻译缓存" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("清空翻译缓存失败：io error");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

});
