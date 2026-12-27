import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { ModelDownloadPayload, SpeechModelStatus } from "@/types";
import { MODEL_DOWNLOADS_QUERY_KEY } from "./useSettings";
import { ModelManager, whisperModelPath, type ModelManagerProps } from "./ModelManager";

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: toastMock }));

const WHISPER_TURBO: SpeechModelStatus = { id: "large-v3-turbo", kind: "whisper", label: "Large v3 Turbo · 高精度 · 547 MB", dir: "/data/models", downloaded: true, sizeBytes: 547 * 1024 * 1024, active: true };
const WHISPER_TURBO_IDLE: SpeechModelStatus = { ...WHISPER_TURBO, active: false };
const SENSE_VOICE: SpeechModelStatus = { id: "sense-voice", kind: "sherpa_offline", label: "SenseVoice 实时（中英日韩粤）· 推荐 · 228 MB", dir: "/data/models/sherpa/sense-voice", downloaded: false, sizeBytes: 0, active: false };
const SENSE_VOICE_DOWNLOADED: SpeechModelStatus = { ...SENSE_VOICE, downloaded: true, sizeBytes: 228 * 1024 * 1024 };
const MODELS: SpeechModelStatus[] = [WHISPER_TURBO, SENSE_VOICE];
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function setupHandlers(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    list_speech_models: MODELS,
    download_speech_model: undefined,
    delete_speech_model: undefined,
    ...overrides,
  }));
}
function renderManager(props: Partial<ModelManagerProps> = {}, overrides: Record<string, unknown> = {}, downloads?: Record<string, ModelDownloadPayload>) {
  setupHandlers(overrides);
  const client = createTestQueryClient();
  if (downloads) client.setQueryData(MODEL_DOWNLOADS_QUERY_KEY, downloads);
  return { ...renderWithProviders(<ModelManager downloadSource="official" {...props} />, { client }), client };
}
const callsTo = (command: string) => invokeMock.mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  invokeMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  bus.reset();
});

describe("whisperModelPath", () => {
  it("resolves the large-v3-turbo file inside the models directory", () => {
    expect(whisperModelPath(WHISPER_TURBO)).toBe("/data/models/ggml-large-v3-turbo-q5_0.bin");
    expect(whisperModelPath({ ...WHISPER_TURBO, dir: "C:\\models\\" })).toBe("C:\\models/ggml-large-v3-turbo-q5_0.bin");
    expect(whisperModelPath({ ...WHISPER_TURBO, id: "small" })).toBeNull();
  });
});

