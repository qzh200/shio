import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { applySettingsPatch, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { AudioSourceKind, GeneralSettings, GlossaryProfile, OverlaySnap, OverlayStylePreset, ScenePreset, Settings } from "@/types";
import { PresetsSection } from "./PresetsSection";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const base = makeSettings();
const BUILTIN = base.general.presets[0];
const GLOSSARY: GlossaryProfile[] = [{ id: "g1", name: "技术术语", content: "Shio=Shio" }];

function makePreset(overrides: Partial<ScenePreset> = {}): ScenePreset {
  return {
    id: "custom-1", name: "我的预设", audioSource: "microphone", asrProvider: "openai", translationProvider: "deepl", targetLanguage: "en", overlayStyle: "cinema", builtin: false,
    glossaryProfileId: "g1", fallbackProviders: ["microsoft", "llm"], diarizationEnabled: true, llmDomainPreset: "game", showOverlay: false, snapPosition: "top-left",
    audioDeviceId: "dev1", audioMicDeviceId: "mic1", audioProcessNames: ["chrome"], noiseSuppression: true, autoGain: false, echoCancel: null, silenceMs: 500, maxSegmentMs: 6000,
    sourceLanguage: "auto", asrModelPath: "/model.bin", asrUseGpu: true, sherpaModelDir: "/sherpa", overlayFontSize: 24, overlayOpacity: 0.8, overlayShowOriginal: false,
    overlayShowTranslation: true, overlayFontFamily: "Inter", ...overrides,
  };
}
const CUSTOM = makePreset();

function setup(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(base, args?.patch),
    export_presets: "/tmp/presets.json",
    import_presets: [],
    ...overrides,
  }));
}

function renderSection(generalOverrides: Partial<GeneralSettings> = {}, glossaryProfiles: GlossaryProfile[] = GLOSSARY) {
  const general: GeneralSettings = { ...base.general, presets: [BUILTIN, CUSTOM], appRules: [{ processName: "chrome", presetId: "custom-1" }], ...generalOverrides };
  const client = createTestQueryClient();
  client.setQueryData<Settings>(["settings"], { ...base, general });
  return { ...renderWithProviders(<PresetsSection value={general} glossaryProfiles={glossaryProfiles} />, { client }), general, client };
}

const patchCalls = () => invokeMock.mock.calls.filter(([command]) => command === "patch_settings");

async function choose(label: string, option: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: label }));
  const item = await screen.findByRole("option", { name: option });
  fireEvent.pointerUp(item);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole("option", { name: option })).not.toBeInTheDocument());
}

function presetList() {
  return screen.getByRole("list", { name: "场景预设" });
}

beforeEach(() => {
  invokeMock.mockReset();
  setup();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.message).mockClear();
});

