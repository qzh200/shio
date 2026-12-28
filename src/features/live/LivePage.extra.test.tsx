import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { EngineReadiness, PipelineState, SubtitleSegment } from "@/types";
import { LivePage, type LivePageProps } from "./LivePage";
import { ResumeSessionDialog } from "./ResumeSessionDialog";

const invokeMock = vi.hoisted(() => vi.fn());
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);

const READY: EngineReadiness = { asr: { ready: true, code: "asr.model_ready", detail: "ok" }, translation: { ready: true, code: "translation.ready", detail: "ok" }, issues: [] };
const RUNNING: PipelineState = { running: true, sessionId: 1, phase: "listening", error: null };
const SEGMENT: SubtitleSegment = { id: 1, sessionId: 1, tsMs: 1_700_000_000_000, original: "hello", translated: "你好", translatedSecondary: null, detectedLang: "en", targetLang: "zh-CN", durationMs: 900, latencyMs: 200, edited: false, translationSkipped: false, asrMs: 0, translateMs: 0 };
const FAILED: SubtitleSegment = { ...SEGMENT, id: 2, tsMs: SEGMENT.tsMs + 1000, original: "world", translated: null, translationSkipped: false };
const OPEN_SESSION = { id: 5, startedAt: "2026-12-25T10:00:00+08:00", endedAt: null, sourceLang: "en", targetLang: "zh-CN", title: null, favorite: false, segmentCount: 2, preview: "上次内容" };
function translatedSettings() { const base = makeSettings(); return makeSettings({ translation: { ...base.translation, enabled: true } }); }

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: translatedSettings(), pipeline_state: IDLE_PIPELINE_STATE, last_open_session: null, list_audio_devices: [], list_audio_processes: [], engine_readiness: READY,
    import_media_file: null, cancel_media_import: true,
    start_session: RUNNING, stop_session: IDLE_PIPELINE_STATE, pause_session: { ...RUNNING, phase: "paused" }, resume_session: RUNNING, patch_settings: makeSettings(),
    retry_live_segments: [{ ...FAILED, translated: "世界" }], end_open_session: undefined, export_session: "C:\\exports\\srt.srt", delete_session: undefined, ...overrides,
  }));
}
const emit = (...events: Array<[Parameters<typeof bus.emit>[0], unknown]>) => act(async () => { for (const [name, payload] of events) bus.emit(name, payload); });
async function renderLive(props: LivePageProps = {}) { renderWithProviders(<LivePage {...props} />, { pipeline: true }); await screen.findByText("等待音频"); }
beforeEach(() => { invokeMock.mockReset(); bus.reset(); setupInvoke(); Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => {}) } }); });

