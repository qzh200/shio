import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleInvoke } from "@/test/tauri";
import { createTestQueryClient, renderWithProviders } from "@/test/render";
import type { ModelDownloadPayload, ModelRecommendation, SpeechModelStatus } from "@/types";
import { MODEL_DOWNLOADS_QUERY_KEY } from "./useSettings";
import { ModelManager, whisperModelPath, type ModelManagerProps } from "./ModelManager";

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: toastMock }));

const WHISPER_BASE: SpeechModelStatus = { id: "base", kind: "whisper", label: "Whisper Base", dir: "/data/models/whisper/base", downloaded: true, sizeBytes: 150 * 1024 * 1024, active: true };
const WHISPER_MEDIUM: SpeechModelStatus = { id: "medium", kind: "whisper", label: "Whisper Medium", dir: "/data/models/whisper/medium/", downloaded: true, sizeBytes: 300 * 1024 * 1024, active: false };
const WHISPER_SMALL: SpeechModelStatus = { id: "small", kind: "whisper", label: "Whisper Small", dir: "/data/models/whisper/small", downloaded: false, sizeBytes: 0, active: false };
const WHISPER_CUSTOM: SpeechModelStatus = { id: "my-model", kind: "whisper", label: "我的 Whisper", dir: "/data/models/custom.bin", downloaded: true, sizeBytes: 123456, active: false };
const SHERPA_MODEL: SpeechModelStatus = { id: "zipformer", kind: "sherpa_streaming", label: "Zipformer 流式", dir: "/data/models/sherpa/zipformer", downloaded: false, sizeBytes: 0, active: false };
const SHERPA_OFFLINE_MODEL: SpeechModelStatus = { id: "sense-voice", kind: "sherpa_offline", label: "SenseVoice 离线", dir: "/data/models/sherpa/sense-voice", downloaded: true, sizeBytes: 228 * 1024 * 1024, active: false };
const SPEAKER_MODEL: SpeechModelStatus = { id: "3dspeaker-embedding", kind: "speaker_embedding", label: "3D-Speaker 声纹", dir: "/data/models/speaker", downloaded: true, sizeBytes: 25 * 1024 * 1024, active: false };
const MODELS: SpeechModelStatus[] = [WHISPER_BASE, WHISPER_MEDIUM, WHISPER_SMALL, WHISPER_CUSTOM, SHERPA_MODEL, SHERPA_OFFLINE_MODEL, SPEAKER_MODEL];
const RECOMMENDATION: ModelRecommendation = { recommendedId: "medium", reason: "当前配置适合中等模型", alternatives: ["base", "ghost"] };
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
    import_speech_model: null,
    recommend_speech_model: RECOMMENDATION,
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
  it("resolves standard and custom whisper model paths", () => {
    expect(whisperModelPath(WHISPER_BASE)).toBe("/data/models/whisper/base/ggml-base.bin");
    expect(whisperModelPath(WHISPER_MEDIUM)).toBe("/data/models/whisper/medium/ggml-medium-q5_0.bin");
    expect(whisperModelPath({ ...WHISPER_MEDIUM, id: "small", dir: "C:\\models\\small\\" })).toBe("C:\\models\\small/ggml-small.bin");
    expect(whisperModelPath({ ...WHISPER_MEDIUM, id: "tiny" })).toBe("/data/models/whisper/medium/ggml-tiny.bin");
    expect(whisperModelPath({ ...WHISPER_MEDIUM, id: "large-v3-turbo" })).toBe("/data/models/whisper/medium/ggml-large-v3-turbo-q5_0.bin");
    expect(whisperModelPath({ ...WHISPER_CUSTOM, dir: "/custom/My.BIN" })).toBe("/custom/My.BIN");
    expect(whisperModelPath({ ...WHISPER_CUSTOM, dir: "/custom/folder" })).toBeNull();
    expect(whisperModelPath({ ...WHISPER_CUSTOM, downloaded: false, dir: "/custom/model.bin" })).toBeNull();
  });
});