describe("PresetsSection", () => {
  it("renders builtin and custom presets with rich descriptions", () => {
    renderSection();
    const list = presetList();
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    const builtinRow = rows[0], customRow = rows[1];
    expect(builtinRow).toHaveTextContent("看视频");
    expect(within(builtinRow).getByText("内置")).toBeInTheDocument();
    expect(within(builtinRow).getByText("只读")).toBeInTheDocument();
    expect(within(builtinRow).queryByRole("button", { name: "编辑" })).not.toBeInTheDocument();
    expect(within(builtinRow).queryByRole("button", { name: "删除" })).not.toBeInTheDocument();

    expect(customRow).toHaveTextContent("我的预设");
    expect(customRow).toHaveTextContent("麦克风");
    expect(customRow).toHaveTextContent("OpenAI 兼容");
    expect(customRow).toHaveTextContent("DeepL");
    expect(customRow).toHaveTextContent("English");
    expect(customRow).toHaveTextContent("影院");
    expect(customRow).toHaveTextContent("术语表：技术术语");
    expect(customRow).toHaveTextContent("回退：Microsoft Translator、LLM (OpenAI 兼容)");
    expect(customRow).toHaveTextContent("隐藏悬浮窗");
    expect(customRow).toHaveTextContent("吸附：左上角");
    expect(customRow).toHaveTextContent("快照覆盖 16 项");
    expect(within(customRow).getByRole("button", { name: "编辑" })).toBeInTheDocument();
    expect(within(customRow).getByRole("button", { name: "删除" })).toBeInTheDocument();
  });

  it("falls back gracefully when a preset references unknown labels and values", () => {
    const odd = makePreset({
      id: "odd", name: "未知项", builtin: true, audioSource: "line-in" as AudioSourceKind, overlayStyle: "neon" as OverlayStylePreset,
      snapPosition: "center" as OverlaySnap, glossaryProfileId: "missing", fallbackProviders: [], showOverlay: true, targetLanguage: "xx-YY",
      audioDeviceId: null, audioMicDeviceId: null, audioProcessNames: [], noiseSuppression: null, autoGain: null, echoCancel: null, silenceMs: null,
      maxSegmentMs: null, sourceLanguage: null, asrModelPath: null, asrUseGpu: null, sherpaModelDir: null, overlayFontSize: null, overlayOpacity: null,
      overlayShowOriginal: null, overlayShowTranslation: null, overlayFontFamily: null,
    });
    renderSection({ presets: [odd], appRules: [] });
    const row = within(presetList()).getByRole("listitem");
    expect(row).toHaveTextContent("line-in");
    expect(row).toHaveTextContent("neon");
    expect(row).toHaveTextContent("xx-YY");
    expect(row).toHaveTextContent("吸附：center");
    expect(row).not.toHaveTextContent("术语表：");
    expect(row).not.toHaveTextContent("回退：");
    expect(row).not.toHaveTextContent("隐藏悬浮窗");
    expect(row).not.toHaveTextContent("快照覆盖");
    expect(within(row).getByText("只读")).toBeInTheDocument();
  });

  it("shows auto-switch warnings and empty app rules states", () => {
    renderSection({ presets: [], appRules: [], autoSwitchPresets: true });
    expect(screen.getByText("自动切换已开启，但还没有规则，暂不会生效。")).toBeInTheDocument();
    expect(screen.getByText("尚未添加应用规则")).toBeInTheDocument();
    expect(within(presetList()).queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "添加规则" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "选择预设" })).toBeInTheDocument();
  });

  it("does not show the auto-switch warning when auto-switch is disabled", () => {
    renderSection({ presets: [BUILTIN], appRules: [], autoSwitchPresets: false });
    expect(screen.queryByText("自动切换已开启，但还没有规则，暂不会生效。")).not.toBeInTheDocument();
    expect(screen.getByText("尚未添加应用规则")).toBeInTheDocument();
  });

  it("renders app rules including deleted presets and removes rules", async () => {
    const user = userEvent.setup();
    renderSection({ appRules: [{ processName: "chrome", presetId: "custom-1" }, { processName: "old", presetId: "missing" }] });
    const rules = screen.getByRole("list", { name: "应用规则" });
    const rows = within(rules).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("chrome");
    expect(rows[0]).toHaveTextContent("我的预设");
    expect(rows[1]).toHaveTextContent("old");
    expect(within(rows[1]).getByText("预设已删除")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "删除规则：chrome" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { appRules: [{ processName: "old", presetId: "missing" }] } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已删除应用规则"));
  });

  it("disables rule deletion while saving", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<Settings>();
    setup({ patch_settings: () => promise });
    renderSection();
    const remove = screen.getByRole("button", { name: "删除规则：chrome" });
    await user.click(remove);
    expect(remove).toBeDisabled();
    resolve(base);
    await waitFor(() => expect(remove).toBeEnabled());
  });

  it("toggles auto-switch presets", async () => {
    const user = userEvent.setup();
    renderSection({ autoSwitchPresets: false });
    await user.click(screen.getByRole("switch", { name: "自动切换场景预设" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { autoSwitchPresets: true } } }));
  });

  it("validates and adds app rules, clearing the error on input", async () => {
    const user = userEvent.setup();
    renderSection({ appRules: [] });
    await user.click(screen.getByRole("button", { name: "添加规则" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请填写进程名并选择预设");
    expect(patchCalls()).toHaveLength(0);

    const processInput = screen.getByLabelText("进程名");
    fireEvent.change(processInput, { target: { value: "chrome.exe" } });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    fireEvent.keyDown(processInput, { key: "Enter" });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { appRules: [{ processName: "chrome.exe", presetId: "video" }] } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已添加应用规则"));
    expect(processInput).toHaveValue("");
  });

  it("uses the selected preset when adding a rule and reports rule updates", async () => {
    const user = userEvent.setup();
    renderSection({ appRules: [{ processName: "chrome.exe", presetId: "video" }] });
    await choose("选择预设", "我的预设");
    fireEvent.change(screen.getByLabelText("进程名"), { target: { value: "CHROME" } });
    await user.click(screen.getByRole("button", { name: "添加规则" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { appRules: [{ processName: "CHROME", presetId: "custom-1" }] } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已更新应用规则"));
  });

  it("opens a new preset dialog, validates the name and cancels", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "新建预设" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("新建场景预设");
    const nameInput = within(dialog).getByLabelText("预设名称");
    expect(nameInput).toHaveValue("");
    const save = within(dialog).getByRole("button", { name: "保存" });
    expect(save).toBeDisabled();
    fireEvent.keyDown(nameInput, { key: "Enter" });
    expect(patchCalls()).toHaveLength(0);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(patchCalls()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "新建预设" }));
    dialog = await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("creates a preset with select, fallback and switch fields", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "新建预设" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("预设名称"), { target: { value: " 会议纪要 " } });
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeEnabled();

    await choose("音频来源", "麦克风");
    await choose("识别后端", "Sherpa 本地");
    const fallbackGroup = within(dialog).getByRole("group", { name: "回退翻译服务" });
    const deeplChip = within(fallbackGroup).getByRole("button", { name: "DeepL" });
    expect(deeplChip).toHaveAttribute("aria-pressed", "false");
    await user.click(deeplChip);
    expect(deeplChip).toHaveAttribute("aria-pressed", "true");
    await choose("翻译服务", "DeepL");
    expect(within(fallbackGroup).queryByRole("button", { name: "DeepL" })).not.toBeInTheDocument();
    await user.click(within(fallbackGroup).getByRole("button", { name: "Microsoft Translator" }));
    await user.click(within(fallbackGroup).getByRole("button", { name: "Microsoft Translator" }));
    await user.click(within(fallbackGroup).getByRole("button", { name: "LLM (OpenAI 兼容)" }));
    expect(within(fallbackGroup).getByRole("button", { name: "LLM (OpenAI 兼容)" })).toHaveAttribute("aria-pressed", "true");
    expect(within(fallbackGroup).getByRole("button", { name: "Microsoft Translator" })).toHaveAttribute("aria-pressed", "false");

    await choose("目标语言", "English");
    await choose("样式预设", "极简");
    await choose("悬浮窗吸附位置", "左上角");
    await choose("术语表配置", "技术术语");
    await choose("LLM 领域预设", "游戏");
    await user.click(within(dialog).getByRole("switch", { name: "启用说话人分离" }));
    await user.click(within(dialog).getByRole("switch", { name: "切换预设后显示悬浮窗" }));

    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", expect.anything()));
    const patch = patchCalls()[0][1] as { patch: { general: { presets: ScenePreset[] } } };
    const created = patch.patch.general.presets.at(-1)!;
    expect(created.name).toBe("会议纪要");
    expect(created.id).toMatch(/^custom-/);
    expect(created.builtin).toBe(false);
    expect(created.audioSource).toBe("microphone");
    expect(created.asrProvider).toBe("sherpa");
    expect(created.translationProvider).toBe("deepl");
    expect(created.targetLanguage).toBe("en");
    expect(created.overlayStyle).toBe("minimal");
    expect(created.snapPosition).toBe("top-left");
    expect(created.glossaryProfileId).toBe("g1");
    expect(created.llmDomainPreset).toBe("game");
    expect(created.diarizationEnabled).toBe(true);
    expect(created.showOverlay).toBe(false);
    expect(created.fallbackProviders).toEqual(["llm"]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已保存场景预设「会议纪要」"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("creates a preset with advanced snapshot overrides", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "新建预设" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("预设名称"), { target: { value: "高级预设" } });

    const audioDevice = within(dialog).getByLabelText("输出设备 ID");
    fireEvent.change(audioDevice, { target: { value: "dev" } });
    fireEvent.change(audioDevice, { target: { value: "" } });
    fireEvent.change(within(dialog).getByLabelText("输入设备 ID"), { target: { value: "mic" } });
    fireEvent.change(within(dialog).getByLabelText("识别模型路径"), { target: { value: "/model" } });
    fireEvent.change(within(dialog).getByLabelText("Sherpa 模型目录"), { target: { value: "/sherpa" } });
    fireEvent.change(within(dialog).getByLabelText("悬浮窗字体"), { target: { value: "Inter" } });
    fireEvent.change(within(dialog).getByLabelText("指定进程名（逗号分隔）"), { target: { value: " chrome, , notepad " } });

    await choose("源语言", "English");
    await choose("源语言", "不覆盖");

    await choose("音频降噪", "覆盖开启");
    await choose("音频降噪", "不覆盖");
    await choose("自动增益", "覆盖关闭");
    await choose("识别使用 GPU", "覆盖开启");
    await choose("显示原文", "覆盖关闭");
    await choose("显示译文", "覆盖开启");

    const silence = within(dialog).getByRole("spinbutton", { name: "静音结束时长（毫秒）" });
    fireEvent.change(silence, { target: { value: "500" } });
    fireEvent.blur(silence);
    fireEvent.change(silence, { target: { value: "" } });
    fireEvent.blur(silence);

    const maxSegment = within(dialog).getByRole("spinbutton", { name: "最长分段时长（毫秒）" });
    fireEvent.change(maxSegment, { target: { value: "99999" } });
    fireEvent.blur(maxSegment);
    expect(maxSegment).toHaveValue(15000);

    const fontSize = within(dialog).getByRole("spinbutton", { name: "悬浮窗字号" });
    fireEvent.change(fontSize, { target: { value: "20" } });
    fireEvent.keyDown(fontSize, { key: "Enter" });
    fireEvent.change(fontSize, { target: { value: "" } });
    fireEvent.blur(fontSize);
    fireEvent.change(fontSize, { target: { value: "abc" } });
    fireEvent.blur(fontSize);
    expect(fontSize).toHaveValue(null);

    const opacity = within(dialog).getByRole("spinbutton", { name: "悬浮窗不透明度" });
    fireEvent.change(opacity, { target: { value: "0.756" } });
    fireEvent.blur(opacity);
    expect(opacity).toHaveValue(0.76);

    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", expect.anything()));
    const patch = patchCalls()[0][1] as { patch: { general: { presets: ScenePreset[] } } };
    const created = patch.patch.general.presets.at(-1)!;
    expect(created.audioDeviceId).toBeNull();
    expect(created.audioMicDeviceId).toBe("mic");
    expect(created.asrModelPath).toBe("/model");
    expect(created.sherpaModelDir).toBe("/sherpa");
    expect(created.overlayFontFamily).toBe("Inter");
    expect(created.audioProcessNames).toEqual(["chrome", "notepad"]);
    expect(created.sourceLanguage).toBeNull();
    expect(created.noiseSuppression).toBeNull();
    expect(created.autoGain).toBe(false);
    expect(created.asrUseGpu).toBe(true);
    expect(created.overlayShowOriginal).toBe(false);
    expect(created.overlayShowTranslation).toBe(true);
    expect(created.silenceMs).toBeNull();
    expect(created.maxSegmentMs).toBe(15000);
    expect(created.overlayFontSize).toBeNull();
    expect(created.overlayOpacity).toBe(0.76);
  });

  it("resets a number field draft on Escape and closes the dialog", async () => {
    const user = userEvent.setup();
    renderSection();
    await user.click(screen.getByRole("button", { name: "新建预设" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("预设名称"), { target: { value: "转义预设" } });
    const silence = within(dialog).getByRole("spinbutton", { name: "静音结束时长（毫秒）" });
    fireEvent.change(silence, { target: { value: "500" } });
    fireEvent.blur(silence);
    fireEvent.change(silence, { target: { value: "700" } });
    fireEvent.keyDown(silence, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(patchCalls()).toHaveLength(0);
  });

  it("saves a new preset with Enter and keeps the dialog open on save failure", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    setup({ patch_settings: (args?: Record<string, unknown>) => { attempts += 1; if (attempts === 1) throw { kind: "storage", message: "保存失败" }; return applySettingsPatch(base, args?.patch); } });
    renderSection();
    await user.click(screen.getByRole("button", { name: "新建预设" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("预设名称"), { target: { value: "失败预设" } });
    fireEvent.keyDown(within(dialog).getByLabelText("预设名称"), { key: "Enter" });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("保存设置失败：保存失败"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已保存场景预设「失败预设」"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("edits a custom preset, preserving its id and pre-filling process names", async () => {
    const user = userEvent.setup();
    renderSection();
    const customRow = within(presetList()).getAllByRole("listitem")[1];
    await user.click(within(customRow).getByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("编辑场景预设");
    expect(within(dialog).getByLabelText("预设名称")).toHaveValue("我的预设");
    expect(within(dialog).getByLabelText("指定进程名（逗号分隔）")).toHaveValue("chrome");
    expect(within(dialog).getByLabelText("输出设备 ID")).toHaveValue("dev1");
    fireEvent.change(within(dialog).getByLabelText("预设名称"), { target: { value: "改名预设" } });
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", expect.anything()));
    const patch = patchCalls()[0][1] as { patch: { general: { presets: ScenePreset[] } } };
    expect(patch.patch.general.presets).toHaveLength(2);
    expect(patch.patch.general.presets[0]).toEqual(BUILTIN);
    expect(patch.patch.general.presets[1]).toMatchObject({ id: "custom-1", name: "改名预设", builtin: false, audioProcessNames: ["chrome"] });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已保存场景预设「改名预设」"));
  });

  it("generates an id when editing a custom preset with an empty id", async () => {
    const user = userEvent.setup();
    const noId = makePreset({ id: "", name: "无 ID 预设", audioProcessNames: undefined as unknown as string[] });
    renderSection({ presets: [noId], appRules: [] });
    await user.click(within(presetList()).getByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("指定进程名（逗号分隔）")).toHaveValue("");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", expect.anything()));
    const patch = patchCalls()[0][1] as { patch: { general: { presets: ScenePreset[] } } };
    expect(patch.patch.general.presets[0].id).toMatch(/^custom-/);
    expect(patch.patch.general.presets[0].name).toBe("无 ID 预设");
  });

  it("confirms deleting a custom preset and handles cancel and errors", async () => {
    const user = userEvent.setup();
    renderSection();
    const customRow = within(presetList()).getAllByRole("listitem")[1];
    await user.click(within(customRow).getByRole("button", { name: "删除" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("删除场景预设");
    expect(dialog).toHaveTextContent("确定删除场景预设「我的预设」吗？此操作不可撤销。");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(patchCalls()).toHaveLength(0);

    await user.click(within(customRow).getByRole("button", { name: "删除" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { general: { presets: [BUILTIN] } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已删除场景预设"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the delete dialog open when deletion fails", async () => {
    const user = userEvent.setup();
    setup({ patch_settings: () => { throw { kind: "storage", message: "删除失败" }; } });
    renderSection();
    const customRow = within(presetList()).getAllByRole("listitem")[1];
    await user.click(within(customRow).getByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("保存设置失败：删除失败"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("exports presets and reports success, cancellation and failure", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setup({ export_presets: () => { calls += 1; if (calls === 1) return "/tmp/presets.json"; if (calls === 2) return null; throw { kind: "io", message: "导出失败" }; } });
    renderSection();
    await user.click(screen.getByRole("button", { name: "导出预设" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("场景预设已导出：/tmp/presets.json"));
    await user.click(screen.getByRole("button", { name: "导出预设" }));
    await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已取消导出预设"));
    await user.click(screen.getByRole("button", { name: "导出预设" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("导出场景预设失败：导出失败"));
  });

  it("disables import and export buttons while exporting or importing", async () => {
    const user = userEvent.setup();
    const { promise, resolve } = deferred<string | null>();
    setup({ export_presets: () => promise });
    renderSection();
    const exportButton = screen.getByRole("button", { name: "导出预设" });
    const importButton = screen.getByRole("button", { name: "导入预设" });
    await user.click(exportButton);
    expect(exportButton).toBeDisabled();
    expect(exportButton).toHaveAttribute("aria-busy", "true");
    expect(importButton).toBeDisabled();
    resolve("/tmp/presets.json");
    await waitFor(() => expect(exportButton).toBeEnabled());
    expect(importButton).toBeEnabled();
  });

  it("imports presets, merging new, custom and builtin id collisions", async () => {
    const user = userEvent.setup();
    const imported: ScenePreset[] = [
      makePreset({ id: "new-1", name: "新导入" }),
      makePreset({ id: "custom-1", name: "更新后的预设" }),
      { ...BUILTIN, name: "导入的内置" },
    ];
    setup({ import_presets: imported });
    renderSection();
    await user.click(screen.getByRole("button", { name: "导入预设" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", expect.anything()));
    const patch = patchCalls()[0][1] as { patch: { general: { presets: ScenePreset[] } } };
    const presets = patch.patch.general.presets;
    expect(presets).toHaveLength(4);
    expect(presets[0]).toEqual(BUILTIN);
    expect(presets[1]).toMatchObject({ id: "custom-1", name: "更新后的预设" });
    expect(presets[2]).toMatchObject({ id: "new-1", name: "新导入" });
    expect(presets[3].id).toMatch(/^video-/);
    expect(presets[3].name).toBe("导入的内置");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已导入 3 个场景预设"));
  });

  it("imports an empty list and handles cancellation and errors", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setup({ import_presets: () => { calls += 1; if (calls === 1) return []; if (calls === 2) return null; throw { kind: "io", message: "导入失败" }; } });
    renderSection();
    await user.click(screen.getByRole("button", { name: "导入预设" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已导入 0 个场景预设"));
    expect(patchCalls()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "导入预设" }));
    await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已取消导入预设"));
    expect(patchCalls()).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "导入预设" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("导入场景预设失败：导入失败"));
  });
});
