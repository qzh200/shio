import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { GlossaryProfile, Settings, SettingsPatch, TranslationMemoryEntry, TranslationTestOutput } from "@/types";
import { TranslationSection } from "./TranslationSection";

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: toastMock }));

const SECRET_STATUS = {
  asrOpenai: false, translationDeepl: false, translationMicrosoft: false, translationLlm: false, translationLibretranslate: false,
  translationBaidu: false, translationYoudao: false, translationTencent: false, translationAzure: false, translationVolcengine: false,
  translationCustom: false, keyringAvailable: true,
};
const TEST_OUTPUT: TranslationTestOutput = { text: "你好世界", detectedSource: "en", provider: "google", tokensIn: 10, tokensOut: 20 };
const LIBRETRANSLATE_COMMAND = "docker run -d -p 5000:5000 libretranslate/libretranslate";
const clipboardWrite = vi.fn();

function translationSettings(patch: Partial<Settings["translation"]> = {}): Settings {
  const base = makeSettings();
  return { ...base, translation: { ...base.translation, ...patch } };
}

function setupInvoke(settings: Settings, overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: settings,
    secret_status: SECRET_STATUS,
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(settings, args?.patch),
    list_translation_memory: [],
    delete_translation_memory: 1,
    clear_translation_memory: 0,
    test_translation: TEST_OUTPUT,
    clear_translation_cache: 0,
    detect_docker: null,
    import_glossary: [],
    export_glossary: null,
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

const MEMORY_ENTRY: TranslationMemoryEntry = { id: 7, source: "hello", targetLang: "zh-CN", translated: "你好", updatedAt: "2026-01-02T03:04:05.000Z" };

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  toastMock.message.mockReset();
  clipboardWrite.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: clipboardWrite } });
  setupInvoke(makeSettings());
});

