import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applySettingsPatch, IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { Bookmark, GlossaryCandidate, SessionSearchResult, SessionSummary, SubtitleSegment } from "@/types";
import { HistoryPage } from "./HistoryPage";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const invokeMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  message: vi.fn(),
  loading: vi.fn(() => "toast-id"),
}));
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);
vi.mock("sonner", () => ({ toast: toastMock }));

const SETTINGS = makeSettings();
const SESSION: SessionSummary = { id: 1, startedAt: "2026-12-25T10:00:00+08:00", endedAt: "2026-12-25T10:05:00+08:00", sourceLang: "en", targetLang: "zh-CN", title: "产品晨会", favorite: false, segmentCount: 2, preview: "hello", tags: [], summary: null };
const SECOND_SESSION: SessionSummary = { ...SESSION, id: 2, startedAt: "2026-12-24T09:00:00+08:00", title: "设计评审", preview: "design" };
const RUNNING = { running: true, sessionId: 1, phase: "listening", error: null };
const ACTIVE_MSG = "会话进行中，请先停止后再删除";
const CLEAR_MSG = "会话进行中，请先停止后再清空";
const BOOKMARK: Bookmark = { id: 1, sessionId: 1, tsMs: Date.parse("2026-12-25T10:00:01+08:00"), label: "重点", createdAt: "2026-12-25T10:00:00+08:00" };

function seg(id: number, overrides: Partial<SubtitleSegment> = {}): SubtitleSegment {
  return { id, sessionId: 1, tsMs: Date.parse("2026-12-25T10:00:01+08:00") + (id - 11) * 4000, original: "hello", translated: "你好", translatedSecondary: null, detectedLang: "en", targetLang: "zh-CN", speaker: null, durationMs: 800, latencyMs: 320, translatedExtra: [], edited: false, translationSkipped: false, asrMs: 0, translateMs: 0, ...overrides };
}
const SEGMENTS: SubtitleSegment[] = [seg(11), seg(12, { original: "world", translated: null, latencyMs: 1800, durationMs: 700 })];
const ONE: Record<string, unknown> = { list_sessions_page: { items: [SESSION], total: 1 }, session_segments: SEGMENTS };
const TWO: Record<string, unknown> = { list_sessions_page: { items: [SESSION, SECOND_SESSION], total: 2 }, session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? SEGMENTS : []) };

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    get_settings: SETTINGS,
    patch_settings: (args?: Record<string, unknown>) => applySettingsPatch(SETTINGS, args?.patch),
    pipeline_state: IDLE_PIPELINE_STATE,
    last_open_session: null,
    list_sessions_page: { items: [], total: 0 },
    session_segments: [],
    session_audio_path: null,
    search_history: [],
    list_tags: [],
    list_bookmarks: [],
    list_voiceprints: [],
    glossary_candidates: [],
    summarize_session: { summary: "摘要内容", actionItems: [], keywords: [] },
    update_segment: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], ...args, edited: true }),
    update_segment_speaker: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], speaker: typeof args?.speaker === "string" ? args.speaker : null }),
    retranslate_segment: (args?: Record<string, unknown>) => ({ ...SEGMENTS[1], id: Number(args?.segmentId ?? 12), translated: "重译译文" }),
    retranslate_segments: 1,
    retranslate_session: 1,
    cancel_retranslate: true,
    delete_segment: null,
    delete_segments: (args?: Record<string, unknown>) => (Array.isArray(args?.ids) ? args.ids.length : 0),
    delete_session: null,
    delete_sessions: (args?: Record<string, unknown>) => (Array.isArray(args?.ids) ? args.ids.length : 0),
    clear_history: null,
    rename_session: null,
    set_session_favorite: null,
    set_session_tags: (args?: Record<string, unknown>) => args?.tags,
    set_sessions_tags: (args?: Record<string, unknown>) => (Array.isArray(args?.ids) ? args.ids.length : 0),
    rename_speaker: 2,
    add_bookmark: BOOKMARK,
    delete_bookmark: null,
    register_voiceprint: { id: 2, name: "Bob", createdAt: "2026-12-25T10:00:00+08:00", samples: 1 },
    delete_voiceprint: null,
    replace_in_session: 1,
    import_subtitles: 5,
    merge_sessions: 99,
    split_session: 100,
    export_session: "C:\\exports\\out.md",
    export_sessions: "C:\\exports\\selected.zip",
    export_library: "C:\\exports\\lib.zip",
    export_session_audio: "C:\\exports\\audio.wav",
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
  await act(async () => {
    bus.emit(name, payload);
  });
}

function commandCalls(command: string) {
  return invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  for (const mock of Object.values(toastMock)) mock.mockClear();
  setupInvoke();
});