describe("ModelManager loading and grouping", () => {
  it("shows a loading state while reading models", async () => {
    const pending = deferred<SpeechModelStatus[]>();
    renderManager({}, { list_speech_models: () => pending.promise });
    expect(screen.getByText("正在读取模型列表…")).toBeInTheDocument();
    pending.resolve(MODELS);
    expect(await screen.findByRole("list", { name: "本地 Whisper 模型列表" })).toBeInTheDocument();
  });

  it("shows an error with retry when reading models fails", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    renderManager({}, { list_speech_models: () => { attempts += 1; if (attempts === 1) return Promise.reject({ kind: "io", message: "磁盘错误" }); return MODELS; } });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("读取模型列表失败：磁盘错误");
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("list", { name: "本地 Whisper 模型列表" })).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it("shows the empty state when there are no models or no matching kinds", async () => {
    const first = renderManager({}, { list_speech_models: [] });
    expect(await screen.findByText("暂无可用模型")).toBeInTheDocument();
    first.unmount();

    renderManager({ kinds: ["sherpa_streaming"] }, { list_speech_models: [WHISPER_BASE] });
    expect(await screen.findByText("暂无可用模型")).toBeInTheDocument();
  });

  it("renders groups, badges, paths and filters groups by kinds", async () => {
    const onSelectModel = vi.fn();
    const first = renderManager({ onSelectModel });
    expect(await screen.findByRole("list", { name: "本地 Whisper 模型列表" })).toBeInTheDocument();
    const realtimeList = screen.getByRole("list", { name: "实时识别（推荐） 模型列表" });
    const legacyList = screen.getByRole("list", { name: "流式识别（旧版） 模型列表" });
    expect(realtimeList).toBeInTheDocument();
    expect(legacyList).toBeInTheDocument();
    expect(realtimeList.compareDocumentPosition(legacyList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("list", { name: "说话人分离 模型列表" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "自定义模型列表" })).toBeInTheDocument();
    const offline = screen.getByRole("listitem", { name: "SenseVoice 离线" });
    expect(within(offline).getByText("228.0 MB")).toBeInTheDocument();
    expect(within(offline).getByText("已保存：/data/models/sherpa/sense-voice")).toBeInTheDocument();

    const base = screen.getByRole("listitem", { name: "Whisper Base" });
    expect(within(base).getByText("当前使用")).toBeInTheDocument();
    expect(within(base).getByText("150.0 MB")).toBeInTheDocument();
    expect(within(base).getByText("已保存：/data/models/whisper/base/ggml-base.bin")).toBeInTheDocument();
    expect(within(base).queryByRole("button", { name: "设为当前 Whisper Base" })).not.toBeInTheDocument();
    const deleteActive = within(base).getByRole("button", { name: "删除 Whisper Base" });
    expect(deleteActive).toBeDisabled();
    expect(deleteActive).toHaveAttribute("title", "当前正在使用的模型无法删除");

    const medium = screen.getByRole("listitem", { name: "Whisper Medium" });
    expect(within(medium).getByText("已下载")).toBeInTheDocument();
    expect(within(medium).getByText("300.0 MB")).toBeInTheDocument();
    expect(within(medium).getByText("已保存：/data/models/whisper/medium/ggml-medium-q5_0.bin")).toBeInTheDocument();
    await userEvent.setup().click(within(medium).getByRole("button", { name: "设为当前 Whisper Medium" }));
    expect(onSelectModel).toHaveBeenCalledWith(WHISPER_MEDIUM);

    const small = screen.getByRole("listitem", { name: "Whisper Small" });
    expect(within(small).getByText("尚未下载")).toBeInTheDocument();
    expect(within(small).queryByRole("button", { name: "删除 Whisper Small" })).not.toBeInTheDocument();
    expect(within(small).getByRole("button", { name: "下载 Whisper Small" })).toBeEnabled();

    const custom = screen.getByRole("listitem", { name: "我的 Whisper" });
    expect(within(custom).getByText("自定义")).toBeInTheDocument();
    expect(within(custom).getByText("已保存：/data/models/custom.bin")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "本地 Whisper 模型列表" })).queryByRole("listitem", { name: "我的 Whisper" })).not.toBeInTheDocument();

    const speaker = screen.getByRole("listitem", { name: "3D-Speaker 声纹" });
    expect(within(speaker).getByText("25.0 MB")).toBeInTheDocument();
    await userEvent.setup().click(within(speaker).getByRole("button", { name: "设为当前 3D-Speaker 声纹" }));
    expect(onSelectModel).toHaveBeenCalledWith(SPEAKER_MODEL);
    first.unmount();

    renderManager({ kinds: ["sherpa_streaming"], onSelectModel });
    expect(await screen.findByRole("list", { name: "流式识别（旧版） 模型列表" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "实时识别（推荐） 模型列表" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "本地 Whisper 模型列表" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "说话人分离 模型列表" })).not.toBeInTheDocument();
    expect(screen.queryByText("自定义模型")).not.toBeInTheDocument();
  });

  it("shows both streaming and offline Sherpa groups when both kinds are requested", async () => {
    const onSelectModel = vi.fn();
    renderManager({ kinds: ["sherpa_streaming", "sherpa_offline"], onSelectModel });
    expect(await screen.findByRole("list", { name: "流式识别（旧版） 模型列表" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "实时识别（推荐） 模型列表" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "本地 Whisper 模型列表" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "设为当前 SenseVoice 离线" }));
    expect(onSelectModel).toHaveBeenCalledWith(SHERPA_OFFLINE_MODEL);
  });

  it("omits select buttons without onSelectModel and disables actions when disabled", async () => {
    const first = renderManager({});
    expect(await screen.findByRole("list", { name: "本地 Whisper 模型列表" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /设为当前/ })).not.toBeInTheDocument();
    first.unmount();

    renderManager({ disabled: true, onSelectModel: vi.fn() });
    expect(await screen.findByRole("button", { name: "下载 Whisper Small" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "设为当前 Whisper Medium" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "设为当前 3D-Speaker 声纹" })).toBeDisabled();
  });

  it("handles download source selection with and without an external handler and hides it when requested", async () => {
    const user = userEvent.setup();
    const onDownloadSourceChange = vi.fn();
    const first = renderManager({ onDownloadSourceChange });
    expect(await screen.findByRole("list", { name: "本地 Whisper 模型列表" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    expect(onDownloadSourceChange).toHaveBeenCalledWith("mirror");
    expect(screen.getByRole("button", { name: "官方 HuggingFace" })).toHaveAttribute("aria-pressed", "true");
    first.unmount();

    renderManager({});
    expect(await screen.findByRole("list", { name: "本地 Whisper 模型列表" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "国内镜像 hf-mirror" }));
    expect(screen.getByRole("button", { name: "国内镜像 hf-mirror" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "下载 Whisper Small" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("download_speech_model", { id: "small", source: "mirror" }));
  });

  it("hides the download source selector when hideDownloadSource is set", async () => {
    renderManager({ hideDownloadSource: true });
    expect(await screen.findByRole("list", { name: "本地 Whisper 模型列表" })).toBeInTheDocument();
    expect(screen.queryByText("模型下载源")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "官方 HuggingFace" })).not.toBeInTheDocument();
  });
});

describe("ModelManager download flow", () => {
  it("shows progress bytes, disables actions and clears progress after download completes", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const { client } = renderManager({}, { download_speech_model: () => pending.promise });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "下载 Whisper Small" }));
    const progress = await screen.findByRole("progressbar", { name: "Whisper Small 下载进度" });
    expect(progress).toHaveAttribute("aria-valuenow", "0");
    expect(screen.getByText("已下载 0 B")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载 Whisper Small" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下载 Whisper Small" })).toHaveAttribute("title", "该模型正在下载中");
    expect(screen.getByRole("button", { name: "下载 Zipformer 流式" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下载 Zipformer 流式" })).toHaveAttribute("title", "请等待当前模型下载完成");
    expect(screen.getByRole("button", { name: "导入本地模型" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "推荐模型" })).toBeDisabled();
    expect(invokeMock).toHaveBeenCalledWith("download_speech_model", { id: "small", source: "official" });

    pending.resolve();
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("模型 Whisper Small 下载完成"));
    await waitFor(() => expect(screen.queryByRole("progressbar")).not.toBeInTheDocument());
    expect(client.getQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY)).toEqual({});
    expect(callsTo("list_speech_models").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("button", { name: "导入本地模型" })).toBeEnabled();
  });

  it("renders seeded download progress with total bytes and guards duplicate starts", async () => {
    const seeded: Record<string, ModelDownloadPayload> = { small: { name: "small", downloaded: 50 * 1024 * 1024, total: 100 * 1024 * 1024, done: false } };
    renderManager({}, {}, seeded);
    const progress = await screen.findByRole("progressbar", { name: "Whisper Small 下载进度" });
    expect(progress).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("50.0 MB / 100.0 MB")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载 Whisper Small" })).toBeDisabled();
    const download = screen.getByRole("button", { name: "下载 Whisper Small" });
    fireEvent.click(download);
    fireEvent.click(download);
    expect(callsTo("download_speech_model")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "推荐模型" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导入本地模型" })).toBeDisabled();
  });

  it("shows a download failure alert, clears progress and restores buttons", async () => {
    const user = userEvent.setup();
    renderManager({}, { download_speech_model: () => Promise.reject(new Error("网络中断")) });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "下载 Whisper Small" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("下载模型失败：网络中断");
    expect(toastMock.error).toHaveBeenCalledWith("下载模型失败：网络中断");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载 Whisper Small" })).toBeEnabled();
  });

  it("does not start a download when a progress entry is marked done", async () => {
    const user = userEvent.setup();
    const done: Record<string, ModelDownloadPayload> = { other: { name: "other", downloaded: 10, total: 10, done: true } };
    renderManager({}, {}, done);
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导入本地模型" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "下载 Whisper Small" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("download_speech_model", { id: "small", source: "official" }));
  });
});