describe("TranslationSection", () => {
  it("changes provider, resets the test result, and filters the new provider from fallback providers", async () => {
    const user = userEvent.setup();
    renderSection(translationSettings({ provider: "google", fallbackProviders: ["deepl", "custom"] }));
    await user.click(screen.getByRole("button", { name: "测试翻译" }));
    expect(await screen.findByText("你好世界")).toBeInTheDocument();
    await chooseOption(user, "翻译服务", "DeepL");
    await waitFor(() => expect(patchCalls()).toContainEqual({ provider: "deepl", fallbackProviders: ["custom"] }));
    expect(screen.queryByText("你好世界")).not.toBeInTheDocument();
  });

  it("changes source, target, and secondary languages including unknown values and bidirectional fallback", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({
      sourceLanguage: "xx", targetLanguage: "zh-CN", secondaryTargetLanguage: "en", bidirectional: false, extraTargetLanguages: ["ja", "fr", "en"],
    }));
    await user.click(screen.getByRole("combobox", { name: "源语言" }));
    expect(await screen.findByRole("option", { name: "xx" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "English" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ sourceLanguage: "en" }));
    await chooseOption(user, "目标语言", "日本語");
    await waitFor(() => expect(patchCalls()).toContainEqual({ targetLanguage: "ja", extraTargetLanguages: ["fr"] }));
    first.unmount();

    const second = renderSection(translationSettings({
      targetLanguage: "zh-CN", secondaryTargetLanguage: "en", bidirectional: true, extraTargetLanguages: ["en", "zh-CN", "ja"],
    }));
    await chooseOption(user, "目标语言", "English");
    await waitFor(() => expect(patchCalls()).toContainEqual({
      targetLanguage: "en", secondaryTargetLanguage: "zh-CN", extraTargetLanguages: ["ja"],
    }));
    second.unmount();

    renderSection(translationSettings({
      targetLanguage: "zh-CN", secondaryTargetLanguage: "xx", bidirectional: true, extraTargetLanguages: ["fr", "de"],
    }));
    await user.click(screen.getByRole("combobox", { name: "次要目标语言" }));
    expect(await screen.findByRole("option", { name: "xx" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "日本語" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({
      secondaryTargetLanguage: "ja", extraTargetLanguages: ["fr", "de"],
    }));
  });

  it("handles bidirectional toggles with secondary language fallback and sanitizes extra languages", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({
      targetLanguage: "zh-CN", secondaryTargetLanguage: "zh-CN", bidirectional: false, extraTargetLanguages: ["zh-CN", "ja"],
    }));
    await user.click(screen.getByRole("switch", { name: "双向翻译" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({
      bidirectional: true, secondaryTargetLanguage: "zh-TW", extraTargetLanguages: ["ja"],
    }));
    first.unmount();

    const second = renderSection(translationSettings({ targetLanguage: "zh-CN", secondaryTargetLanguage: "en", bidirectional: false, extraTargetLanguages: ["en", "ja"] }));
    await user.click(screen.getByRole("switch", { name: "双向翻译" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ bidirectional: true }));
    second.unmount();

    renderSection(translationSettings({ targetLanguage: "zh-CN", secondaryTargetLanguage: "en", bidirectional: true }));
    await user.click(screen.getByRole("switch", { name: "双向翻译" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ bidirectional: false }));
  });

  it("toggles extra target languages in canonical order and shows the selected summary", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({ targetLanguage: "zh-CN", secondaryTargetLanguage: "en", extraTargetLanguages: ["ja"] }));
    const group = screen.getByRole("group", { name: "额外目标语言" });
    expect(within(group).queryByRole("button", { name: "简体中文" })).not.toBeInTheDocument();
    expect(within(group).queryByRole("button", { name: "English" })).not.toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "日本語" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("已选择：日本語")).toBeInTheDocument();
    await user.click(within(group).getByRole("button", { name: "Français" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ extraTargetLanguages: ["ja", "fr"] }));
    await user.click(within(group).getByRole("button", { name: "日本語" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ extraTargetLanguages: [] }));
    first.unmount();

    renderSection(translationSettings({ targetLanguage: "zh-CN", secondaryTargetLanguage: "en", extraTargetLanguages: [] }));
    expect(screen.queryByText(/已选择：/)).not.toBeInTheDocument();
  });

  it("toggles fallback providers excluding the current provider and orders them canonically", async () => {
    const user = userEvent.setup();
    renderSection(translationSettings({ provider: "google", fallbackProviders: ["google", "custom"] }));
    const group = screen.getByRole("group", { name: "备用翻译服务" });
    expect(within(group).queryByRole("button", { name: "Google 翻译" })).not.toBeInTheDocument();
    expect(within(group).getByRole("button", { name: "自定义 HTTP" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(group).getByRole("button", { name: "DeepL" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ fallbackProviders: ["deepl", "custom"] }));
    await user.click(within(group).getByRole("button", { name: "自定义 HTTP" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ fallbackProviders: ["google"] }));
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

  it("adds the next free speaker label and preserves other speakers when renaming", async () => {
    const user = userEvent.setup();
    renderSection(translationSettings({
      speakerLanguages: { "说话人 1": "zh-CN", "说话人 3": "en" }, targetLanguage: "zh-CN",
    }));
    await user.click(screen.getByRole("button", { name: "添加说话人" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({
      speakerLanguages: { "说话人 1": "zh-CN", "说话人 3": "en", "说话人 4": "zh-CN" },
    }));
    typeAndEnter(screen.getAllByLabelText("说话人名称")[0], "Alice");
    await waitFor(() => expect(patchCalls()).toContainEqual({
      speakerLanguages: { Alice: "zh-CN", "说话人 3": "en" },
    }));
  });

  it("shows a disabled notice and disables dependent controls when translation is off", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({
      enabled: false, glossary: "a = b", speakerLanguages: { "说话人 1": "zh-CN" },
      glossaryProfiles: [{ id: "p1", name: "A", content: "a = b" }], fallbackProviders: [],
    }));
    expect(screen.getByRole("status")).toHaveTextContent("翻译已关闭：字幕只显示原文，术语表、重试与缓存设置不会生效。");
    expect(screen.getByLabelText("术语表")).toBeDisabled();
    expect(screen.getByRole("button", { name: "保存为术语表" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导入术语表" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导出术语表" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "清空翻译缓存" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "清空记忆" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "添加说话人" })).toBeDisabled();
    expect(screen.getByLabelText("说话人名称")).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除说话人映射 说话人 1" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "启用翻译缓存" })).toBeDisabled();
    expect(screen.getByRole("spinbutton", { name: "最大重试次数" })).toBeDisabled();
    expect(within(screen.getByRole("group", { name: "额外目标语言" })).getAllByRole("button")[0]).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除术语表 A" })).toBeDisabled();
    first.unmount();

    renderSection(translationSettings({ enabled: true, cacheEnabled: false }));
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

  it("commits the glossary textarea and saves a glossary profile dialog", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({ glossary: "" }));
    expect(screen.getByRole("button", { name: "保存为术语表" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导出术语表" })).toBeDisabled();
    typeAndBlur(screen.getByLabelText("术语表"), "hello = 你好");
    await waitFor(() => expect(patchCalls()).toContainEqual({ glossary: "hello = 你好" }));
    first.unmount();

    renderSection(translationSettings({ glossary: "hello = 你好" }));
    await user.click(screen.getByRole("button", { name: "保存为术语表" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("为当前术语表输入一个名称，之后可随时切换使用。");
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
    await user.type(within(dialog).getByLabelText("术语表名称"), "产品术语");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(patchCalls().length).toBeGreaterThan(0));
    const saved = patchCalls()[0].glossaryProfiles ?? [];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: "产品术语", content: "hello = 你好" });
    expect(typeof saved[0].id).toBe("string");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("已保存术语表「产品术语」");
  });

  it("keeps the save profile dialog open on empty names, cancel, and apply failure", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({ glossary: "a = b" }));
    await user.click(screen.getByRole("button", { name: "保存为术语表" }));
    let dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(within(dialog).getByLabelText("术语表名称"), { key: "Enter" });
    expect(patchCalls()).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    first.unmount();

    renderSection(translationSettings({ glossary: "a = b" }), {
      patch_settings: () => { throw new Error("write failed"); },
    });
    await user.click(screen.getByRole("button", { name: "保存为术语表" }));
    dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("术语表名称"), "失败");
    fireEvent.keyDown(within(dialog).getByLabelText("术语表名称"), { key: "Enter" });
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("保存设置失败：write failed"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("renders glossary profiles, applies content, and deletes with confirmation", async () => {
    const user = userEvent.setup();
    const profiles: GlossaryProfile[] = [
      { id: "p1", name: "A", content: "a = b" },
      { id: "p2", name: "B", content: "" },
    ];
    renderSection(translationSettings({ glossary: "a = b", glossaryProfiles: profiles }));
    const list = screen.getByRole("list", { name: "术语表配置" });
    expect(within(list).getByText("当前")).toBeInTheDocument();
    expect(within(list).getByText("（空）")).toBeInTheDocument();
    await user.click(within(list).getByRole("button", { name: /^B/ }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ glossary: "" }));
    await user.click(within(list).getByRole("button", { name: /^A/ }));
    expect(patchCalls()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "删除术语表 B" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("确定删除术语表「B」吗？已写入文本框的内容不会改变。");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(patchCalls()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "删除术语表 B" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ glossaryProfiles: [profiles[0]] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("已删除术语表");
  });

  it("shows the empty glossary profiles hint", () => {
    renderSection(translationSettings({ glossaryProfiles: [] }));
    expect(screen.getByText("还没有保存的术语表配置；编辑上方术语表后点击「保存为术语表」即可复用。")).toBeInTheDocument();
  });

  it("imports glossaries with cancel, duplicate id regeneration, and errors", async () => {
    const user = userEvent.setup();
    const first = renderSection(translationSettings({ glossaryProfiles: [{ id: "dup", name: "Old", content: "o" }] }), {
      import_glossary: [
        { id: "dup", name: "New", content: "n" },
        { id: "keep", name: "Keep", content: "k" },
      ],
    });
    await user.click(screen.getByRole("button", { name: "导入术语表" }));
    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    const imported = patchCalls()[0].glossaryProfiles ?? [];
    expect(imported).toHaveLength(3);
    expect(imported[0].id).toBe("dup");
    expect(imported[1].name).toBe("New");
    expect(imported[1].id).not.toBe("dup");
    expect(imported[2].id).toBe("keep");
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已导入 2 条术语表"));
    first.unmount();

    const second = renderSection(makeSettings(), { import_glossary: [] });
    await user.click(screen.getByRole("button", { name: "导入术语表" }));
    await waitFor(() => expect(toastMock.message).toHaveBeenCalledWith("已取消"));
    expect(patchCalls()).toHaveLength(0);
    second.unmount();
    renderSection(makeSettings(), { import_glossary: () => { throw new Error("bad file"); } });
    await user.click(screen.getByRole("button", { name: "导入术语表" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("导入术语表失败：bad file"));
    expect(patchCalls()).toHaveLength(0);
  });

  it("exports glossaries with success, cancel, and error paths", async () => {
    const user = userEvent.setup();
    const profiles: GlossaryProfile[] = [{ id: "p1", name: "A", content: "a = b" }];
    const first = renderSection(translationSettings({ glossaryProfiles: profiles }), { export_glossary: "/tmp/glossary.jsonl" });
    await user.click(screen.getByRole("button", { name: "导出术语表" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("术语表已导出到 /tmp/glossary.jsonl"));
    expect(invokeMock).toHaveBeenCalledWith("export_glossary", { profiles });
    first.unmount();

    const second = renderSection(translationSettings({ glossaryProfiles: profiles }), { export_glossary: null });
    await user.click(screen.getByRole("button", { name: "导出术语表" }));
    await waitFor(() => expect(toastMock.message).toHaveBeenCalledWith("已取消"));
    second.unmount();

    renderSection(translationSettings({ glossaryProfiles: profiles }), { export_glossary: () => { throw new Error("disk full"); } });
    await user.click(screen.getByRole("button", { name: "导出术语表" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("导出术语表失败：disk full"));
  });

  it("clears the translation cache with confirmation and shows errors inside the dialog", async () => {
    const user = userEvent.setup();
    const first = renderSection(makeSettings(), { clear_translation_cache: 12 });
    await user.click(screen.getByRole("button", { name: "清空翻译缓存" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("确定清空翻译缓存吗？清空后相同原文会重新请求翻译服务。");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已清空 12 条缓存"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    first.unmount();

    renderSection(makeSettings(), { clear_translation_cache: () => { throw new Error("io error"); } });
    await user.click(screen.getByRole("button", { name: "清空翻译缓存" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("清空翻译缓存失败：io error");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("commits retry sliders and translation switches", async () => {
    const user = userEvent.setup();
    renderSection(translationSettings({ retryMaxAttempts: 3, retryBaseDelayMs: 500, cacheEnabled: true, glossaryCheck: false, speculativeTranslation: true, memoryEnabled: true }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "最大重试次数" }), "5");
    await waitFor(() => expect(patchCalls()).toContainEqual({ retryMaxAttempts: 5 }));
    typeAndBlur(screen.getByRole("spinbutton", { name: "重试基础间隔" }), "1200");
    await waitFor(() => expect(patchCalls()).toContainEqual({ retryBaseDelayMs: 1200 }));
    await user.click(screen.getByRole("switch", { name: "启用翻译缓存" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ cacheEnabled: false }));
    await user.click(screen.getByRole("switch", { name: "术语表校验" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ glossaryCheck: true }));
    await user.click(screen.getByRole("switch", { name: "推测翻译" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ speculativeTranslation: false }));
    await user.click(screen.getByRole("switch", { name: "启用译文偏好记忆" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ memoryEnabled: false }));
  });

  it("renders the libretranslate wizard, detects docker states, refetches, and commits the wizard base url", async () => {
    const detect = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce("24.0.7");
    const first = renderSection(translationSettings({ provider: "libretranslate" }), { detect_docker: detect });
    expect(screen.getByText(LIBRETRANSLATE_COMMAND)).toBeInTheDocument();
    expect(screen.getByLabelText("服务地址")).toBeInTheDocument();
    expect(screen.getByLabelText("API Key")).toBeInTheDocument();
    expect(await screen.findByText("未检测到 Docker")).toBeInTheDocument();
    expect(screen.getByText("请先安装 Docker Desktop 并确认 docker 命令可用，然后重新检测。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));
    expect(await screen.findByText("已检测到 Docker：24.0.7")).toBeInTheDocument();
    expect(detect).toHaveBeenCalledTimes(2);
    typeAndEnter(screen.getByLabelText("服务地址"), "http://localhost:5000");
    await waitFor(() => expect(patchCalls()).toContainEqual({ libretranslate: { baseUrl: "http://localhost:5000" } }));
    fireEvent.click(screen.getByRole("button", { name: "复制命令" }));
    await waitFor(() => expect(clipboardWrite).toHaveBeenCalledWith(LIBRETRANSLATE_COMMAND));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已复制到剪贴板"));
    clipboardWrite.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: "复制命令" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("复制失败：denied"));
    first.unmount();
  });

  it("shows docker loading and error states and does not detect docker for other providers", async () => {
    const pending = deferred<string | null>();
    const first = renderSection(translationSettings({ provider: "libretranslate" }), { detect_docker: () => pending.promise });
    expect(await screen.findByText("正在检测 Docker…")).toBeInTheDocument();
    await act(async () => { pending.resolve("27.1.1"); });
    expect(await screen.findByText("已检测到 Docker：27.1.1")).toBeInTheDocument();
    first.unmount();

    const detect = vi.fn().mockRejectedValueOnce(new Error("daemon down")).mockResolvedValueOnce("24.0");
    const second = renderSection(translationSettings({ provider: "libretranslate" }), { detect_docker: detect });
    expect(await screen.findByRole("alert")).toHaveTextContent("检测 Docker 失败：daemon down");
    await userEvent.setup().click(screen.getByRole("button", { name: "重新检测" }));
    expect(await screen.findByText("已检测到 Docker：24.0")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    second.unmount();

    invokeMock.mockClear();
    renderSection(makeSettings());
    await screen.findByText("Google 翻译无需额外配置。");
    expect(invokeMock).not.toHaveBeenCalledWith("detect_docker");
  });

  it("loads translation memory with loading, empty, error retry, formatted dates, and the visible limit", async () => {
    const user = userEvent.setup();
    const pending = deferred<TranslationMemoryEntry[]>();
    const first = renderSection(makeSettings(), { list_translation_memory: () => pending.promise });
    expect(await screen.findByText("正在加载译文记忆…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清空记忆" })).toBeDisabled();
    await act(async () => { pending.resolve([]); });
    expect(await screen.findByText("还没有译文偏好记忆。人工编辑译文后会记录在这里。")).toBeInTheDocument();
    first.unmount();

    let attempts = 0;
    const retry = deferred<TranslationMemoryEntry[]>();
    const second = renderSection(makeSettings(), {
      list_translation_memory: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("db locked");
        return retry.promise;
      },
    });
    expect(await screen.findByText("加载译文记忆失败：db locked")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    await act(async () => { retry.resolve([MEMORY_ENTRY, { id: 8, source: "raw", targetLang: "xx", translated: "?", updatedAt: "bad-date" }]); });
    expect(await screen.findByText("hello")).toBeInTheDocument();
    expect(attempts).toBe(2);
    expect(screen.getByText("共 2 条")).toBeInTheDocument();
    expect(screen.getByText(new Date(MEMORY_ENTRY.updatedAt).toLocaleString())).toBeInTheDocument();
    expect(screen.getByText("bad-date")).toBeInTheDocument();
    const memoryList = screen.getByRole("list", { name: "译文偏好记忆" });
    expect(within(memoryList).getByText("简体中文")).toBeInTheDocument();
    expect(within(memoryList).getByText("xx")).toBeInTheDocument();
    second.unmount();

    const many: TranslationMemoryEntry[] = Array.from({ length: 51 }, (_, index) => ({
      id: index + 1, source: `source-${index + 1}`, targetLang: "en", translated: `t-${index + 1}`, updatedAt: "2026-01-01T00:00:00Z",
    }));
    renderSection(makeSettings(), { list_translation_memory: many });
    expect(await screen.findByText("共 51 条，仅显示前 50 条")).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "译文偏好记忆" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(50);
    expect(within(list).getByText("source-50")).toBeInTheDocument();
    expect(within(list).queryByText("source-51")).not.toBeInTheDocument();
  });

  it("deletes translation memory entries with pending state and handles errors", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const remove = vi.fn(() => pending.promise);
    const first = renderSection(makeSettings(), {
      list_translation_memory: [MEMORY_ENTRY, { ...MEMORY_ENTRY, id: 8, source: "other" }],
      delete_translation_memory: remove,
    });
    const buttons = await screen.findAllByRole("button", { name: "删除译文记忆" });
    await user.click(buttons[0]);
    await waitFor(() => expect(buttons[0]).toBeDisabled());
    await user.click(buttons[1]);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith({ id: 7 });
    await act(async () => { pending.resolve(); });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已删除译文记忆"));
    first.unmount();

    renderSection(makeSettings(), {
      list_translation_memory: [MEMORY_ENTRY],
      delete_translation_memory: () => { throw new Error("nope"); },
    });
    const failing = await screen.findByRole("button", { name: "删除译文记忆" });
    await user.click(failing);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("删除译文记忆失败：nope"));
    await waitFor(() => expect(failing).not.toBeDisabled());
  });

  it("clears translation memory with confirmation, cancel, and error", async () => {
    const user = userEvent.setup();
    const clear = vi.fn(() => 5);
    const first = renderSection(makeSettings(), { list_translation_memory: [MEMORY_ENTRY], clear_translation_memory: clear });
    await screen.findByText("hello");
    await user.click(screen.getByRole("button", { name: "清空记忆" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("确定清空全部 1 条译文偏好记忆吗？此操作无法撤销。");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(clear).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "清空记忆" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已清空 5 条译文记忆"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    first.unmount();

    renderSection(makeSettings(), {
      list_translation_memory: [MEMORY_ENTRY],
      clear_translation_memory: () => { throw new Error("mem boom"); },
    });
    await screen.findByText("hello");
    await user.click(screen.getByRole("button", { name: "清空记忆" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("清空译文记忆失败：mem boom"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("adds, renames, changes language, and removes speaker language mappings", async () => {
    const user = userEvent.setup();
    const first = renderSection(makeSettings());
    expect(screen.getByText("还没有说话人语言映射。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "添加说话人" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ speakerLanguages: { "说话人 1": "zh-CN" } }));
    first.unmount();

    const second = renderSection(translationSettings({ speakerLanguages: { "说话人 1": "zh-CN", "说话人 2": "en" }, targetLanguage: "ja" }));
    await user.click(screen.getByRole("button", { name: "添加说话人" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({
      speakerLanguages: { "说话人 1": "zh-CN", "说话人 2": "en", "说话人 3": "ja" },
    }));
    second.unmount();

    renderSection(translationSettings({ speakerLanguages: { "说话人 1": "zh-CN" } }));
    const nameInput = screen.getByLabelText("说话人名称");
    typeAndEnter(nameInput, "");
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("说话人名称不能为空"));
    typeAndEnter(nameInput, "说话人 1 ");
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
    typeAndEnter(nameInput, "Alice");
    await waitFor(() => expect(patchCalls()).toContainEqual({ speakerLanguages: { Alice: "zh-CN" } }));
    await chooseOption(user, "说话人目标语言", "English");
    await waitFor(() => expect(patchCalls()).toContainEqual({ speakerLanguages: { "说话人 1": "en" } }));
    await user.click(screen.getByRole("button", { name: "删除说话人映射 说话人 1" }));
    await waitFor(() => expect(patchCalls()).toContainEqual({ speakerLanguages: {} }));
  });

  it("rejects duplicate speaker names", async () => {
    renderSection(translationSettings({ speakerLanguages: { "说话人 1": "zh-CN", "说话人 2": "en" } }));
    typeAndEnter(screen.getAllByLabelText("说话人名称")[0], "说话人 2");
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("说话人名称已存在"));
    expect(patchCalls()).toHaveLength(0);
  });

  it("wires provider fields through the translation patch", async () => {
    renderSection(translationSettings({ provider: "microsoft", microsoft: { apiKey: "", region: "" } }));
    typeAndEnter(screen.getByLabelText("区域"), "westus");
    await waitFor(() => expect(patchCalls()).toContainEqual({ microsoft: { region: "westus" } }));
  });
});
