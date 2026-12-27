import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { SessionSearchResult, SessionSummary, SubtitleSegment } from "@/types";
import { HistoryPage } from "./HistoryPage";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), loading: vi.fn(() => "toast-id") }));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: toastMock }));

const SETTINGS = makeSettings();
const SESSION: SessionSummary = { id: 1, startedAt: "2026-12-25T10:00:00+08:00", endedAt: "2026-12-25T10:05:00+08:00", sourceLang: "en", targetLang: "zh-CN", title: "产品晨会", titleAuto: false, favorite: false, segmentCount: 2, preview: "hello" };
const SECOND_SESSION: SessionSummary = { ...SESSION, id: 2, startedAt: "2026-12-24T09:00:00+08:00", title: "设计评审", preview: "design" };
const RUNNING = { running: true, sessionId: 1, phase: "listening", error: null };
const ACTIVE_MSG = "会话进行中，请先停止后再删除";
const CLEAR_MSG = "会话进行中，请先停止后再清空";

function seg(id: number, overrides: Partial<SubtitleSegment> = {}): SubtitleSegment {
  return { id, sessionId: 1, tsMs: Date.parse("2026-12-25T10:00:01+08:00") + (id - 11) * 4000, original: "hello", translated: "你好", translatedSecondary: null, detectedLang: "en", targetLang: "zh-CN", durationMs: 800, latencyMs: 320, translatedExtra: [], edited: false, translationSkipped: false, asrMs: 0, translateMs: 0, ...overrides };
}
const SEGMENTS: SubtitleSegment[] = [seg(11), seg(12, { original: "world", translated: null, latencyMs: 1800, durationMs: 700 })];
const ONE: Record<string, unknown> = { list_sessions_page: { items: [SESSION], total: 1 }, session_segments: SEGMENTS };
const TWO: Record<string, unknown> = { list_sessions_page: { items: [SESSION, SECOND_SESSION], total: 2 }, session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? SEGMENTS : []) };
function manySegments(count: number, startId = 1): SubtitleSegment[] { return Array.from({ length: count }, (_, index) => seg(startId + index)); }

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: SETTINGS, pipeline_state: IDLE_PIPELINE_STATE, last_open_session: null,
    list_sessions_page: { items: [], total: 0 }, session_segments: [], session_audio_path: null, search_history: [],
    update_segment: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], ...args, edited: true }),
    retranslate_segment: (args?: Record<string, unknown>) => ({ ...SEGMENTS[1], id: Number(args?.segmentId ?? 12), translated: "重译译文" }),
    retranslate_segments: 1, retranslate_session: 1, cancel_retranslate: true,
    delete_segment: null, delete_segments: (args?: Record<string, unknown>) => (Array.isArray(args?.ids) ? args.ids.length : 0),
    delete_session: null, delete_sessions: (args?: Record<string, unknown>) => (Array.isArray(args?.ids) ? args.ids.length : 0),
    clear_history: null, rename_session: null, set_session_favorite: null,
    export_session: "C:\\exports\\out.md", export_sessions: "C:\\exports\\selected.zip", export_session_audio: "C:\\exports\\audio.wav",
    ...overrides,
  }));
}
async function openPage(overrides: Record<string, unknown> = ONE, waitText: string | null = "你好") {
  setupInvoke(overrides);
  const user = userEvent.setup();
  renderWithProviders(<HistoryPage />, { pipeline: true });
  if (waitText) await screen.findAllByText(waitText);
  return user;
}
async function emit(name: "pipeline-state" | "subtitle" | "subtitle-interim" | "retranslate-progress", payload: unknown) {
  await act(async () => { bus.emit(name, payload); });
}
function commandCalls(command: string) { return invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args); }

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  for (const mock of Object.values(toastMock)) mock.mockClear();
  setupInvoke();
});