describe("HistoryPage extras", () => {
  it("shows a loading state while the first sessions page loads", async () => {
    const pending = deferred<{ items: SessionSummary[]; total: number }>();
    setupInvoke({ list_sessions_page: () => pending.promise });
    renderWithProviders(<HistoryPage />, { pipeline: true });
    expect(screen.getByRole("status")).toHaveTextContent("正在加载历史记录…");
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    await act(async () => {
      pending.resolve({ items: [], total: 0 });
    });
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });

  it("renames a session, clears the title, and cancels with Escape or unchanged text", async () => {
    const sessions = [{ ...SESSION }];
    const user = await openPage({
      ...ONE,
      list_sessions_page: () => ({ items: sessions, total: sessions.length }),
      rename_session: (args?: Record<string, unknown>) => {
        sessions[0] = { ...sessions[0], title: typeof args?.title === "string" ? args.title : null };
        return null;
      },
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
      set_session_favorite: (args?: Record<string, unknown>) => {
        if (fail) throw { message: "收藏失败" };
        sessions[0] = { ...sessions[0], favorite: Boolean(args?.favorite) };
        return null;
      },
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
      delete_session: (args?: Record<string, unknown>) => {
        sessions = sessions.filter((session) => session.id !== args?.sessionId);
        return null;
      },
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
    let attempts = 0;
    let sessions = [{ ...SESSION }];
    const user = await openPage({
      ...ONE,
      list_sessions_page: () => ({ items: sessions, total: sessions.length }),
      clear_history: () => {
        attempts += 1;
        if (attempts === 1) throw { message: "清空出错" };
        sessions = [];
        return null;
      },
    });
    await user.click(screen.getByRole("button", { name: "清空历史" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("清空历史记录")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清空历史" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("清空历史失败：清空出错"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("clear_history"));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已清空历史记录"));
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });

  it("adds and removes session tags, ignoring duplicates and empty drafts", async () => {
    const session = { ...SESSION, tags: ["旧标签"] };
    const user = await openPage({ ...ONE, list_sessions_page: { items: [session], total: 1 } });
    await user.click(screen.getByRole("button", { name: "移除标签 旧标签" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_session_tags", { sessionId: 1, tags: [] }));
    const calls = commandCalls("set_session_tags").length;
    const input = screen.getByRole("textbox", { name: "添加标签" });
    await user.type(input, "旧标签{Enter}");
    await user.type(input, "   {Enter}");
    expect(commandCalls("set_session_tags")).toHaveLength(calls);
    await user.type(input, "新标签");
    await user.click(screen.getByRole("heading", { name: "产品晨会" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_session_tags", { sessionId: 1, tags: ["旧标签", "新标签"] }));
  });

  it("reports tag update failures and disables the editor while saving", async () => {
    const pending = deferred<string[]>();
    const user = await openPage({
      ...ONE,
      set_session_tags: (args?: Record<string, unknown>) => (args?.tags && Array.isArray(args.tags) && args.tags.includes("慢标签") ? pending.promise : Promise.reject({ message: "标签失败" })),
    });
    const input = screen.getByRole("textbox", { name: "添加标签" });
    await user.type(input, "坏标签{Enter}");
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("更新标签失败：标签失败"), undefined));
    await waitFor(() => expect(input).toBeEnabled());
    await user.type(input, "慢标签{Enter}");
    await waitFor(() => expect(input).toBeDisabled());
    await act(async () => {
      pending.resolve(["慢标签"]);
    });
    await waitFor(() => expect(input).toBeEnabled());
  });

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

  it("renders the empty segment state and disables segment actions", async () => {
    const session = { ...SESSION, segmentCount: 0 };
    const user = await openPage({ list_sessions_page: { items: [session], total: 1 }, session_segments: [] }, null);
    expect(await screen.findByText("该会话没有字幕记录")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制全部" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重新翻译" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "更多" }));
    expect(screen.getByRole("menuitem", { name: "术语候选" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "重命名说话人" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "摘要" })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: "声纹库" })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: "查找替换" })).toBeEnabled();
  });

  it("renders session fallbacks for missing title, preview, and tags", async () => {
    const session = { ...SESSION, id: 3, title: null, preview: "", tags: ["会议", "重要"], segmentCount: 0, favorite: true };
    await openPage({ list_sessions_page: { items: [session], total: 1 }, session_segments: [] }, null);
    expect(await screen.findByText("（无识别内容）")).toBeInTheDocument();
    expect(screen.getByText("#会议")).toBeInTheDocument();
    expect(screen.getByText("#重要")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消收藏会话" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "会话标题" })).not.toBeInTheDocument();
  });

  it("tags multiple selected sessions with deduplicated comma separated tags", async () => {
    const user = await openPage(TWO);
    await user.click(screen.getByRole("button", { name: "多选会话" }));
    const bar = screen.getByTestId("session-select-bar");
    for (const name of ["设置标签", "导出", "删除", "合并所选 (0)"]) expect(within(bar).getByRole("button", { name })).toBeDisabled();
    const checkboxes = screen.getAllByRole("checkbox", { name: /选择会话/ });
    await user.click(checkboxes[1]);
    await user.click(checkboxes[0]);
    expect(within(bar).getByText("已选 2 个会话")).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "合并所选 (2)" })).toBeEnabled();
    await user.click(within(bar).getByRole("button", { name: "设置标签" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("设置标签")).toBeInTheDocument();
    expect(within(dialog).getByText("为所选 2 个会话设置标签（用逗号分隔），将覆盖原有标签。")).toBeInTheDocument();
    const save = within(dialog).getByRole("button", { name: "保存标签" });
    expect(save).toBeDisabled();
    await user.type(within(dialog).getByLabelText("标签（逗号分隔）"), "会议, 重要，会议 ,, ");
    await user.click(save);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_sessions_tags", { ids: [2, 1], tags: ["会议", "重要"] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("已为 2 个会话设置标签");
  });

  it("deletes selected sessions, reporting failures and clearing selection on success", async () => {
    let attempts = 0;
    let sessions = [{ ...SESSION }, { ...SECOND_SESSION }];
    const user = await openPage({
      ...TWO,
      list_sessions_page: () => ({ items: sessions, total: sessions.length }),
      delete_sessions: (args?: Record<string, unknown>) => {
        attempts += 1;
        if (attempts === 1) throw { message: "批量删除失败" };
        const ids = Array.isArray(args?.ids) ? (args.ids as number[]) : [];
        sessions = sessions.filter((session) => !ids.includes(session.id));
        return ids.length;
      },
    });
    await user.click(screen.getByRole("button", { name: "多选会话" }));
    for (const checkbox of screen.getAllByRole("checkbox", { name: /选择会话/ })) await user.click(checkbox);
    await user.click(within(screen.getByTestId("session-select-bar")).getByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("将删除所选的 2 个会话及其全部字幕记录，此操作不可撤销。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("删除所选会话失败：批量删除失败"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_sessions", { ids: [1, 2] }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已删除 2 个会话"));
    await waitFor(() => expect(screen.queryByTestId("session-select-bar")).not.toBeInTheDocument());
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });

  it("merges selected sessions with a title, retrying after a failure", async () => {
    let attempts = 0;
    const sessions = [{ ...SESSION }, { ...SECOND_SESSION }];
    const user = await openPage({
      ...TWO,
      list_sessions_page: () => ({ items: sessions, total: sessions.length }),
      merge_sessions: (args?: Record<string, unknown>) => {
        attempts += 1;
        if (attempts === 1) throw { message: "合并失败" };
        return typeof args?.title === "string" ? 99 : 98;
      },
    });
    await user.click(screen.getByRole("button", { name: "多选会话" }));
    for (const checkbox of screen.getAllByRole("checkbox", { name: /选择会话/ })) await user.click(checkbox);
    await user.click(within(screen.getByTestId("session-select-bar")).getByRole("button", { name: "合并所选 (2)" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("将所选 2 个会话按时间顺序合并为一个会话：字幕按时间重排并消除重叠，标签与书签一并合并。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认合并" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("合并会话失败：合并失败"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.type(within(screen.getByRole("dialog")).getByLabelText("合并后标题（可选）"), "合并标题");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认合并" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("merge_sessions", { sessionIds: [1, 2], title: "合并标题" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已合并 2 个会话"));
    await waitFor(() => expect(screen.queryByTestId("session-select-bar")).not.toBeInTheDocument());
  });

  it("merges selected sessions without a title when the field is empty", async () => {
    const user = await openPage(TWO);
    await user.click(screen.getByRole("button", { name: "多选会话" }));
    for (const checkbox of screen.getAllByRole("checkbox", { name: /选择会话/ })) await user.click(checkbox);
    await user.click(within(screen.getByTestId("session-select-bar")).getByRole("button", { name: "合并所选 (2)" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "确认合并" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("merge_sessions", { sessionIds: [1, 2] }));
  });

  it("exports a session with format, variant and time range, validating the range", async () => {
    const user = await openPage({ ...ONE, export_session: "C:\\exports\\out.srt" });
    await user.click(screen.getByRole("button", { name: "导出" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "当前会话" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(dialog).getByRole("button", { name: "SRT 字幕 (.srt)" }));
    expect(within(dialog).getByRole("button", { name: "SRT 字幕 (.srt)" })).toHaveAttribute("aria-pressed", "true");
    await user.click(within(dialog).getByRole("button", { name: "仅原文" }));
    await user.type(within(dialog).getByLabelText("开始时间（秒，可选）"), "1");
    await user.type(within(dialog).getByLabelText("结束时间（秒，可选）"), "5");
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    const startedAt = Date.parse(SESSION.startedAt);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_session", { sessionId: 1, format: "srt", variant: "original", startMs: startedAt + 1000, endMs: startedAt + 5000 }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("已导出到 C:\\exports\\out.srt");

    await user.click(screen.getByRole("button", { name: "导出" }));
    const invalid = await screen.findByRole("dialog");
    await user.type(within(invalid).getByLabelText("开始时间（秒，可选）"), "5");
    await user.type(within(invalid).getByLabelText("结束时间（秒，可选）"), "2");
    expect(within(invalid).getByRole("alert")).toHaveTextContent("结束时间必须大于开始时间");
    expect(within(invalid).getByRole("button", { name: "导出" })).toBeDisabled();
    await user.clear(within(invalid).getByLabelText("结束时间（秒，可选）"));
    await user.type(within(invalid).getByLabelText("结束时间（秒，可选）"), "10");
    expect(within(invalid).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(invalid).getByRole("button", { name: "导出" })).toBeEnabled();
    await user.click(within(invalid).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the export dialog open on export failure and closes when cancelled", async () => {
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      export_session: () => {
        attempts += 1;
        if (attempts === 1) throw { message: "导出出错" };
        return null;
      },
    });
    await user.click(screen.getByRole("button", { name: "导出" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("导出失败：导出出错"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toastMock.message).toHaveBeenCalledWith("已取消"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("exports the whole library with format and variant, handling failure", async () => {
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      export_library: () => {
        attempts += 1;
        if (attempts === 1) return "C:\\exports\\library.zip";
        throw { message: "整库导出失败" };
      },
    });
    await user.click(screen.getByRole("button", { name: "导出" }));
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "整个库" }));
    expect(within(dialog).getByText("导出整库")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("开始时间（秒，可选）")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "JSON (.json)" }));
    await user.click(within(dialog).getByRole("button", { name: "仅译文" }));
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_library", { format: "json", variant: "translated" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("已导出到 C:\\exports\\library.zip");

    await user.click(screen.getByRole("button", { name: "导出" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "整个库" }));
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("导出整库失败：整库导出失败"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("switches export scope for selected sessions and reports selected export failures", async () => {
    const user = await openPage({ ...TWO, export_sessions: () => { throw { message: "所选导出失败" }; } });
    await user.click(screen.getByRole("button", { name: "多选会话" }));
    await user.click(screen.getAllByRole("checkbox", { name: /选择会话/ })[0]);
    await user.click(within(screen.getByTestId("session-select-bar")).getByRole("button", { name: "导出" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("导出所选会话")).toBeInTheDocument();
    expect(within(dialog).getByText("将导出所选的 1 个会话。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "当前会话" }));
    expect(within(dialog).getByText("导出会话")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "所选会话" }));
    expect(within(dialog).getByText("导出所选会话")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("导出所选失败：所选导出失败"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("imports subtitle files by extension and shows progress while importing", async () => {
    const pending = deferred<number>();
    const user = await openPage({
      ...ONE,
      import_subtitles: (args?: Record<string, unknown>) => {
        if (args?.content === "slow") return pending.promise;
        if (args?.content === "bad") throw { message: "导入出错" };
        return 5;
      },
    });
    const input = screen.getByLabelText("导入字幕文件", { selector: "input" });
    const makeFile = (name: string, content: string) => {
      const file = new File([content], name, { type: "text/plain" });
      Object.defineProperty(file, "text", { value: async () => content });
      return file;
    };
    await user.upload(input, makeFile("notes.srt", "srt-content"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("import_subtitles", { format: "srt", content: "srt-content" }));
    await user.upload(input, makeFile("notes.vtt", "vtt-content"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("import_subtitles", { format: "vtt", content: "vtt-content" }));
    await user.upload(input, makeFile("notes.json", "json-content"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("import_subtitles", { format: "json", content: "json-content" }));
    expect(toastMock.success).toHaveBeenCalledWith("已导入字幕为新会话");

    await user.upload(input, makeFile("slow.srt", "slow"));
    await waitFor(() => expect(screen.getByRole("button", { name: "导入字幕文件" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "导入字幕文件" })).toHaveAttribute("aria-busy", "true");
    await act(async () => {
      pending.resolve(7);
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "导入字幕文件" })).toBeEnabled());

    await user.upload(input, makeFile("bad.srt", "bad"));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("导入字幕失败：导入出错"), undefined));
    await waitFor(() => expect(screen.getByRole("button", { name: "导入字幕文件" })).toBeEnabled());
    fireEvent.change(input, { target: { files: [] } });
    expect(commandCalls("import_subtitles")).toHaveLength(5);
  });

  it("splits a session at a segment, retrying after failure", async () => {
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      split_session: (args?: Record<string, unknown>) => {
        attempts += 1;
        if (attempts === 1) throw { message: "拆分失败" };
        return args?.atSegmentId === 11 ? 100 : 0;
      },
    });
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "从此处拆分会话" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("拆分会话")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(commandCalls("split_session")).toHaveLength(0);
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "从此处拆分会话" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认拆分" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("拆分会话失败：拆分失败"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认拆分" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("split_session", { sessionId: 1, atSegmentId: 11 }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已从所选字幕处拆分出新会话"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows stored summary text, regenerates it, and retries on failure", async () => {
    const session = { ...SESSION, summary: "已有摘要" };
    let attempts = 0;
    const pending = deferred<{ summary: string; actionItems: string[]; keywords: string[] }>();
    const user = await openPage({
      ...ONE,
      list_sessions_page: { items: [session], total: 1 },
      summarize_session: () => {
        attempts += 1;
        if (attempts === 1) return pending.promise;
        if (attempts === 2) throw { message: "模型错误" };
        return { summary: "重试摘要", actionItems: [], keywords: [] };
      },
    });
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "摘要" }));
    const panel = screen.getByTestId("session-summary-panel");
    expect(within(panel).getByText("已有摘要")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "重新生成摘要" }));
    expect(within(panel).getByRole("button", { name: "重新生成摘要" })).toBeDisabled();
    await act(async () => {
      pending.resolve({ summary: "新摘要", actionItems: [], keywords: [] });
    });
    expect(await within(panel).findByText("新摘要")).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("已生成会话摘要");

    await user.click(within(panel).getByRole("button", { name: "重新生成摘要" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("生成摘要失败：模型错误");
    await user.click(within(panel).getByRole("button", { name: "重试" }));
    expect(await within(panel).findByText("重试摘要")).toBeInTheDocument();
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("lists glossary candidates, adds selected candidates, and handles empty and error states", async () => {
    const pending = deferred<GlossaryCandidate[]>();
    const candidates: GlossaryCandidate[] = [
      { source: "hello", target: "你好", count: 3 },
      { source: "world", target: "世界", count: 1 },
    ];
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      glossary_candidates: () => {
        attempts += 1;
        if (attempts === 1) return pending.promise;
        if (attempts === 2) throw { message: "候选出错" };
        return candidates;
      },
    });
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "术语候选" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("status")).toHaveTextContent("正在分析字幕…");
    await act(async () => {
      pending.resolve([]);
    });
    expect(await within(dialog).findByText("该会话没有可提取的术语候选。")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "加入术语表 (0)" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "关闭" }));

    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "术语候选" }));
    dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("提取术语候选失败：候选出错");
    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    expect(await within(dialog).findByText("出现 3 次")).toBeInTheDocument();
    expect(within(dialog).getByText("出现 1 次")).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "加入术语表 (0)" });
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getAllByRole("checkbox")[0]);
    expect(within(dialog).getByRole("button", { name: "加入术语表 (1)" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "加入术语表 (1)" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { translation: { glossary: "hello => 你好" } } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toastMock.success).toHaveBeenCalledWith("已加入术语表");
  });

  it("reports when glossary candidates are already present", async () => {
    const settings = makeSettings({ translation: { ...SETTINGS.translation, glossary: "hello => 你好" } });
    setupInvoke({
      ...ONE,
      get_settings: settings,
      glossary_candidates: [{ source: "hello", target: "你好", count: 3 }],
      patch_settings: vi.fn(),
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("你好");
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "术语候选" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(await within(dialog).findByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "加入术语表 (1)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("术语表已包含这些条目"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("patch_settings", expect.anything());
  });

  it("registers a voiceprint from a segment and shows list loading and empty states", async () => {
    const pending = deferred<Array<{ id: number; name: string; createdAt: string; samples: number }>>();
    const user = await openPage({
      ...ONE,
      list_voiceprints: () => pending.promise,
      register_voiceprint: (args?: Record<string, unknown>) => ({ id: 2, name: String(args?.name), createdAt: "2026-12-25T10:00:00+08:00", samples: 1 }),
    });
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "声纹库" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("status")).toHaveTextContent("正在加载声纹…");
    await act(async () => {
      pending.resolve([]);
    });
    expect(await within(dialog).findByText("还没有注册声纹。")).toBeInTheDocument();
    const register = within(dialog).getByRole("button", { name: "注册" });
    expect(register).toBeDisabled();
    await user.type(within(dialog).getByLabelText("说话人名称"), "Bob");
    expect(register).toBeEnabled();
    await user.click(register);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("register_voiceprint", { name: "Bob", segmentId: 11 }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已注册声纹：Bob"));
    expect(within(dialog).getByLabelText("说话人名称")).toHaveValue("");
  });

  it("handles voiceprint registration with no segments and reports registration errors", async () => {
    setupInvoke({
      ...ONE,
      session_segments: [],
      register_voiceprint: () => { throw { message: "注册失败" }; },
    });
    const user = userEvent.setup();
    const first = renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("该会话没有字幕记录");
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "声纹库" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("当前会话没有可用字幕段。")).toBeInTheDocument();
    expect(within(dialog).getByRole("combobox", { name: "字幕段" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "注册" })).toBeDisabled();
    first.unmount();

    setupInvoke({ ...ONE, register_voiceprint: () => { throw { message: "注册失败" }; } });
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("你好");
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "声纹库" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("combobox", { name: "字幕段" }));
    await user.click(await screen.findByRole("option", { name: "world" }));
    await user.type(within(dialog).getByLabelText("说话人名称"), "Bob");
    await user.click(within(dialog).getByRole("button", { name: "注册" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("register_voiceprint", { name: "Bob", segmentId: 12 }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("注册声纹失败：注册失败"), undefined));
    expect(within(dialog).getByLabelText("说话人名称")).toHaveValue("Bob");
    expect(within(dialog).getByRole("button", { name: "注册" })).toBeEnabled();
  });

  it("shows voiceprint list errors, retries, and handles delete cancel and failure", async () => {
    let listAttempts = 0;
    const user = await openPage({
      ...ONE,
      list_voiceprints: () => {
        listAttempts += 1;
        if (listAttempts === 1) throw { message: "列表失败" };
        return [{ id: 1, name: "Alice", createdAt: "2026-12-25T10:00:00+08:00", samples: 3 }];
      },
      delete_voiceprint: () => { throw { message: "删除失败" }; },
    });
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "声纹库" }));
    let dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("加载声纹失败：列表失败");
    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    expect(await within(dialog).findByText("Alice")).toBeInTheDocument();
    expect(within(dialog).getByText("样本 3")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "删除声纹 Alice" }));
    expect(await screen.findByText("将删除声纹“Alice”及其全部样本，此操作不可撤销。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByText("将删除声纹“Alice”及其全部样本，此操作不可撤销。")).not.toBeInTheDocument();
    expect(commandCalls("delete_voiceprint")).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "删除声纹 Alice" }));
    await user.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_voiceprint", { id: 1 }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("删除声纹失败：删除失败"), undefined));
    expect(screen.getByText("将删除声纹“Alice”及其全部样本，此操作不可撤销。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));
    dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getAllByRole("button", { name: "关闭" })[0]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows bookmark loading, error retry, and hides empty bookmarks", async () => {
    const pending = deferred<Bookmark[]>();
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      session_audio_path: "C:\\audio\\session.wav",
      list_bookmarks: () => {
        attempts += 1;
        if (attempts === 1) return pending.promise;
        return [];
      },
    });
    await screen.findByRole("button", { name: "导出录音" });
    const bookmarks = screen.getByTestId("session-bookmarks");
    expect(bookmarks).toHaveTextContent("正在加载书签…");
    await act(async () => {
      pending.reject({ message: "书签失败" });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("加载书签失败：书签失败");
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByTestId("session-bookmarks")).not.toBeInTheDocument());
    expect(screen.queryByText(/加载书签失败/)).not.toBeInTheDocument();
  });

  it("seeks audio from bookmarks and segment rows and deletes bookmarks with pending state", async () => {
    const pending = deferred<void>();
    let listAttempts = 0;
    const user = await openPage({
      ...ONE,
      session_audio_path: "C:\\audio\\session.wav",
      list_bookmarks: () => {
        listAttempts += 1;
        return listAttempts === 1 ? [BOOKMARK] : [];
      },
      delete_bookmark: () => pending.promise,
    });
    const audio = (await screen.findByLabelText("会话音频回放")) as HTMLAudioElement;
    Object.defineProperty(audio, "currentTime", { configurable: true, writable: true, value: 0 });
    const play = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(audio, "play", { configurable: true, value: play });
    await user.click(await screen.findByRole("button", { name: "重点" }));
    expect(audio.currentTime).toBe(1);
    expect(play).toHaveBeenCalled();
    await user.click(screen.getByText("world"));
    expect(audio.currentTime).toBe(5);
    const row = screen.getAllByRole("button", { name: /播放该字幕/ })[0];
    row.focus();
    await user.keyboard(" ");
    expect(audio.currentTime).toBe(1);
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    expect(screen.getByRole("menu", { name: "字幕操作" })).toBeInTheDocument();
    expect(audio.currentTime).toBe(1);
    await user.keyboard("{Escape}");
    const remove = screen.getByRole("button", { name: "删除书签 重点" });
    await user.click(remove);
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute("aria-busy", "true");
    await act(async () => {
      pending.resolve();
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: "重点" })).not.toBeInTheDocument());
    expect(invokeMock).toHaveBeenCalledWith("delete_bookmark", { bookmarkId: 1 });
  });

  it("reports bookmark deletion failures", async () => {
    const user = await openPage({
      ...ONE,
      session_audio_path: "C:\\audio\\session.wav",
      list_bookmarks: [BOOKMARK],
      delete_bookmark: () => { throw { message: "删除书签出错" }; },
    });
    await user.click(await screen.findByRole("button", { name: "删除书签 重点" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("删除书签失败：删除书签出错"), undefined));
    expect(screen.getByRole("button", { name: "删除书签 重点" })).toBeEnabled();
  });

  it("shows audio loading, error retry, and the playback bar", async () => {
    const pending = deferred<string | null>();
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      session_audio_path: () => {
        attempts += 1;
        if (attempts === 1) return pending.promise;
        return "C:\\audio\\session.wav";
      },
    });
    expect(screen.getByText("正在加载录音…")).toBeInTheDocument();
    await act(async () => {
      pending.reject({ message: "录音失败" });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("加载录音失败：录音失败");
    await user.click(screen.getByRole("button", { name: "重试" }));
    const audio = await screen.findByLabelText("会话音频回放");
    expect(audio).toHaveAttribute("src", "asset://C:\\audio\\session.wav");
    expect(screen.getByText("点击字幕可跳转到对应音频")).toBeInTheDocument();
  });

  it("exports session audio with pending, cancel and error outcomes", async () => {
    const pending = deferred<string | null>();
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      session_audio_path: "C:\\audio\\session.wav",
      export_session_audio: () => {
        attempts += 1;
        if (attempts === 1) return pending.promise;
        if (attempts === 2) return null;
        throw { message: "录音导出失败" };
      },
    });
    const button = await screen.findByRole("button", { name: "导出录音" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    await act(async () => {
      pending.resolve("C:\\exports\\out.wav");
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已导出到 C:\\exports\\out.wav"));
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await waitFor(() => expect(toastMock.message).toHaveBeenCalledWith("已取消"));
    await user.click(button);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("导出录音失败：录音导出失败"), undefined));
  });

  it("renames a speaker with loading, selection, and validation", async () => {
    const pending = deferred<SubtitleSegment[]>();
    const speakers: SubtitleSegment[] = [{ ...SEGMENTS[0], speaker: "Alice" }, { ...SEGMENTS[0], id: 13, speaker: "Bob" }, { ...SEGMENTS[1], speaker: null }];
    const user = await openPage({
      ...ONE,
      session_segments: (args?: Record<string, unknown>) => (args?.limit === 500 ? pending.promise : SEGMENTS),
    });
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名说话人" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("status")).toHaveTextContent("正在加载说话人…");
    await act(async () => {
      pending.resolve(speakers);
    });
    const from = await within(dialog).findByRole("combobox", { name: "原说话人" });
    await waitFor(() => expect(from).toHaveTextContent("Alice"));
    expect(within(dialog).getByRole("button", { name: "确认重命名" })).toBeDisabled();
    await user.click(from);
    await user.click(await screen.findByRole("option", { name: "Bob" }));
    await user.type(within(dialog).getByLabelText("新名称"), "Alicia");
    await user.click(within(dialog).getByRole("button", { name: "确认重命名" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("rename_speaker", { sessionId: 1, from: "Bob", to: "Alicia" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已重命名 2 条字幕的说话人"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("handles speaker rename errors, empty speakers, and load retry", async () => {
    let loadAttempts = 0;
    const speakers: SubtitleSegment[] = [{ ...SEGMENTS[0], speaker: "Alice" }];
    const user = await openPage({
      ...ONE,
      session_segments: (args?: Record<string, unknown>) => {
        if (args?.limit !== 500) return SEGMENTS;
        loadAttempts += 1;
        if (loadAttempts === 1) throw { message: "说话人加载失败" };
        return speakers;
      },
      rename_speaker: () => { throw { message: "重命名说话人失败" }; },
    });
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名说话人" }));
    let dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("加载说话人失败：说话人加载失败");
    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    await within(dialog).findByRole("combobox", { name: "原说话人" });
    await user.type(within(dialog).getByLabelText("新名称"), "Bob");
    await user.click(within(dialog).getByRole("button", { name: "确认重命名" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("重命名说话人失败：重命名说话人失败"), undefined));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    setupInvoke({ ...ONE, session_segments: (args?: Record<string, unknown>) => (args?.limit === 500 ? [] : SEGMENTS) });
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("你好");
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名说话人" }));
    dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("该会话没有说话人标签。")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "确认重命名" })).toBeDisabled();
  });

  it("loads all speaker pages beyond 500 segments", async () => {
    const firstPage: SubtitleSegment[] = Array.from({ length: 500 }, (_, index) => ({ ...SEGMENTS[0], id: 1000 + index, speaker: index === 0 ? "Alice" : null }));
    const secondPage: SubtitleSegment[] = [{ ...SEGMENTS[0], id: 2000, speaker: "Zed" }];
    const user = await openPage({
      ...ONE,
      session_segments: (args?: Record<string, unknown>) => {
        if (args?.limit !== 500) return SEGMENTS;
        return args?.offset === 0 ? firstPage : secondPage;
      },
    });
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名说话人" }));
    const dialog = await screen.findByRole("dialog");
    const from = await within(dialog).findByRole("combobox", { name: "原说话人" });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 1, limit: 500, offset: 500 }));
    await user.click(from);
    expect(await screen.findByRole("option", { name: "Zed" })).toBeInTheDocument();
  });

  it("replaces text with both and translated scopes and validates empty queries", async () => {
    const user = await openPage({ ...ONE, replace_in_session: (args?: Record<string, unknown>) => (args?.fields === "both" ? 1 : 2) });
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "查找替换" }));
    let dialog = await screen.findByRole("dialog");
    const replace = within(dialog).getByRole("button", { name: "替换" });
    expect(replace).toBeDisabled();
    await user.type(within(dialog).getByLabelText("查找"), "   ");
    expect(replace).toBeDisabled();
    await user.clear(within(dialog).getByLabelText("查找"));
    await user.type(within(dialog).getByLabelText("查找"), "hello");
    await user.type(within(dialog).getByLabelText("替换为"), "hi");
    expect(within(dialog).getByRole("button", { name: "两者" })).toHaveAttribute("aria-pressed", "true");
    await user.click(replace);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("replace_in_session", { sessionId: 1, query: "hello", replacement: "hi", fields: "both" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已替换 1 段字幕"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "查找替换" }));
    dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("查找"), "hello");
    await user.click(within(dialog).getByRole("button", { name: "译文" }));
    await user.click(within(dialog).getByRole("button", { name: "替换" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("replace_in_session", { sessionId: 1, query: "hello", replacement: "", fields: "translated" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已替换 2 段字幕"));
  });

  it("disables replace inputs while pending and shows inline replace errors", async () => {
    const pending = deferred<number>();
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      replace_in_session: () => {
        attempts += 1;
        if (attempts === 1) return pending.promise;
        return 1;
      },
    });
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "查找替换" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("查找"), "hello");
    await user.click(within(dialog).getByRole("button", { name: "替换" }));
    expect(within(dialog).getByLabelText("查找")).toBeDisabled();
    expect(within(dialog).getByLabelText("替换为")).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "原文" })).toBeDisabled();
    await act(async () => {
      pending.reject({ message: "替换失败" });
    });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("替换失败");
    expect(within(dialog).getByLabelText("查找")).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "替换" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已替换 1 段字幕"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("saves all subtitle edit fields and clears the speaker", async () => {
    const user = await openPage({
      ...ONE,
      update_segment: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], ...args, edited: true }),
      update_segment_speaker: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], speaker: typeof args?.speaker === "string" ? args.speaker : null }),
    });
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "编辑字幕" }));
    const dialog = await screen.findByRole("dialog");
    const save = within(dialog).getByRole("button", { name: "保存修改" });
    await user.clear(within(dialog).getByLabelText("原文"));
    expect(save).toBeDisabled();
    await user.type(within(dialog).getByLabelText("原文"), "new original");
    expect(save).toBeEnabled();
    await user.clear(within(dialog).getByLabelText("译文"));
    await user.type(within(dialog).getByLabelText("译文"), "新译文");
    await user.type(within(dialog).getByLabelText("次要译文（可选）"), "次译");
    await user.type(within(dialog).getByLabelText("额外译文（每行一个）"), "a\n\n b ");
    await user.type(within(dialog).getByLabelText("说话人（可选）"), "Alice");
    await user.clear(within(dialog).getByLabelText("说话人（可选）"));
    await user.click(save);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_segment", { segmentId: 11, original: "new original", translated: "新译文", translatedSecondary: "次译", translatedExtra: ["a", "b"], speaker: "" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_segment_speaker", { segmentId: 11, speaker: null }));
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
    const user = await openPage({
      ...ONE,
      delete_segment: () => {
        attempts += 1;
        if (attempts === 1) throw { message: "删除字幕出错" };
        return null;
      },
    });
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

  it("retries a failed segment with a pending indicator and reports retry failures", async () => {
    const pending = deferred<SubtitleSegment>();
    const updated: SubtitleSegment = { ...SEGMENTS[1], translated: "重译译文" };
    let resolved = false;
    const user = await openPage({
      ...ONE,
      retranslate_segment: () => pending.promise,
      session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? [SEGMENTS[0], resolved ? updated : SEGMENTS[1]] : []),
    });
    const retry = screen.getByRole("button", { name: "重试翻译" });
    await user.click(retry);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("retranslate_segment", { segmentId: 12 }));
    expect(screen.getByRole("button", { name: "重试翻译" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重试翻译" })).toHaveAttribute("aria-busy", "true");
    resolved = true;
    await act(async () => {
      pending.resolve(updated);
    });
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

  it("shows an empty failed-filter state after retrying the only failed segment", async () => {
    const updated: SubtitleSegment = { ...SEGMENTS[1], translated: "重译译文" };
    let resolved = false;
    const user = await openPage({
      ...ONE,
      retranslate_segment: () => {
        resolved = true;
        return updated;
      },
      session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? [SEGMENTS[0], resolved ? updated : SEGMENTS[1]] : []),
    });
    const group = screen.getByRole("group", { name: "字幕筛选" });
    await user.click(within(group).getByRole("button", { name: /仅看失败/ }));
    expect(screen.getAllByRole("button", { name: /播放该字幕|重试翻译/ })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "重试翻译" }));
    expect(await screen.findByText("该会话没有翻译失败的字幕")).toBeInTheDocument();
  });

  it("tracks retranslate progress events and handles cancel retranslate outcomes", async () => {
    const pending = deferred<number>();
    let cancelAttempts = 0;
    const user = await openPage({
      ...ONE,
      retranslate_session: () => pending.promise,
      cancel_retranslate: () => {
        cancelAttempts += 1;
        if (cancelAttempts === 1) return false;
        if (cancelAttempts === 2) throw { message: "取消失败" };
        return true;
      },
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
    expect(toastMock.message).not.toHaveBeenCalled();
    fireEvent.click(cancel);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("取消重译失败：取消失败"), undefined));
    fireEvent.click(cancel);
    await waitFor(() => expect(toastMock.message).toHaveBeenCalledWith("正在取消重译…"));
    await act(async () => {
      pending.resolve(2);
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("已重新翻译 2 段", { id: "toast-id" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "取消重译" })).not.toBeInTheDocument();
  });

  it("reports retranslate session failures with the only-failed dialog copy", async () => {
    const user = await openPage({ ...ONE, retranslate_session: () => { throw { message: "重译失败" }; } });
    await user.click(screen.getByRole("button", { name: "重新翻译" }));
    await user.click(screen.getByRole("menuitem", { name: "仅重试失败段" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("将重新翻译该会话中所有失败的字幕段，可能需要一些时间。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认重新翻译" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("retranslate_session", { sessionId: 1, onlyFailed: true }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("重新翻译会话失败：重译失败"), { id: "toast-id" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "取消重译" })).not.toBeInTheDocument());
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "确认重新翻译" })).toBeEnabled();
  });

  it("loads more sessions and reports load-more failures", async () => {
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
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 1 }));
    expect(screen.queryByRole("button", { name: "加载更多会话" })).not.toBeInTheDocument();
  });

  it("keeps paging through sessions until the favorites filter has enough results", async () => {
    const favoriteSession: SessionSummary = { ...SESSION, id: 3, title: "收藏会话", favorite: true };
    const otherSession: SessionSummary = { ...SECOND_SESSION, id: 4, title: "其他会话", favorite: false };
    const user = await openPage({
      ...ONE,
      list_sessions_page: (args?: Record<string, unknown>) => {
        if (args?.offset === 0) return { items: [SESSION, SECOND_SESSION], total: 4 };
        return { items: [favoriteSession, otherSession], total: 4 };
      },
    });
    await user.click(within(screen.getByRole("group", { name: "会话筛选" })).getByRole("button", { name: "已收藏" }));
    const list = await screen.findByRole("list", { name: "历史会话" });
    expect(await within(list).findByRole("button", { name: /收藏会话/ })).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 2 });
    expect(within(list).queryByRole("button", { name: /其他会话/ })).not.toBeInTheDocument();
  });

  it("loads more segments, deduplicates them, and reports load-more failures", async () => {
    const firstPage = Array.from({ length: 200 }, (_, index) => seg(11 + index, { original: `原始${index}`, translated: `译文${index}` }));
    const extra = seg(211, { original: "最后的原文", translated: "最后的译文" });
    let offsetAttempts = 0;
    setupInvoke({
      ...ONE,
      session_segments: (args?: Record<string, unknown>) => {
        if (args?.offset === 0) return firstPage;
        offsetAttempts += 1;
        if (offsetAttempts === 1) throw { message: "分段加载失败" };
        return [firstPage[199], extra];
      },
    });
    const user = userEvent.setup();
    const { client } = renderWithProviders(<HistoryPage />, { pipeline: true });
    expect(await screen.findByText("译文0")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining("加载更多失败：分段加载失败"), undefined));
    expect(screen.getByRole("button", { name: "加载更多" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 1, limit: 200, offset: 200 }));
    await waitFor(() => {
      const cached = client.getQueryData<SubtitleSegment[]>(["session-segments", 1]) ?? [];
      expect(cached.map((segment) => segment.id)).toContain(211);
      expect(cached).toHaveLength(201);
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument());
  });

  it("loads tags, selects a tag filter, and clears active filters", async () => {
    const pending = deferred<string[]>();
    let tagAttempts = 0;
    const user = await openPage({
      ...ONE,
      list_tags: () => {
        tagAttempts += 1;
        if (tagAttempts === 1) return pending.promise;
        return ["产品", "会议"];
      },
    });
    await user.click(screen.getByRole("button", { name: "筛选" }));
    expect(screen.getByRole("combobox", { name: "按标签筛选" })).toBeDisabled();
    await act(async () => {
      pending.reject({ message: "标签出错" });
    });
    expect(await screen.findByText(/加载标签失败：标签出错/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    const tagSelect = screen.getByRole("combobox", { name: "按标签筛选" });
    await waitFor(() => expect(tagSelect).toBeEnabled());
    expect(screen.queryByText(/加载标签失败/)).not.toBeInTheDocument();
    await user.click(tagSelect);
    expect(await screen.findByRole("option", { name: "全部标签" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "产品" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0, filter: { tags: ["产品"], from: null, to: null, language: null, speaker: null } }));
    expect(within(screen.getByRole("button", { name: "筛选" })).getByText("1")).toBeInTheDocument();
    await user.click(within(document.getElementById("history-filter-panel") as HTMLElement).getByRole("button", { name: "清除筛选" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0 }));
    expect(within(screen.getByRole("button", { name: "筛选" })).queryByText("1")).not.toBeInTheDocument();
  });

  it("filters by language and date range and resets to all values", async () => {
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "筛选" }));
    const language = screen.getByRole("combobox", { name: "按语言筛选" });
    await user.click(language);
    await user.click(await screen.findByRole("option", { name: "简体中文" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0, filter: { tags: [], from: null, to: null, language: "zh-CN", speaker: null } }));
    await user.click(language);
    await user.click(await screen.findByRole("option", { name: "全部语言" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0 }));
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-12-01" } });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0, filter: { tags: [], from: "2026-12-01", to: null, language: null, speaker: null } }));
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-12-31" } });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0, filter: { tags: [], from: "2026-12-01", to: "2026-12-31", language: null, speaker: null } }));
    await user.click(within(document.getElementById("history-filter-panel") as HTMLElement).getByRole("button", { name: "清除筛选" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0 }));
  });

  it("shows a filter-empty state with a clear-filters button when no sessions match", async () => {
    const user = await openPage({
      ...ONE,
      list_sessions_page: (args?: Record<string, unknown>) => (args?.filter ? { items: [], total: 0 } : { items: [SESSION], total: 1 }),
    });
    await user.click(screen.getByRole("button", { name: "筛选" }));
    await user.type(screen.getByLabelText("说话人"), "Nobody");
    expect((await screen.findAllByText("没有符合条件的会话")).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole("button", { name: "清除搜索" })).not.toBeInTheDocument();
    await user.click(within(document.getElementById("history-filter-panel") as HTMLElement).getByRole("button", { name: "清除筛选" }));
    expect((await screen.findAllByText("产品晨会")).length).toBeGreaterThan(0);
  });

  it("debounces search, ignores blank queries, and renders translated or original snippets", async () => {
    const translatedResult: SessionSearchResult = { session: SESSION, matches: [seg(11, { original: "hello", translated: "你好世界" })], matchCount: 2 };
    const originalResult: SessionSearchResult = { session: SESSION, matches: [seg(11, { original: "hello", translated: "你好" })], matchCount: 1 };
    const user = await openPage({
      ...ONE,
      search_history: (args?: Record<string, unknown>) => (args?.query === "你好" ? [translatedResult] : [originalResult]),
      session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? [seg(11, { original: "hello", translated: "你好世界" })] : []),
    }, null);
    await screen.findAllByText("产品晨会");
    const search = screen.getByRole("searchbox");
    await user.type(search, "   ");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(commandCalls("search_history")).toHaveLength(0);
    await user.clear(search);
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

  it("shows search loading, retryable search errors, and recovers on retry", async () => {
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
    await act(async () => {
      pending.resolve([]);
    });
    expect((await screen.findAllByText("没有符合条件的会话")).length).toBeGreaterThanOrEqual(1);
    await user.clear(search);
    await user.type(search, "world");
    expect(await screen.findByRole("alert")).toHaveTextContent("搜索会话失败：搜索出错");
    await user.click(screen.getByRole("button", { name: "重试" }));
    const list = await screen.findByRole("list", { name: "历史会话" });
    expect(within(list).getByText("1 处匹配")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("sends active filters with search and filters search results by favorites", async () => {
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
    await user.click(screen.getByRole("button", { name: "筛选" }));
    await user.type(screen.getByLabelText("说话人"), "Alice");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0, filter: { tags: [], from: null, to: null, language: null, speaker: "Alice" } }));
    await user.type(screen.getByRole("searchbox"), "hello");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("search_history", { query: "hello", filter: { tags: [], from: null, to: null, language: null, speaker: "Alice" } }));
    const list = await screen.findByRole("list", { name: "历史会话" });
    expect(within(list).getByText("产品晨会")).toBeInTheDocument();
    expect(within(list).getByText("设计评审")).toBeInTheDocument();
    await user.click(within(list).getByRole("button", { name: /设计评审/ }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 2, limit: 200, offset: 0 }));
    await user.click(within(screen.getByRole("group", { name: "会话筛选" })).getByRole("button", { name: "已收藏" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "历史会话" })).queryByText("产品晨会")).not.toBeInTheDocument());
    expect(within(screen.getByRole("list", { name: "历史会话" })).getByText("设计评审")).toBeInTheDocument();
  });

  it("shows the active session badge and disables destructive actions while running", async () => {
    const user = await openPage();
    await emit("pipeline-state", RUNNING);
    expect((await screen.findAllByText("进行中")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /删除会话 / })).toBeDisabled();
    expect(screen.getByRole("button", { name: "清空历史" })).toBeDisabled();
    expect(screen.getByLabelText("会话进行中，请先停止后再清空历史")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "选择字幕" })).toBeDisabled();
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    expect(screen.getByRole("menuitem", { name: "从此处拆分会话" })).toBeDisabled();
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
    await user.click(screen.getByRole("button", { name: "清空历史" }));
    await emit("pipeline-state", RUNNING);
    toastMock.error.mockClear();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认清空" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(CLEAR_MSG));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(commandCalls("clear_history")).toHaveLength(0);

    await emit("pipeline-state", IDLE_PIPELINE_STATE);
    await user.click(screen.getByRole("button", { name: "多选会话" }));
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

  it("supports menu keyboard navigation and outside clicks", async () => {
    const user = await openPage();
    const more = screen.getByRole("button", { name: "更多" });
    more.focus();
    fireEvent.keyDown(more, { key: "ArrowDown" });
    const menu = await screen.findByRole("menu", { name: "会话操作" });
    expect(within(menu).getByRole("menuitem", { name: "摘要" })).toHaveFocus();
    await user.keyboard("{End}");
    expect(within(menu).getByRole("menuitem", { name: "查找替换" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(within(menu).getByRole("menuitem", { name: "摘要" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(within(menu).getByRole("menuitem", { name: "查找替换" })).toHaveFocus();
    await user.keyboard("{Tab}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(more);
    expect(screen.getByRole("menu", { name: "会话操作" })).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("refreshes live history on coalesced pipeline events and unsubscribes on unmount", async () => {
    let listCalls = 0;
    setupInvoke({
      ...ONE,
      list_sessions_page: () => {
        listCalls += 1;
        return { items: [SESSION], total: 1 };
      },
    });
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
    const user = await openPage({
      ...ONE,
      list_sessions_page: () => {
        if (fail) throw { message: "刷新失败" };
        return { items: [SESSION], total: 1 };
      },
    });
    fail = true;
    await user.click(within(screen.getByRole("group", { name: "会话筛选" })).getByRole("button", { name: "已收藏" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("刷新历史记录失败：刷新失败");
    fail = false;
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("shows a segments error panel and retries loading segments", async () => {
    let attempts = 0;
    const user = await openPage({
      ...ONE,
      session_segments: () => {
        attempts += 1;
        if (attempts === 1) throw { message: "字幕读取失败" };
        return SEGMENTS;
      },
    }, null);
    await screen.findByRole("heading", { name: "产品晨会" });
    expect(await screen.findByText("无法加载字幕记录")).toBeInTheDocument();
    expect(screen.getByText("字幕读取失败")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("你好")).toBeInTheDocument();
  });

  it("shows an inline segment refresh error and recovers on retry", async () => {
    const updated: SubtitleSegment = { ...SEGMENTS[1], translated: "重译译文" };
    let calls = 0;
    const user = await openPage({
      ...ONE,
      session_segments: () => {
        calls += 1;
        if (calls === 2) throw { message: "刷新字幕失败" };
        return calls >= 3 ? [SEGMENTS[0], updated] : SEGMENTS;
      },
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
    let segmentCount = 2;
    let batchAttempts = 0;
    setupInvoke({
      ...ONE,
      search_history: () => [
        { session: { ...SESSION, segmentCount }, matches, matchCount: matches.length },
        { session: SECOND_SESSION, matches: [seg(12, { sessionId: 2 })], matchCount: 1 },
      ],
      delete_segment: (args?: Record<string, unknown>) => {
        matches = matches.filter((match) => match.id !== args?.segmentId);
        segmentCount = Math.max(0, segmentCount - 1);
        return null;
      },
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
      const results = client.getQueryData<SessionSearchResult[]>(["history-search", "hello", ""]) ?? [];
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
      const results = client.getQueryData<SessionSearchResult[]>(["history-search", "hello", ""]) ?? [];
      expect(results[0]?.matches).toHaveLength(0);
      expect(results[0]?.matchCount).toBe(0);
      expect(results[0]?.session.segmentCount).toBe(0);
    });
  });
});