describe("ModelManager cards", () => {
  it("shows a loading state while reading models", async () => {
    const pending = deferred<SpeechModelStatus[]>();
    renderManager({}, { list_speech_models: () => pending.promise });
    expect(screen.getByText("正在读取模型列表…")).toBeInTheDocument();
    pending.resolve(MODELS);
    expect(await screen.findByRole("list", { name: "模型列表" })).toBeInTheDocument();
  });

  it("shows an error with retry when reading models fails", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    renderManager({}, { list_speech_models: () => { attempts += 1; if (attempts === 1) return Promise.reject({ kind: "io", message: "磁盘错误" }); return MODELS; } });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("读取模型列表失败：磁盘错误");
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("list", { name: "模型列表" })).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it("shows the empty state when there are no models or no matching kinds", async () => {
    const first = renderManager({}, { list_speech_models: [] });
    expect(await screen.findByText("暂无可用模型")).toBeInTheDocument();
    first.unmount();

    renderManager({ kinds: ["whisper"] }, { list_speech_models: [SENSE_VOICE] });
    expect(await screen.findByText("暂无可用模型")).toBeInTheDocument();
  });

  it("renders both cards with labels, sizes, status and selects a downloaded model", async () => {
    const user = userEvent.setup();
    const onSelectModel = vi.fn();
    const first = renderManager({ onSelectModel });
    const list = await screen.findByRole("list", { name: "模型列表" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);

    const whisper = within(list).getByRole("listitem", { name: WHISPER_TURBO.label });
    expect(within(whisper).getByText("当前使用")).toBeInTheDocument();
    expect(within(whisper).getByText("547.0 MB")).toBeInTheDocument();
    expect(within(whisper).getByText("已保存：/data/models/ggml-large-v3-turbo-q5_0.bin")).toBeInTheDocument();
    expect(within(whisper).queryByRole("button", { name: `设为当前 ${WHISPER_TURBO.label}` })).not.toBeInTheDocument();
    const deleteActive = within(whisper).getByRole("button", { name: `删除 ${WHISPER_TURBO.label}` });
    expect(deleteActive).toBeDisabled();
    expect(deleteActive).toHaveAttribute("title", "当前正在使用的模型无法删除");

    const senseVoice = within(list).getByRole("listitem", { name: SENSE_VOICE.label });
    expect(within(senseVoice).getByText("尚未下载")).toBeInTheDocument();
    expect(within(senseVoice).queryByRole("button", { name: `删除 ${SENSE_VOICE.label}` })).not.toBeInTheDocument();
    expect(within(senseVoice).getByRole("button", { name: `下载 ${SENSE_VOICE.label}` })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "推荐模型" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "导入本地模型" })).not.toBeInTheDocument();
    expect(screen.queryByText("模型下载源")).not.toBeInTheDocument();
    first.unmount();

    const idle = renderManager({ onSelectModel }, { list_speech_models: [WHISPER_TURBO_IDLE, SENSE_VOICE_DOWNLOADED] });
    const idleList = await screen.findByRole("list", { name: "模型列表" });
    const downloadedWhisper = within(idleList).getByRole("listitem", { name: WHISPER_TURBO_IDLE.label });
    expect(within(downloadedWhisper).getByText("已下载")).toBeInTheDocument();
    await user.click(within(downloadedWhisper).getByRole("button", { name: `设为当前 ${WHISPER_TURBO_IDLE.label}` }));
    expect(onSelectModel).toHaveBeenCalledWith(WHISPER_TURBO_IDLE);
    const downloadedSense = within(idleList).getByRole("listitem", { name: SENSE_VOICE.label });
    expect(within(downloadedSense).getByText("已保存：/data/models/sherpa/sense-voice")).toBeInTheDocument();
    expect(within(downloadedSense).getByText("228.0 MB")).toBeInTheDocument();
    idle.unmount();
  });

  it("filters cards by kinds", async () => {
    const first = renderManager({ kinds: ["whisper"] });
    const whisperList = await screen.findByRole("list", { name: "模型列表" });
    expect(within(whisperList).getAllByRole("listitem")).toHaveLength(1);
    expect(within(whisperList).getByRole("listitem", { name: WHISPER_TURBO.label })).toBeInTheDocument();
    expect(within(whisperList).queryByRole("listitem", { name: SENSE_VOICE.label })).not.toBeInTheDocument();
    first.unmount();

    renderManager({ kinds: ["sherpa_offline"] });
    const sherpaList = await screen.findByRole("list", { name: "模型列表" });
    expect(within(sherpaList).getByRole("listitem", { name: SENSE_VOICE.label })).toBeInTheDocument();
    expect(within(sherpaList).queryByRole("listitem", { name: WHISPER_TURBO.label })).not.toBeInTheDocument();
  });

  it("omits select buttons without onSelectModel and disables actions when disabled", async () => {
    const first = renderManager({});
    expect(await screen.findByRole("list", { name: "模型列表" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /设为当前/ })).not.toBeInTheDocument();
    first.unmount();

    renderManager({ disabled: true, onSelectModel: vi.fn() }, { list_speech_models: [WHISPER_TURBO_IDLE, SENSE_VOICE] });
    expect(await screen.findByRole("button", { name: `下载 ${SENSE_VOICE.label}` })).toBeDisabled();
    expect(screen.getByRole("button", { name: `设为当前 ${WHISPER_TURBO_IDLE.label}` })).toBeDisabled();
  });
});