describe("HistoryPage core", () => {
  it("renders the empty state with an optional live CTA", async () => {
    const onOpenLive = vi.fn(), user = userEvent.setup(), { unmount } = renderWithProviders(<HistoryPage onOpenLive={onOpenLive} />, { pipeline: true });
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    expect(screen.getByTestId("history-empty-icon")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0 });
    expect(screen.queryByRole("button", { name: "清空历史" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "开始翻译会话" }));
    expect(onOpenLive).toHaveBeenCalledTimes(1);
    unmount(); renderWithProviders(<HistoryPage />, { pipeline: true });
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "开始翻译会话" })).not.toBeInTheDocument();
  });

  it("shows a loading state while the first sessions page loads", async () => {
    const pending = deferred<{ items: SessionSummary[]; total: number }>();
    setupInvoke({ list_sessions_page: () => pending.promise });
    renderWithProviders(<HistoryPage />, { pipeline: true });
    expect(screen.getByRole("status")).toHaveTextContent("正在加载历史记录…");
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    await act(async () => { pending.resolve({ items: [], total: 0 }); });
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });

  it("loads the first page, selects the first session and shows its segments", async () => {
    await openPage({ ...ONE, session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? SEGMENTS : []) });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 1, limit: 200, offset: 0 }));
    expect((await screen.findAllByText("产品晨会")).length).toBeGreaterThan(0);
    expect(await screen.findByText("你好")).toBeInTheDocument();
    expect(screen.getAllByText("hello").length).toBeGreaterThan(0);
    expect(screen.getByText("翻译失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新翻译" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试失败段" })).not.toBeInTheDocument();
  });

  it("shows a retryable error panel when the sessions query fails", async () => {
    let attempts = 0;
    setupInvoke({ list_sessions_page: () => { attempts += 1; if (attempts === 1) throw { kind: "storage", message: "无法读取数据库" }; return { items: [], total: 0 }; } });
    renderWithProviders(<HistoryPage />, { pipeline: true });
    expect(await screen.findByText("无法加载历史记录")).toBeInTheDocument();
    expect(screen.getByText("无法读取数据库")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });

  it("shows custom titles as primary and falls back to time labels for auto titles", async () => {
    const now = new Date(), todayAt = (hour: number, minute: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute).toISOString();
    const custom: SessionSummary = { ...SESSION, id: 1, title: "自定义标题", titleAuto: false, preview: "自定义标题", startedAt: todayAt(9, 5) };
    const auto: SessionSummary = { ...SESSION, id: 2, title: "自动标题", titleAuto: true, preview: "自动摘要", startedAt: todayAt(9, 5) };
    await openPage({ list_sessions_page: { items: [custom, auto], total: 2 }, session_segments: [] }, "自定义标题");
    const list = await screen.findByRole("list", { name: "历史会话" });
    expect(within(list).getAllByText("自定义标题")).toHaveLength(1);
    expect(within(list).getByText("自动摘要")).toBeInTheDocument();
    expect(within(list).queryByText("自动标题")).not.toBeInTheDocument();
    expect(within(list).getAllByText("09:05")).toHaveLength(2);
  });

  it("renders session fallbacks for missing title and preview", async () => {
    const session = { ...SESSION, id: 3, title: null, preview: "", segmentCount: 0, favorite: true };
    await openPage({ list_sessions_page: { items: [session], total: 1 }, session_segments: [] }, null);
    expect(await screen.findByText("（无识别内容）")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消收藏会话" })).toBeInTheDocument();
    expect(await screen.findByText("该会话没有字幕记录")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制全部" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重新翻译" })).toBeDisabled();
  });

  it("debounces search and shows a filter-empty state with a clear button when nothing matches", async () => {
    const user = await openPage({ ...ONE, search_history: [] }, "产品晨会");
    const search = screen.getByRole("searchbox");
    await user.type(search, "   ");
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(commandCalls("search_history")).toHaveLength(0);
    await user.clear(search);
    await user.type(search, "hello");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("search_history", { query: "hello" }), { timeout: 2000 });
    expect((await screen.findAllByText("没有符合条件的会话")).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("还没有历史记录")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect((await screen.findAllByText("产品晨会")).length).toBeGreaterThan(0);
  });

  it("renders translated or original search snippets with match counts and highlight", async () => {
    const translatedResult: SessionSearchResult = { session: SESSION, matches: [seg(11, { original: "hello", translated: "你好世界" })], matchCount: 2 };
    const originalResult: SessionSearchResult = { session: SESSION, matches: [seg(11, { original: "hello", translated: "你好" })], matchCount: 1 };
    const user = await openPage({
      ...ONE,
      search_history: (args?: Record<string, unknown>) => (args?.query === "你好" ? [translatedResult] : [originalResult]),
      session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? [seg(11, { original: "hello", translated: "你好世界" })] : []),
    }, null);
    await screen.findAllByText("产品晨会");
    const search = screen.getByRole("searchbox");
    await user.type(search, "你好");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("search_history", { query: "你好" }));
    const list = await screen.findByRole("list", { name: "历史会话" });
    expect(within(list).getByText("2 处匹配")).toBeInTheDocument();
    expect(within(list).getByText("你好世界")).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('[data-highlighted="true"]')).not.toBeNull());
    await user.clear(search);
    await user.type(search, "hello");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("search_history", { query: "hello" }));
    const nextList = await screen.findByRole("list", { name: "历史会话" });
    expect(within(nextList).getByText("1 处匹配")).toBeInTheDocument();
    expect(within(nextList).getByText("hello")).toBeInTheDocument();
  });

  it("shows search loading and retryable search errors and recovers on retry", async () => {
    const pending = deferred<SessionSearchResult[]>();
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      search_history: () => {
        attempts += 1;
        if (attempts === 1) return pending.promise;
        if (attempts === 2) throw { message: "搜索出错" };
        return [{ session: SESSION, matches: [seg(11)], matchCount: 1 }];
      },
    });
    const search = screen.getByRole("searchbox");
    await user.type(search, "hello");
    expect(await screen.findByText("正在搜索…")).toBeInTheDocument();
    await act(async () => { pending.resolve([]); });
    expect((await screen.findAllByText("没有符合条件的会话")).length).toBeGreaterThanOrEqual(1);
    await user.clear(search);
    await user.type(search, "world");
    expect(await screen.findByRole("alert")).toHaveTextContent("搜索会话失败：搜索出错");
    await user.click(screen.getByRole("button", { name: "重试" }));
    const list = await screen.findByRole("list", { name: "历史会话" });
    expect(within(list).getByText("1 处匹配")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("toggles favorites-only from the list header, requests the filtered page, and clears filters", async () => {
    const favoriteSession: SessionSummary = { ...SESSION, favorite: true };
    const user = await openPage({ ...ONE, list_sessions_page: (args?: Record<string, unknown>) => (args?.favoriteOnly ? { items: [favoriteSession], total: 1 } : { items: [SESSION], total: 1 }) }, "产品晨会");
    const favorites = screen.getByRole("button", { name: "仅已收藏" });
    expect(favorites).toHaveAttribute("aria-pressed", "false");
    await user.click(favorites);
    expect(favorites).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0, favoriteOnly: true }));
    await user.click(favorites);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0 }));
  });

  it("shows a filter-empty state for favorites with a clear-filters button", async () => {
    const user = await openPage({ ...ONE, list_sessions_page: (args?: Record<string, unknown>) => (args?.favoriteOnly ? { items: [], total: 0 } : { items: [SESSION], total: 1 }) }, "产品晨会");
    await user.click(screen.getByRole("button", { name: "仅已收藏" }));
    expect((await screen.findAllByText("没有符合条件的会话")).length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getAllByRole("button", { name: "清除筛选" }).at(-1) as HTMLElement);
    expect((await screen.findAllByText("产品晨会")).length).toBeGreaterThan(0);
  });

  it("filters search results by favorites client-side", async () => {
    const favoriteSession: SessionSummary = { ...SECOND_SESSION, favorite: true };
    const results: SessionSearchResult[] = [
      { session: SESSION, matches: [seg(11)], matchCount: 1 },
      { session: favoriteSession, matches: [seg(12, { sessionId: 2 })], matchCount: 1 },
    ];
    const user = await openPage({
      ...TWO,
      search_history: () => results,
      session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 2 ? [seg(12, { sessionId: 2 })] : SEGMENTS),
    });
    await user.type(screen.getByRole("searchbox"), "hello");
    const list = await screen.findByRole("list", { name: "历史会话" });
    expect(within(list).getByText("产品晨会")).toBeInTheDocument();
    expect(within(list).getByText("设计评审")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "仅已收藏" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "历史会话" })).queryByText("产品晨会")).not.toBeInTheDocument());
    expect(within(screen.getByRole("list", { name: "历史会话" })).getByText("设计评审")).toBeInTheDocument();
  });
});