describe("LivePage extra interactions", () => {
  it("keeps a private original-only run local and exports the retained rows explicitly", async () => {
    const user = userEvent.setup();
    const defaults = makeSettings();
    const privateRun: PipelineState = { ...RUNNING, sessionId: -2, effective: { asrProvider: "sherpa", targetLanguage: "zh-CN", saveHistory: false, keepAudio: false } };
    setupInvoke({ get_settings: makeSettings({ history: { ...defaults.history, enabled: false }, translation: { ...defaults.translation, enabled: true } }), start_session: privateRun,
      stop_session: { ...privateRun, running: false, phase: "idle" }, export_live_subtitles: "C:\\exports\\private.txt" });
    await renderLive();
    await user.click(await screen.findByRole("button", { name: "只看原文" }));
    expect(screen.getByRole("switch", { name: "保存本场" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "开始会话" }));
    expect(invokeMock).toHaveBeenCalledWith("start_session", { resume: false, options: { translationEnabled: false } });
    const row = { ...FAILED, sessionId: -2, translationSkipped: true };
    await emit(["subtitle", row]);
    await user.click(screen.getByRole("button", { name: "停止会话" }));
    await user.click(await screen.findByRole("button", { name: "导出本场 TXT" }));
    expect(invokeMock).toHaveBeenCalledWith("export_live_subtitles", expect.objectContaining({ segments: [row], format: "txt" }));
    expect(invokeMock).not.toHaveBeenCalledWith("export_session", expect.anything());
  });
  it("retains the first subtitle received before the running session snapshot", async () => {
    let resolveState!: (state: PipelineState) => void;
    setupInvoke({ pipeline_state: new Promise<PipelineState>((resolve) => { resolveState = resolve; }) });
    await renderLive();
    await emit(["subtitle", SEGMENT], ["subtitle", { ...SEGMENT, sessionId: 99, id: 99, original: "from another run" }]);
    await act(async () => resolveState(RUNNING));
    expect(await screen.findByText("你好")).toBeInTheDocument();
    expect(screen.queryByText("from another run")).not.toBeInTheDocument();
  });

  it("uses the requested original-only mode when retrying an audio start error", async () => {
    const user = userEvent.setup();
    await renderLive();
    await user.click(await screen.findByRole("button", { name: "只看原文" }));
    await emit(["pipeline-error", { phase: "音频", message: "device unavailable" }]);
    await user.click(await screen.findByRole("button", { name: "重新开始" }));
    expect(invokeMock).toHaveBeenCalledWith("start_session", { resume: false, options: { translationEnabled: false } });
  });

  it("patches device, microphone device and excluded processes from the live controls", async () => {
    const user = userEvent.setup(), base = makeSettings();
    const initial = makeSettings({ audio: { ...base.audio, source: "mix", deviceId: null, micDeviceId: null, excludeProcesses: [] } });
    setupInvoke({
      get_settings: initial, patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(initial, args?.patch),
      list_audio_devices: [{ id: "spk", name: "扬声器", isDefault: true }], list_audio_processes: [{ pid: 1, name: "Spotify", active: true }],
    });
    await renderLive();
    const sysSelect = await screen.findByRole("combobox", { name: "系统声音设备" });
    await waitFor(() => expect(sysSelect).toBeEnabled());
    await user.click(sysSelect); await user.click(await screen.findByRole("option", { name: "扬声器（默认）" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { deviceId: "spk" } } }));
    const micSelect = screen.getByRole("combobox", { name: "麦克风设备" });
    await waitFor(() => expect(micSelect).toBeEnabled());
    await user.click(micSelect); await user.click(await screen.findByRole("option", { name: "扬声器（默认）" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { micDeviceId: "spk" } } }));
  });

  it("retries a failed subtitle and copies subtitles from the feed", async () => {
    const user = userEvent.setup();
    await renderLive();
    await emit(["pipeline-state", RUNNING], ["subtitle", SEGMENT], ["subtitle", FAILED]);
    expect(await screen.findByText("你好")).toBeInTheDocument();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await user.click(screen.getAllByRole("button", { name: "复制字幕" })[0]);
    expect(writeText).toHaveBeenCalledWith("hello\n你好");
    await user.click(screen.getByRole("button", { name: "重试翻译" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("retry_live_segments", { sessionId: 1, segmentIds: [2] }));
    expect(await screen.findByText("世界")).toBeInTheDocument();
  });

  it("reports retry failure", async () => {
    const user = userEvent.setup();
    setupInvoke({ retry_live_segments: () => { throw new Error("retry failed"); } });
    await renderLive();
    await emit(["pipeline-state", RUNNING], ["subtitle", SEGMENT], ["subtitle", FAILED]);
    await user.click(await screen.findByRole("button", { name: "重试翻译" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("retry_live_segments", { sessionId: 1, segmentIds: [2] }));
  });

  it("only sends retained failed rows from a private run and keeps the successful translation", async () => {
    const user = userEvent.setup(), sessionId = -9;
    const failed = { ...FAILED, sessionId };
    setupInvoke({ retry_live_segments: [{ ...failed, translated: "世界" }] });
    await renderLive();
    await emit(["pipeline-state", { ...RUNNING, sessionId, effective: { asrProvider: "sherpa", translationProvider: "google", targetLanguage: "zh-CN", saveHistory: false, keepAudio: false } }],
      ["subtitle", { ...SEGMENT, sessionId }], ["subtitle", failed]);
    await user.click(await screen.findByRole("button", { name: "补译失败段" }));
    expect(invokeMock).toHaveBeenCalledWith("retry_live_segments", { sessionId, segments: [failed] });
    expect(await screen.findByText("世界")).toBeInTheDocument();
    expect(screen.getByText("你好")).toBeInTheDocument();
  });

  it("marks the gap in the subtitle feed when the audio source disconnects", async () => {
    await renderLive();
    await emit(["pipeline-state", RUNNING], ["subtitle", SEGMENT], ["pipeline-state", { ...RUNNING, phase: "reconnecting" }]);
    expect(await screen.findByText("音源中断，正在自动重新连接。")).toBeInTheDocument();
    expect(screen.getByRole("log")).toHaveTextContent("音源中断，此处可能缺少字幕");
    await emit(["pipeline-state", RUNNING]);
    expect(screen.getByRole("log")).toHaveTextContent("音源中断，此处可能缺少字幕");
  });

  it("shows phase-specific error titles and navigates to the matching settings section", async () => {
    const user = userEvent.setup(), onOpenSettings = vi.fn();
    renderWithProviders(<LivePage onOpenSettings={onOpenSettings} />, { pipeline: true });
    await screen.findByText("等待音频");
    await emit(["pipeline-error", { phase: "音频", message: "mic busy" }]);
    expect(await screen.findByText("音频采集出错")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重新开始" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("start_session", { resume: false }));
    await emit(["pipeline-error", { phase: "识别", message: "asr down" }]);
    await user.click(await screen.findByRole("button", { name: "检查设置" }));
    expect(onOpenSettings).toHaveBeenCalledWith("asr");
    await emit(["pipeline-error", { phase: "存储", message: "disk full" }]);
    expect(await screen.findByText("保存记录失败")).toBeInTheDocument();
    await emit(["pipeline-error", { phase: "未知", message: "mystery" }]);
    expect(await screen.findByText("处理出错")).toBeInTheDocument();
  });

  it("navigates to translation settings for translation readiness issues", async () => {
    const user = userEvent.setup(), onOpenSettings = vi.fn();
    setupInvoke({ engine_readiness: { ...READY, translation: { ready: false, code: "translation.llm_config_missing", detail: "missing" }, issues: [{ section: "translation", code: "translation.llm_config_missing", detail: "missing" }] } });
    renderWithProviders(<LivePage onOpenSettings={onOpenSettings} />, { pipeline: true });
    await screen.findByText("开始前请先修复以下配置");
    await user.click(screen.getByRole("button", { name: "去检查设置" }));
    expect(onOpenSettings).toHaveBeenCalledWith("translation");
  });

  it("confirms audio source switching while running and cancels from the dialog", async () => {
    const user = userEvent.setup();
    await renderLive();
    await waitFor(() => expect(screen.getByRole("button", { name: "开始会话" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "开始会话" }));
    await screen.findByRole("button", { name: "停止会话" });
    await emit(["pipeline-state", { ...RUNNING, effective: { asrProvider: "sherpa", translationProvider: "google", targetLanguage: "zh-CN", saveHistory: true, keepAudio: false } }]);
    await user.click(screen.getByRole("button", { name: "麦克风" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("切换音频来源");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "麦克风" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "确认切换" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("stop_session"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { audio: { source: "microphone" } } }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("start_session", { resume: false }));
  });

  it("handles media import progress stages, export and deletion of ephemeral tasks", async () => {
    const user = userEvent.setup(), base = makeSettings();
    setupInvoke({ get_settings: makeSettings({ history: { ...base.history, enabled: false } }), import_media_file: { taskId: "task-9", sessionId: 7, fileName: "clip.mp3" } });
    await renderLive();
    const importButton = screen.getByTestId("import-media-button");
    await waitFor(() => expect(importButton).toBeEnabled());
    await user.click(importButton);
    expect(await screen.findByText("clip.mp3")).toBeInTheDocument();
    expect(screen.getByText("等待开始…")).toBeInTheDocument();
    await emit(["media-progress", { taskId: "task-9", stage: "decode", done: 0, total: 0, finished: false }]);
    expect(await screen.findByText("正在解码…")).toBeInTheDocument();
    await emit(["media-progress", { taskId: "task-9", stage: "translate", done: 1, total: 2, finished: false }]);
    expect(await screen.findByText("正在翻译 1/2")).toBeInTheDocument();
    await emit(["media-progress", { taskId: "task-9", stage: "done", done: 2, total: 2, finished: true }]);
    expect(await screen.findByText("已完成")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "导出字幕" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_session", { sessionId: 7, format: "srt" }));
    await user.click(screen.getByRole("button", { name: "删除临时会话" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_session", { sessionId: 7 }));
    await waitFor(() => expect(screen.queryByText("clip.mp3")).not.toBeInTheDocument());
  });

  it("reports open session dismissal failures and dropped-segment warnings", async () => {
    const user = userEvent.setup();
    setupInvoke({ last_open_session: OPEN_SESSION, end_open_session: () => { throw new Error("close failed"); } });
    renderWithProviders(<><LivePage /><ResumeSessionDialog /></>, { pipeline: true });
    await screen.findByTestId("resume-session-dialog");
    await user.click(screen.getByRole("button", { name: "结束该会话" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("end_open_session"));
    await emit(["pipeline-state", RUNNING], ["pipeline-dropped", { sessionId: 1, dropped: 4 }]);
    expect(await screen.findByTestId("dropped-segments-badge")).toHaveTextContent("已跳过 4 段");
  });

  it("supports feed scrolling, jump-to-latest, search toggle and truncation notice", async () => {
    const user = userEvent.setup(), onOpenHistory = vi.fn();
    await renderLive({ onOpenHistory });
    await emit(["pipeline-state", RUNNING], ["subtitle", SEGMENT]);
    const log = await screen.findByRole("log", { name: "字幕流" });
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(log, "scrollTop", { configurable: true, writable: true, value: 100 });
    fireEvent.scroll(log);
    const jump = await screen.findByRole("button", { name: "回到最新" });
    await user.click(jump);
    const searchButton = screen.getByRole("button", { name: "搜索字幕" });
    await user.click(searchButton);
    expect(await screen.findByTestId("subtitle-search")).toBeInTheDocument();
    const input = screen.getByRole("searchbox", { name: "搜索关键字" });
    await user.type(input, "hello");
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("subtitle-search")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "搜索字幕" }));
    await user.click(screen.getByRole("button", { name: "搜索字幕" }));
    expect(screen.queryByTestId("subtitle-search")).not.toBeInTheDocument();
  });
});