describe("ModelManager download flow", () => {
  it("downloads with the configured source, shows progress and clears it after completion", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const { client } = renderManager({}, { download_speech_model: () => pending.promise });
    await screen.findByRole("list", { name: "模型列表" });
    await user.click(screen.getByRole("button", { name: `下载 ${SENSE_VOICE.label}` }));
    const progress = await screen.findByRole("progressbar", { name: `${SENSE_VOICE.label} 下载进度` });
    expect(progress).toHaveAttribute("aria-valuenow", "0");
    expect(screen.getByText("已下载 0 B")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `下载 ${SENSE_VOICE.label}` })).toBeDisabled();
    expect(screen.getByRole("button", { name: `下载 ${SENSE_VOICE.label}` })).toHaveAttribute("title", "该模型正在下载中");
    expect(screen.getByRole("button", { name: `删除 ${WHISPER_TURBO.label}` })).toBeDisabled();
    expect(invokeMock).toHaveBeenCalledWith("download_speech_model", { id: "sense-voice", source: "official" });

    pending.resolve();
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(`模型 ${SENSE_VOICE.label} 下载完成`));
    await waitFor(() => expect(screen.queryByRole("progressbar")).not.toBeInTheDocument());
    expect(client.getQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY)).toEqual({});
    expect(callsTo("list_speech_models").length).toBeGreaterThanOrEqual(2);
  });

  it("uses the mirror source when downloadSource is mirror", async () => {
    const user = userEvent.setup();
    renderManager({ downloadSource: "mirror" }, { list_speech_models: [WHISPER_TURBO_IDLE, SENSE_VOICE] });
    await screen.findByRole("list", { name: "模型列表" });
    await user.click(screen.getByRole("button", { name: `下载 ${SENSE_VOICE.label}` }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("download_speech_model", { id: "sense-voice", source: "mirror" }));
  });

  it("renders seeded download progress with total bytes and guards duplicate starts", async () => {
    const seeded: Record<string, ModelDownloadPayload> = { "sense-voice": { name: "sense-voice", downloaded: 50 * 1024 * 1024, total: 100 * 1024 * 1024, done: false } };
    renderManager({ onSelectModel: vi.fn() }, { list_speech_models: [WHISPER_TURBO_IDLE, SENSE_VOICE] }, seeded);
    const progress = await screen.findByRole("progressbar", { name: `${SENSE_VOICE.label} 下载进度` });
    expect(progress).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("50.0 MB / 100.0 MB")).toBeInTheDocument();
    const download = screen.getByRole("button", { name: `下载 ${SENSE_VOICE.label}` });
    expect(download).toBeDisabled();
    fireEvent.click(download);
    fireEvent.click(download);
    expect(callsTo("download_speech_model")).toHaveLength(0);
    expect(screen.getByRole("button", { name: `设为当前 ${WHISPER_TURBO_IDLE.label}` })).toBeDisabled();
    expect(screen.getByRole("button", { name: `删除 ${WHISPER_TURBO_IDLE.label}` })).toBeDisabled();
  });

  it("shows a download failure alert, clears progress and restores buttons", async () => {
    const user = userEvent.setup();
    renderManager({}, { download_speech_model: () => Promise.reject(new Error("网络中断")) });
    await screen.findByRole("list", { name: "模型列表" });
    await user.click(screen.getByRole("button", { name: `下载 ${SENSE_VOICE.label}` }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("下载模型失败：网络中断");
    expect(toastMock.error).toHaveBeenCalledWith("下载模型失败：网络中断");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: `下载 ${SENSE_VOICE.label}` })).toBeEnabled();
  });

  it("does not start a download when a progress entry is marked done", async () => {
    const user = userEvent.setup();
    const done: Record<string, ModelDownloadPayload> = { other: { name: "other", downloaded: 10, total: 10, done: true } };
    renderManager({}, {}, done);
    await screen.findByRole("list", { name: "模型列表" });
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: `下载 ${SENSE_VOICE.label}` }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("download_speech_model", { id: "sense-voice", source: "official" }));
  });
});

describe("ModelManager delete flow", () => {
  it("confirms deletion, supports cancel and reports success", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    renderManager({}, { delete_speech_model: () => pending.promise, list_speech_models: [WHISPER_TURBO_IDLE, SENSE_VOICE_DOWNLOADED] });
    await screen.findByRole("list", { name: "模型列表" });

    await user.click(screen.getByRole("button", { name: `删除 ${SENSE_VOICE.label}` }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("删除模型");
    expect(dialog).toHaveTextContent(`确定删除本地模型「${SENSE_VOICE.label}」吗？删除后需要重新下载才能使用。`);
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(callsTo("delete_speech_model")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: `删除 ${SENSE_VOICE.label}` }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(within(confirmDialog).getByRole("button", { name: "确认删除" }));
    expect(invokeMock).toHaveBeenCalledWith("delete_speech_model", { id: "sense-voice" });
    expect(within(confirmDialog).getByRole("button", { name: "确认删除" })).toBeDisabled();
    expect(within(confirmDialog).getByRole("button", { name: "取消" })).toBeDisabled();
    pending.resolve();
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(`已删除模型 ${SENSE_VOICE.label}`));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(callsTo("list_speech_models").length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the dialog open with an error when deletion fails", async () => {
    const user = userEvent.setup();
    renderManager({}, { delete_speech_model: () => Promise.reject(new Error("权限不足")), list_speech_models: [WHISPER_TURBO_IDLE, SENSE_VOICE_DOWNLOADED] });
    await screen.findByRole("list", { name: "模型列表" });
    await user.click(screen.getByRole("button", { name: `删除 ${SENSE_VOICE.label}` }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("删除模型失败：权限不足");
    expect(toastMock.error).toHaveBeenCalledWith("删除模型失败：权限不足");
    expect(within(dialog).getByRole("button", { name: "确认删除" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: `删除 ${SENSE_VOICE.label}` }));
    const reopened = await screen.findByRole("dialog");
    expect(within(reopened).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not allow deleting the active model", async () => {
    renderManager();
    await screen.findByRole("list", { name: "模型列表" });
    const deleteActive = screen.getByRole("button", { name: `删除 ${WHISPER_TURBO.label}` });
    expect(deleteActive).toBeDisabled();
    fireEvent.click(deleteActive);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