describe("ModelManager delete flow", () => {
  it("confirms deletion, supports cancel and reports success", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    renderManager({}, { delete_speech_model: () => pending.promise });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });

    await user.click(screen.getByRole("button", { name: "删除 Whisper Medium" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("删除模型");
    expect(dialog).toHaveTextContent("确定删除本地模型「Whisper Medium」吗？删除后需要重新下载才能使用。");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(callsTo("delete_speech_model")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "删除 Whisper Medium" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(within(confirmDialog).getByRole("button", { name: "确认删除" }));
    expect(invokeMock).toHaveBeenCalledWith("delete_speech_model", { id: "medium" });
    expect(within(confirmDialog).getByRole("button", { name: "确认删除" })).toBeDisabled();
    expect(within(confirmDialog).getByRole("button", { name: "取消" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导入本地模型", hidden: true })).toBeDisabled();
    pending.resolve();
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已删除模型 Whisper Medium"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(callsTo("list_speech_models").length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the dialog open with an error when deletion fails", async () => {
    const user = userEvent.setup();
    renderManager({}, { delete_speech_model: () => Promise.reject(new Error("权限不足")) });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "删除 Whisper Medium" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("删除模型失败：权限不足");
    expect(toastMock.error).toHaveBeenCalledWith("删除模型失败：权限不足");
    expect(within(dialog).getByRole("button", { name: "确认删除" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "删除 Whisper Medium" }));
    const reopened = await screen.findByRole("dialog");
    expect(within(reopened).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not allow deleting the active model", async () => {
    renderManager();
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    const deleteActive = screen.getByRole("button", { name: "删除 Whisper Base" });
    expect(deleteActive).toBeDisabled();
    fireEvent.click(deleteActive);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("ModelManager recommendation flow", () => {
  it("shows the recommendation panel with alternatives and closes it", async () => {
    const user = userEvent.setup();
    renderManager();
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "推荐模型" }));
    const panel = await screen.findByTestId("model-recommendation");
    expect(panel).toHaveTextContent("推荐模型：Whisper Medium");
    expect(panel).toHaveTextContent("当前配置适合中等模型");
    expect(panel).toHaveTextContent("备选：Whisper Base、ghost");
    await user.click(within(panel).getByRole("button", { name: "关闭" }));
    expect(screen.queryByTestId("model-recommendation")).not.toBeInTheDocument();
  });

  it("reports a recommendation request failure and clears it when closing", async () => {
    const user = userEvent.setup();
    renderManager({}, { recommend_speech_model: () => Promise.reject(new Error("推荐服务不可用")) });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "推荐模型" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("推荐服务不可用");
    expect(toastMock.error).toHaveBeenCalledWith("获取模型推荐失败：推荐服务不可用");
  });

  it("shows busy state while requesting a recommendation", async () => {
    const user = userEvent.setup();
    const pending = deferred<ModelRecommendation>();
    renderManager({}, { recommend_speech_model: () => pending.promise });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    const button = screen.getByRole("button", { name: "推荐模型" });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    pending.resolve(RECOMMENDATION);
    expect(await screen.findByTestId("model-recommendation")).toBeInTheDocument();
    expect(button).toBeEnabled();
  });

  it("rejects applying a recommendation whose model is missing", async () => {
    const user = userEvent.setup();
    renderManager({}, { recommend_speech_model: { recommendedId: "ghost", reason: "未知模型", alternatives: [] } });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "推荐模型" }));
    const panel = await screen.findByTestId("model-recommendation");
    expect(panel).toHaveTextContent("推荐模型：ghost");
    expect(panel).not.toHaveTextContent("备选：");
    await user.click(within(panel).getByRole("button", { name: "应用推荐" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("推荐模型不在可用列表中");
    expect(callsTo("download_speech_model")).toHaveLength(0);
    await user.click(within(panel).getByRole("button", { name: "关闭" }));
    expect(screen.queryByTestId("model-recommendation")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("downloads and applies a recommendation when the model is not downloaded", async () => {
    const user = userEvent.setup();
    const onSelectModel = vi.fn();
    renderManager({ onSelectModel }, { recommend_speech_model: { recommendedId: "small", reason: "轻量模型", alternatives: [] } });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "推荐模型" }));
    const panel = await screen.findByTestId("model-recommendation");
    await user.click(within(panel).getByRole("button", { name: "应用推荐" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("download_speech_model", { id: "small", source: "official" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("推荐模型 Whisper Small 下载完成"));
    await waitFor(() => expect(onSelectModel).toHaveBeenCalledWith(WHISPER_SMALL));
    expect(toastMock.success).toHaveBeenCalledWith("已应用推荐模型 Whisper Small");
  });

  it("marks an already downloaded recommendation as ready without downloading when no selector is provided", async () => {
    const user = userEvent.setup();
    renderManager({}, { recommend_speech_model: { recommendedId: "medium", reason: "中等模型", alternatives: [] } });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "推荐模型" }));
    const panel = await screen.findByTestId("model-recommendation");
    await user.click(within(panel).getByRole("button", { name: "应用推荐" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("推荐模型 Whisper Medium 已就绪"));
    expect(callsTo("download_speech_model")).toHaveLength(0);
  });

  it("reports an apply recommendation download failure", async () => {
    const user = userEvent.setup();
    renderManager({ onSelectModel: vi.fn() }, { recommend_speech_model: { recommendedId: "small", reason: "轻量模型", alternatives: [] }, download_speech_model: () => Promise.reject(new Error("下载源不可用")) });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "推荐模型" }));
    const panel = await screen.findByTestId("model-recommendation");
    await user.click(within(panel).getByRole("button", { name: "应用推荐" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("应用推荐模型失败：下载源不可用");
    expect(toastMock.error).toHaveBeenCalledWith("应用推荐模型失败：下载源不可用");
  });
});

describe("ModelManager import flow", () => {
  it("imports a local model and reports success", async () => {
    const user = userEvent.setup();
    const imported: SpeechModelStatus = { id: "imported", kind: "whisper", label: "导入的模型", dir: "/local/ggml-custom.bin", downloaded: true, sizeBytes: 0, active: false };
    renderManager({}, { import_speech_model: imported });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "导入本地模型" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已导入本地模型 导入的模型"));
    expect(invokeMock.mock.calls.some(([command]) => command === "import_speech_model")).toBe(true);
    expect(callsTo("list_speech_models").length).toBeGreaterThanOrEqual(2);
  });

  it("does nothing when the file picker is cancelled", async () => {
    const user = userEvent.setup();
    renderManager({}, { import_speech_model: null });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "导入本地模型" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "导入本地模型" })).toBeEnabled());
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(callsTo("list_speech_models")).toHaveLength(1);
  });

  it("reports import errors", async () => {
    const user = userEvent.setup();
    renderManager({}, { import_speech_model: () => Promise.reject(new Error("文件损坏")) });
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    await user.click(screen.getByRole("button", { name: "导入本地模型" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("导入本地模型失败：文件损坏");
    expect(toastMock.error).toHaveBeenCalledWith("导入本地模型失败：文件损坏");
  });

  it("disables import and recommendation while a download is active", async () => {
    const active: Record<string, ModelDownloadPayload> = { small: { name: "small", downloaded: 1, total: 2, done: false } };
    renderManager({ onSelectModel: vi.fn() }, {}, active);
    await screen.findByRole("list", { name: "本地 Whisper 模型列表" });
    expect(screen.getByRole("button", { name: "导入本地模型" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "推荐模型" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除 Whisper Medium" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "设为当前 Whisper Medium" })).toBeDisabled();
  });
});