describe("HistoryPage session actions", () => {
  it("renames a session, clears the title, and cancels with Escape or unchanged text", async () => {
    const sessions = [{ ...SESSION }];
    const user = await openPage({
      ...ONE,
      list_sessions_page: () => ({ items: sessions, total: sessions.length }),
      rename_session: (args?: Record<string, unknown>) => { sessions[0] = { ...sessions[0], title: typeof args?.title === "string" ? args.title : null }; return null; },
    });
    await user.click(screen.getByRole("button", { name: "重命名会话" }));
    const input = screen.getByRole("textbox", { name: "会话标题" });
    expect(input).toHaveValue("产品晨会");
    await user.clear(input);
    await user.type(input, "新标题{Enter}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("rename_session", { sessionId: 1, title: "新标题" }));
    expect(await screen.findByRole("heading", { name: "新标题" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "会话标题" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "重命名会话" }));
    const second = screen.getByRole("textbox", { name: "会话标题" });
    await user.clear(second);
    await user.type(second, "   {Enter}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("rename_session", { sessionId: 1, title: null }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "会话标题" })).not.toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("已清除会话标题");

    const callsBefore = commandCalls("rename_session").length;
    await user.click(screen.getByRole("button", { name: "重命名会话" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "会话标题" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重命名会话" }));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("textbox", { name: "会话标题" })).not.toBeInTheDocument();
    expect(commandCalls("rename_session")).toHaveLength(callsBefore);
  });

  it("keeps the rename editor open and reports an error when renaming fails", async () => {
    const user = await openPage({ ...ONE, rename_session: () => { throw { message: "重命名失败原因" }; } });
    await user.click(screen.getByRole("button", { name: "重命名会话" }));
    const input = screen.getByRole("textbox", { name: "会话标题" });
    await user.clear(input);
    await user.type(input, "失败标题{Enter}");
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("重命名失败：重命名失败原因"), undefined));
    expect(screen.getByRole("textbox", { name: "会话标题" })).toHaveValue("失败标题");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "会话标题" })).not.toBeInTheDocument();
  });

  it("toggles a session favorite and reports failures", async () => {
    let fail = false;
    const sessions = [{ ...SESSION }];
    const user = await openPage({
      ...ONE,
      list_sessions_page: () => ({ items: sessions, total: sessions.length }),
      set_session_favorite: (args?: Record<string, unknown>) => { if (fail) throw { message: "收藏失败" }; sessions[0] = { ...sessions[0], favorite: Boolean(args?.favorite) }; return null; },
    });
    const favorite = screen.getByRole("button", { name: "收藏会话" });
    expect(favorite).toHaveAttribute("aria-pressed", "false");
    await user.click(favorite);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_session_favorite", { sessionId: 1, favorite: true }));
    const unfavorite = await screen.findByRole("button", { name: "取消收藏会话" });
    expect(unfavorite).toHaveAttribute("aria-pressed", "true");
    fail = true;
    await user.click(unfavorite);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("更新收藏失败：收藏失败"), undefined));
    expect(screen.getByRole("button", { name: "取消收藏会话" })).toBeInTheDocument();
  });

  it("deletes the selected session after confirmation, falling back to the remaining session", async () => {
    let sessions = [{ ...SESSION }, { ...SECOND_SESSION }];
    const user = await openPage({
      ...TWO,
      list_sessions_page: () => ({ items: sessions, total: sessions.length }),
      delete_session: (args?: Record<string, unknown>) => { sessions = sessions.filter((session) => session.id !== args?.sessionId); return null; },
    });
    await user.click(screen.getByRole("button", { name: /设计评审/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 2, limit: 200, offset: 0 }));
    const deleteButtons = screen.getAllByRole("button", { name: /删除会话 / });
    await user.click(deleteButtons[1]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("删除会话")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(commandCalls("delete_session")).toHaveLength(0);
    await user.click(deleteButtons[1]);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_session", { sessionId: 2 }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已删除会话"));
    await waitFor(() => expect(screen.queryByRole("button", { name: /设计评审/ })).not.toBeInTheDocument());
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 1, limit: 200, offset: 0 }));
    await user.click(screen.getByRole("button", { name: /删除会话 / }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_session", { sessionId: 1 }));
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });

  it("keeps the delete dialog open when deleting a session fails", async () => {
    const user = await openPage({ ...ONE, delete_session: () => { throw { message: "删除出错" }; } });
    await user.click(screen.getByRole("button", { name: /删除会话 / }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("删除会话失败：删除出错"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "产品晨会" })).toBeInTheDocument();
  });

  it("clears all history after confirmation and keeps the dialog on failure", async () => {
    let attempts = 0, sessions = [{ ...SESSION }];
    const user = await openPage({
      ...ONE,
      list_sessions_page: () => ({ items: sessions, total: sessions.length }),
      clear_history: () => { attempts += 1; if (attempts === 1) throw { message: "清空出错" }; sessions = []; return null; },
    });
    await user.click(screen.getByRole("button", { name: "会话列表操作" }));
    await user.click(screen.getByRole("menuitem", { name: "清空历史" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("清空历史记录")).toBeInTheDocument();
    expect(within(dialog).getByText("将删除全部 1 个会话及其字幕记录，此操作不可撤销。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "会话列表操作" }));
    await user.click(screen.getByRole("menuitem", { name: "清空历史" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("清空历史失败：清空出错"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("clear_history"));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已清空历史记录"));
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });

  it("selects sessions in batch mode, clears selection on search, exports selected and deletes selected", async () => {
    let deleted = false;
    const sessions = [SESSION, SECOND_SESSION];
    const user = await openPage({
      ...TWO,
      list_sessions_page: () => ({ items: deleted ? [] : sessions, total: deleted ? 0 : 2 }),
      delete_sessions: (args?: Record<string, unknown>) => { deleted = true; return Array.isArray(args?.ids) ? args.ids.length : 0; },
      export_sessions: "C:\\exports\\selected.zip",
    }, "产品晨会");
    await user.click(screen.getByRole("button", { name: "批量管理会话" }));
    const bar = screen.getByTestId("session-select-bar");
    expect(within(bar).getByText("已选 0 个会话")).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "导出" })).toBeDisabled();
    expect(within(bar).getByRole("button", { name: "删除" })).toBeDisabled();
    const checkboxes = screen.getAllByRole("checkbox", { name: /选择会话/ });
    expect(checkboxes).toHaveLength(2);
    await user.click(checkboxes[0]);
    expect(within(bar).getByText("已选 1 个会话")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox"), "产品");
    await waitFor(() => expect(within(bar).getByText("已选 0 个会话")).toBeInTheDocument());
    await user.clear(screen.getByRole("searchbox"));
    await waitFor(() => expect(screen.getAllByRole("checkbox", { name: /选择会话/ })).toHaveLength(2));
    await user.click(screen.getAllByRole("checkbox", { name: /选择会话/ })[0]);
    await user.click(within(bar).getByRole("button", { name: "导出" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("导出所选会话")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "所选会话" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_sessions", { ids: [1], format: "md", variant: "bilingual" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(within(bar).getByRole("button", { name: "删除" }));
    const confirm = await screen.findByRole("dialog");
    expect(within(confirm).getByText("将删除所选的 1 个会话及其全部字幕记录，此操作不可撤销。")).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_sessions", { ids: [1] }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已删除 1 个会话"));
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });

  it("reports selected delete failures and keeps the dialog open", async () => {
    const user = await openPage({ ...TWO, delete_sessions: () => { throw { message: "批量删除失败" }; } });
    await user.click(screen.getByRole("button", { name: "批量管理会话" }));
    await user.click(screen.getAllByRole("checkbox", { name: /选择会话/ })[0]);
    await user.click(within(screen.getByTestId("session-select-bar")).getByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("删除所选会话失败：批量删除失败"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(within(screen.getByTestId("session-select-bar")).getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("session-select-bar")).not.toBeInTheDocument();
  });

  it("paginates sessions and reports load-more failures", async () => {
    let offsetAttempts = 0;
    const user = await openPage({
      ...ONE,
      list_sessions_page: (args?: Record<string, unknown>) => {
        if (args?.offset === 0) return { items: [SESSION], total: 2 };
        offsetAttempts += 1;
        if (offsetAttempts === 1) throw { message: "加载更多出错" };
        return { items: [SECOND_SESSION], total: 2 };
      },
    });
    await screen.findByRole("button", { name: "加载更多会话" });
    await user.click(screen.getByRole("button", { name: "加载更多会话" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 1 }));
    expect(screen.getByRole("button", { name: "加载更多会话" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "加载更多会话" }));
    expect(await screen.findByRole("button", { name: /设计评审/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "加载更多会话" })).not.toBeInTheDocument());
  });

  it("keeps paging through sessions until the favorites filter has enough results", async () => {
    const favoriteSession: SessionSummary = { ...SESSION, id: 3, title: "收藏会话", favorite: true };
    const user = await openPage({
      ...ONE,
      list_sessions_page: (args?: Record<string, unknown>) => {
        if (args?.favoriteOnly) return { items: [favoriteSession], total: 1 };
        return { items: [SESSION, SECOND_SESSION], total: 4 };
      },
    });
    await user.click(screen.getByRole("button", { name: "仅已收藏" }));
    const list = await screen.findByRole("list", { name: "历史会话" });
    expect(await within(list).findByRole("button", { name: /收藏会话/ })).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0, favoriteOnly: true });
  });
});

describe("HistoryPage segments, editing, retranslation and audio", () => {
  it("copies a single segment and all segments to the clipboard and reports failures", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    try {
      const user = await openPage();
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
      await user.click(screen.getAllByRole("button", { name: "复制字幕" })[0]);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith("hello\n你好"));
      await user.click(screen.getByRole("button", { name: "复制全部" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith("hello\n你好\n\nworld"));
      expect(toastMock.success).toHaveBeenCalledWith("已复制到剪贴板");
      writeText.mockRejectedValueOnce(new Error("拒绝访问"));
      await user.click(screen.getAllByRole("button", { name: "复制字幕" })[1]);
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("复制失败：拒绝访问"));
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
      await user.click(screen.getByRole("button", { name: "复制全部" }));
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("复制失败：当前环境不支持剪贴板"));
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    }
  });

  it("saves all subtitle edit fields and validates the original text", async () => {
    const user = await openPage({ ...ONE, update_segment: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], ...args, edited: true }) });
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "编辑字幕" }));
    const dialog = await screen.findByRole("dialog");
    const save = within(dialog).getByRole("button", { name: "保存修改" });
    expect(within(dialog).queryByLabelText("说话人（可选）")).not.toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText("原文"));
    expect(save).toBeDisabled();
    await user.type(within(dialog).getByLabelText("原文"), "new original");
    expect(save).toBeEnabled();
    await user.clear(within(dialog).getByLabelText("译文"));
    await user.type(within(dialog).getByLabelText("译文"), "新译文");
    await user.type(within(dialog).getByLabelText("次要译文（可选）"), "次译");
    await user.type(within(dialog).getByLabelText("额外译文（每行一个）"), "a\n\n b ");
    await user.click(save);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_segment", { segmentId: 11, original: "new original", translated: "新译文", translatedSecondary: "次译", translatedExtra: ["a", "b"] }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已保存字幕修改"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("closes the edit dialog with Escape or cancel and stays open on save failure", async () => {
    const user = await openPage({ ...ONE, update_segment: () => { throw { message: "保存失败" }; } });
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "编辑字幕" }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "编辑字幕" }));
    await screen.findByRole("dialog");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(commandCalls("update_segment")).toHaveLength(0);
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "编辑字幕" }));
    await screen.findByRole("dialog");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("保存字幕修改失败：保存失败"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("deletes a segment after confirmation and shows inline errors", async () => {
    let attempts = 0;
    const user = await openPage({ ...ONE, delete_segment: () => { attempts += 1; if (attempts === 1) throw { message: "删除字幕出错" }; return null; } });
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "删除字幕" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("删除字幕")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(commandCalls("delete_segment")).toHaveLength(0);
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "删除字幕" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent("删除字幕出错"));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("删除字幕失败：删除字幕出错"), undefined));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_segment", { segmentId: 11 }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已删除字幕"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText("你好")).not.toBeInTheDocument());
  });

  it("retranslates failed segments from the retranslate menu and disables it when none failed", async () => {
    const user = await openPage({ ...ONE, retranslate_session: 1 });
    await user.click(screen.getByRole("button", { name: "重新翻译" }));
    const failedItem = screen.getByRole("menuitem", { name: "仅重试失败段" });
    expect(failedItem).toBeEnabled();
    await user.click(failedItem);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("将重新翻译该会话中所有失败的字幕段，可能需要一些时间。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认重新翻译" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("retranslate_session", { sessionId: 1, onlyFailed: true }));
  });

  it("disables retry-failed when there are no failed segments", async () => {
    const user = await openPage({ ...ONE, session_segments: [SEGMENTS[0]] });
    await user.click(screen.getByRole("button", { name: "重新翻译" }));
    expect(screen.getByRole("menuitem", { name: "仅重试失败段" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "重新翻译全部" })).toBeEnabled();
  });

  it("tracks retranslate progress events and handles cancel retranslate outcomes", async () => {
    const pending = deferred<number>();
    let cancelAttempts = 0;
    const user = await openPage({
      ...ONE,
      retranslate_session: () => pending.promise,
      cancel_retranslate: () => { cancelAttempts += 1; if (cancelAttempts === 1) return false; if (cancelAttempts === 2) throw { message: "取消失败" }; return true; },
    });
    await user.click(screen.getByRole("button", { name: "重新翻译" }));
    await user.click(screen.getByRole("menuitem", { name: "重新翻译全部" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("重新翻译全部")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认重新翻译" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("retranslate_session", { sessionId: 1, onlyFailed: false }));
    expect(toastMock.loading).toHaveBeenCalledWith("正在重新翻译…", { description: "正在准备字幕段…" });
    const cancel = await screen.findByRole("button", { name: "取消重译", hidden: true });
    await emit("retranslate-progress", { sessionId: 2, done: 1, total: 2 });
    expect(toastMock.loading).toHaveBeenCalledTimes(1);
    await emit("retranslate-progress", { sessionId: 1, done: 1, total: 2 });
    expect(toastMock.loading).toHaveBeenLastCalledWith("正在重新翻译…", { id: "toast-id", description: "1/2 段" });
    fireEvent.click(cancel);
    expect(invokeMock).toHaveBeenCalledWith("cancel_retranslate", { sessionId: 1 });
    fireEvent.click(cancel);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("取消重译失败：取消失败"), undefined));
    fireEvent.click(cancel);
    await waitFor(() => expect(toastMock.message).toHaveBeenCalledWith("正在取消重译…"));
    await act(async () => { pending.resolve(2); });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已重新翻译 2 段", { id: "toast-id" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "取消重译" })).not.toBeInTheDocument();
  });

  it("reports retranslate session failures and re-enables the dialog", async () => {
    const user = await openPage({ ...ONE, retranslate_session: () => { throw { message: "重译失败" }; } });
    await user.click(screen.getByRole("button", { name: "重新翻译" }));
    await user.click(screen.getByRole("menuitem", { name: "仅重试失败段" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认重新翻译" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("重新翻译会话失败：重译失败"), { id: "toast-id" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "确认重新翻译" })).toBeEnabled();
  });

  it("retries a failed segment with a pending indicator and reports retry failures", async () => {
    const pending = deferred<SubtitleSegment>();
    const updated: SubtitleSegment = { ...SEGMENTS[1], translated: "重译译文" };
    let resolved = false;
    const user = await openPage({
      ...ONE,
      retranslate_segment: () => pending.promise,
      session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? [SEGMENTS[0], resolved ? updated : SEGMENTS[1]] : []),
    });
    await user.click(screen.getByRole("button", { name: "重试翻译" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("retranslate_segment", { segmentId: 12 }));
    expect(screen.getByRole("button", { name: "重试翻译" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重试翻译" })).toHaveAttribute("aria-busy", "true");
    resolved = true;
    await act(async () => { pending.resolve(updated); });
    expect(await screen.findByText("重译译文")).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("已重新翻译");
  });

  it("reports a failed segment retry and re-enables the retry button", async () => {
    const user = await openPage({ ...ONE, retranslate_segment: () => { throw { message: "重试失败" }; } });
    await user.click(screen.getByRole("button", { name: "重试翻译" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("重新翻译失败：重试失败"), undefined));
    expect(screen.getByRole("button", { name: "重试翻译" })).toBeEnabled();
    expect(screen.getByText("翻译失败")).toBeInTheDocument();
  });

  it("retranslates selected segments and selects only visible segments under the failed filter", async () => {
    const user = await openPage({ ...ONE, retranslate_segments: 1 });
    await user.click(screen.getByRole("button", { name: "选择字幕" }));
    expect(screen.getByText("已选 0 段")).toBeInTheDocument();
    const checkboxes = await screen.findAllByRole("checkbox", { name: /选择字幕/ });
    expect(checkboxes).toHaveLength(2);
    await user.click(checkboxes[0]);
    expect(screen.getByText("已选 1 段")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重译所选" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("retranslate_segments", { sessionId: 1, segmentIds: [11], force: false }));
    const failedGroup = screen.getByRole("group", { name: "字幕筛选" });
    await user.click(within(failedGroup).getByRole("button", { name: /仅看失败/ }));
    expect(screen.getByText("已选 0 段")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "全选已加载" }));
    expect(screen.getByText("已选 1 段")).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox", { name: /选择字幕/ })).toHaveLength(1);
    await user.click(within(failedGroup).getByRole("button", { name: "全部" }));
    expect(screen.getByText("已选 0 段")).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox", { name: /选择字幕/ })).toHaveLength(2);
  });

  it("deletes selected segments after confirmation and cancels segment selection mode", async () => {
    const user = await openPage({ ...ONE, delete_segments: () => 2 });
    await user.click(screen.getByRole("button", { name: "选择字幕" }));
    const boxes = await screen.findAllByRole("checkbox", { name: /选择字幕/ });
    await user.click(boxes[0]); await user.click(boxes[1]);
    expect(screen.getByText("已选 2 段")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "删除所选" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("将删除所选的 2 段字幕");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_segments", { ids: [11, 12] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("已选 0 段")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("checkbox", { name: /选择字幕/ })).not.toBeInTheDocument();
  });

  it("shows audio loading, error retry, the playback bar, and exports audio", async () => {
    const pending = deferred<string | null>();
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      session_audio_path: () => { attempts += 1; if (attempts === 1) return pending.promise; return "C:\\audio\\session.wav"; },
      export_session_audio: "C:\\exports\\out.wav",
    });
    expect(screen.getByText("正在加载录音…")).toBeInTheDocument();
    await act(async () => { pending.reject({ message: "录音失败" }); });
    expect(await screen.findByRole("alert")).toHaveTextContent("加载录音失败：录音失败");
    await user.click(screen.getByRole("button", { name: "重试" }));
    const audio = await screen.findByLabelText("会话音频回放");
    expect(audio).toHaveAttribute("src", "asset://C:\\audio\\session.wav");
    expect(screen.getByText("点击字幕可跳转到对应音频")).toBeInTheDocument();
    const row = screen.getAllByRole("button", { name: /播放该字幕/ })[0];
    row.focus(); await user.keyboard("{Enter}");
    expect(row).toHaveAttribute("aria-current", "true");
    await user.click(screen.getByRole("button", { name: "导出录音" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_session_audio", { sessionId: 1 }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已导出到 C:\\exports\\out.wav"));
  });

  it("exports the current session with format and variant and keeps the dialog open on failure", async () => {
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      export_session: () => { attempts += 1; if (attempts === 1) throw { message: "导出出错" }; if (attempts === 2) return "C:\\exports\\out.srt"; return null; },
    });
    await user.click(screen.getByRole("button", { name: "导出" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "当前会话" })).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).queryByRole("button", { name: "整个库" })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText("开始时间（秒，可选）")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("导出失败：导出出错"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "SRT 字幕 (.srt)" }));
    await user.click(within(dialog).getByRole("button", { name: "仅原文" }));
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_session", { sessionId: 1, format: "srt", variant: "original" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("已导出到 C:\\exports\\out.srt");

    await user.click(screen.getByRole("button", { name: "导出" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "纯文本 (.txt)" }));
    await user.click(within(dialog).getByRole("button", { name: "仅译文" }));
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toastMock.message).toHaveBeenCalledWith("已取消"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("reports selected export failures", async () => {
    const user = await openPage({ ...TWO, export_sessions: () => { throw { message: "所选导出失败" }; } });
    await user.click(screen.getByRole("button", { name: "批量管理会话" }));
    await user.click(screen.getAllByRole("checkbox", { name: /选择会话/ })[0]);
    await user.click(within(screen.getByTestId("session-select-bar")).getByRole("button", { name: "导出" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("将导出所选的 1 个会话。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("导出所选失败：所选导出失败"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("paginates segments and retries segment errors", async () => {
    const firstPage = manySegments(200, 1), secondPage = [seg(200), seg(201)];
    let segmentAttempts = 0;
    const user = await openPage({
      ...ONE,
      session_segments: (args?: Record<string, unknown>) => {
        if (args?.offset === 200) return secondPage;
        segmentAttempts += 1;
        if (segmentAttempts === 1) throw new Error("字幕读取失败");
        return firstPage;
      },
    }, "");
    const errorPanel = await screen.findByText("无法加载字幕记录");
    await user.click(within(errorPanel.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "加载更多" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 1, limit: 200, offset: 200 }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument());
  });
});

describe("HistoryPage running state, menus and live refresh", () => {
  it("shows the active session badge and disables destructive actions while running", async () => {
    const user = await openPage();
    await emit("pipeline-state", RUNNING);
    expect((await screen.findAllByText("进行中")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /删除会话 / })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "会话列表操作" }));
    expect(screen.getByRole("menuitem", { name: "清空历史" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "清空历史" })).toHaveAttribute("title", "会话进行中，请先停止后再清空历史");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "选择字幕" })).toBeDisabled();
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    expect(screen.getByRole("menuitem", { name: "删除字幕" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "删除字幕" })).toHaveAttribute("title", ACTIVE_MSG);
    await user.keyboard("{Escape}");
  });

  it("rejects confirm actions when the session becomes active", async () => {
    const user = await openPage(TWO);
    await user.click(screen.getAllByRole("button", { name: /删除会话 / })[0]);
    await emit("pipeline-state", RUNNING);
    toastMock.error.mockClear();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(ACTIVE_MSG));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(commandCalls("delete_session")).toHaveLength(0);

    await emit("pipeline-state", IDLE_PIPELINE_STATE);
    await user.click(screen.getByRole("button", { name: "会话列表操作" }));
    await user.click(screen.getByRole("menuitem", { name: "清空历史" }));
    await emit("pipeline-state", RUNNING);
    toastMock.error.mockClear();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(CLEAR_MSG));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(commandCalls("clear_history")).toHaveLength(0);

    await emit("pipeline-state", IDLE_PIPELINE_STATE);
    await user.click(screen.getByRole("button", { name: "批量管理会话" }));
    await user.click(screen.getAllByRole("checkbox", { name: /选择会话/ })[0]);
    await user.click(within(screen.getByTestId("session-select-bar")).getByRole("button", { name: "删除" }));
    await emit("pipeline-state", RUNNING);
    toastMock.error.mockClear();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(ACTIVE_MSG));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(commandCalls("delete_sessions")).toHaveLength(0);

    await user.click(within(screen.getByTestId("session-select-bar")).getByRole("button", { name: "取消" }));
    await emit("pipeline-state", IDLE_PIPELINE_STATE);
    await user.click(screen.getByRole("button", { name: "选择字幕" }));
    await user.click((await screen.findAllByRole("checkbox", { name: /选择字幕/ }))[0]);
    await emit("pipeline-state", RUNNING);
    toastMock.error.mockClear();
    await user.click(screen.getByRole("button", { name: "删除所选" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(ACTIVE_MSG));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(commandCalls("delete_segments")).toHaveLength(0);
  });

  it("supports keyboard navigation and outside clicks in menus", async () => {
    const user = await openPage();
    const retranslate = screen.getByRole("button", { name: "重新翻译" });
    retranslate.focus();
    fireEvent.keyDown(retranslate, { key: "ArrowDown" });
    const menu = await screen.findByRole("menu", { name: "重新翻译" });
    expect(within(menu).getByRole("menuitem", { name: "仅重试失败段" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(within(menu).getByRole("menuitem", { name: "重新翻译全部" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(within(menu).getByRole("menuitem", { name: "仅重试失败段" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(retranslate).toHaveFocus();
    await user.click(retranslate);
    expect(screen.getByRole("menu", { name: "重新翻译" })).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("refreshes live history on coalesced pipeline events", async () => {
    let listCalls = 0;
    setupInvoke({ ...ONE, list_sessions_page: () => { listCalls += 1; return { items: [SESSION], total: 1 }; } });
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("你好");
    await emit("pipeline-state", RUNNING);
    await waitFor(() => expect(bus.handlers.get("subtitle")?.length ?? 0).toBeGreaterThanOrEqual(2));
    await new Promise((resolve) => setTimeout(resolve, 350));
    const before = listCalls;
    await emit("subtitle", SEGMENTS[0]);
    await emit("subtitle", SEGMENTS[1]);
    await waitFor(() => expect(listCalls).toBeGreaterThan(before), { timeout: 1500 });
    const after = listCalls;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(listCalls).toBe(after);
  });

  it("shows an inline refresh error for sessions and retries", async () => {
    let fail = false;
    const user = await openPage({ ...ONE, list_sessions_page: () => { if (fail) throw { message: "刷新失败" }; return { items: [SESSION], total: 1 }; } });
    fail = true;
    await user.click(screen.getByRole("button", { name: "仅已收藏" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("刷新历史记录失败：刷新失败");
    fail = false;
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("shows an inline segment refresh error and recovers on retry", async () => {
    const updated: SubtitleSegment = { ...SEGMENTS[1], translated: "重译译文" };
    let calls = 0;
    const user = await openPage({
      ...ONE,
      session_segments: () => { calls += 1; if (calls === 2) throw { message: "刷新字幕失败" }; return calls >= 3 ? [SEGMENTS[0], updated] : SEGMENTS; },
      retranslate_segment: () => updated,
    });
    await user.click(screen.getByRole("button", { name: "重试翻译" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("刷新字幕记录失败：刷新字幕失败");
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    expect(await screen.findByText("重译译文")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("updates cached search results when deleting a segment and selected segments", async () => {
    let matches: SubtitleSegment[] = [SEGMENTS[0], SEGMENTS[1]];
    let segmentCount = 2, batchAttempts = 0;
    setupInvoke({
      ...ONE,
      search_history: () => [
        { session: { ...SESSION, segmentCount }, matches, matchCount: matches.length },
        { session: SECOND_SESSION, matches: [seg(12, { sessionId: 2 })], matchCount: 1 },
      ],
      delete_segment: (args?: Record<string, unknown>) => { matches = matches.filter((match) => match.id !== args?.segmentId); segmentCount = Math.max(0, segmentCount - 1); return null; },
      delete_segments: (args?: Record<string, unknown>) => {
        batchAttempts += 1;
        if (batchAttempts === 1) throw { message: "批量删除出错" };
        const ids = Array.isArray(args?.ids) ? (args.ids as number[]) : [];
        matches = matches.filter((match) => !ids.includes(match.id));
        segmentCount = Math.max(0, segmentCount - ids.length);
        return ids.length;
      },
      session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? SEGMENTS : []),
    });
    const user = userEvent.setup();
    const { client } = renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("产品晨会");
    await user.type(screen.getByRole("searchbox"), "hello");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("search_history", { query: "hello" }));
    const list = await screen.findByRole("list", { name: "历史会话" });
    await user.click(within(list).getByRole("button", { name: /产品晨会/ }));
    await screen.findByText("你好");
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "删除字幕" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_segment", { segmentId: 11 }));
    await waitFor(() => {
      const results = client.getQueryData<SessionSearchResult[]>(["history-search", "hello"]) ?? [];
      expect(results[0]?.matches.map((match) => match.id)).toEqual([12]);
      expect(results[0]?.matchCount).toBe(1);
      expect(results[0]?.session.segmentCount).toBe(1);
      expect(results[1]?.matchCount).toBe(1);
    });

    await user.click(screen.getByRole("button", { name: "选择字幕" }));
    await user.click((await screen.findAllByRole("checkbox", { name: /选择字幕/ }))[0]);
    await user.click(screen.getByRole("button", { name: "删除所选" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("将删除所选的 1 段字幕，此操作不可撤销。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_segments", { ids: [12] }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("删除字幕失败：批量删除出错"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已删除 1 段字幕"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("已选 0 段")).toBeInTheDocument();
    await waitFor(() => {
      const results = client.getQueryData<SessionSearchResult[]>(["history-search", "hello"]) ?? [];
      expect(results[0]?.matches).toHaveLength(0);
      expect(results[0]?.matchCount).toBe(0);
      expect(results[0]?.session.segmentCount).toBe(0);
    });
  });
});
