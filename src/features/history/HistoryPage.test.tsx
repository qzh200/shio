import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDLE_PIPELINE_STATE, makeSettings } from "@/test/fixtures";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { SessionSummary, SubtitleSegment } from "@/types";
import { HistoryPage } from "./HistoryPage";

const invokeMock = vi.hoisted(() => vi.fn());
const bus = await vi.hoisted(async () => (await import("@/test/tauri")).createEventMocks());

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/lib/api/events", () => bus.api);

const settings = makeSettings();

const SESSION: SessionSummary = {
  id: 1,
  startedAt: "2026-12-25T10:00:00+08:00",
  endedAt: "2026-12-25T10:05:00+08:00",
  sourceLang: "en",
  targetLang: "zh-CN",
  title: "产品晨会",
  favorite: false,
  segmentCount: 2,
  preview: "hello",
  tags: [],
  summary: null,
};

const SECOND_SESSION: SessionSummary = {
  ...SESSION,
  id: 2,
  startedAt: "2026-12-24T09:00:00+08:00",
  title: "设计评审",
  preview: "design",
};

const SEGMENTS: SubtitleSegment[] = [
  {
    id: 11,
    sessionId: 1,
    tsMs: Date.parse("2026-12-25T10:00:01+08:00"),
    original: "hello",
    translated: "你好",
    translatedSecondary: null,
    detectedLang: "en",
    targetLang: "zh-CN",
    speaker: null,
    durationMs: 800,
    latencyMs: 320,
    translatedExtra: [],
    edited: false,
    translationSkipped: false,
    asrMs: 0,
    translateMs: 0,
  },
  {
    id: 12,
    sessionId: 1,
    tsMs: Date.parse("2026-12-25T10:00:05+08:00"),
    original: "world",
    translated: null,
    translatedSecondary: null,
    detectedLang: "en",
    targetLang: "zh-CN",
    speaker: null,
    durationMs: 700,
    latencyMs: 1800,
    translatedExtra: [],
    edited: false,
    translationSkipped: false,
    asrMs: 0,
    translateMs: 0,
  },
];

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(
    handleInvoke({
      get_settings: settings,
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
      delete_voiceprint: null,
      delete_bookmark: null,
      update_segment_speaker: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], speaker: typeof args?.speaker === "string" ? args.speaker : null }),
      retranslate_segments: 0,
      retranslate_session: 0,
      delete_segments: (args?: Record<string, unknown>) => (Array.isArray(args?.ids) ? args.ids.length : 0),
      delete_sessions: (args?: Record<string, unknown>) => (Array.isArray(args?.ids) ? args.ids.length : 0),
      set_sessions_tags: (args?: Record<string, unknown>) => (Array.isArray(args?.ids) ? args.ids.length : 0),
      replace_in_session: 0,
      export_sessions: null,
      export_session_audio: null,
      ...overrides,
    }),
  );
}

beforeEach(() => {
  invokeMock.mockReset();
  bus.reset();
  setupInvoke();
});

describe("HistoryPage", () => {
  it("renders the empty state with an optional live CTA", async () => {
    const onOpenLive = vi.fn();
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<HistoryPage onOpenLive={onOpenLive} />, { pipeline: true });

    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    expect(screen.getByTestId("history-empty-icon")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0 });
    expect(screen.queryByRole("button", { name: "清空历史" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "开始翻译会话" }));
    expect(onOpenLive).toHaveBeenCalledTimes(1);

    unmount();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "开始翻译会话" })).not.toBeInTheDocument();
  });

  it("loads the first page, selects the first session and shows its segments", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? SEGMENTS : []),
    });
    renderWithProviders(<HistoryPage />, { pipeline: true });

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 1, limit: 200, offset: 0 }));
    expect((await screen.findAllByText("产品晨会")).length).toBeGreaterThan(0);
    expect(await screen.findByText("你好")).toBeInTheDocument();
    expect(screen.getAllByText("hello").length).toBeGreaterThan(0);
    expect(screen.getByText("翻译失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新翻译" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试失败段" })).not.toBeInTheDocument();
  });

  it("debounces search and shows a filter-empty state with a clear button when nothing matches", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      search_history: [],
    });
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("产品晨会");

    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox"), "hello");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("search_history", { query: "hello" }), { timeout: 2000 });
    expect((await screen.findAllByText("没有符合条件的会话")).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("还没有历史记录")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect((await screen.findAllByText("产品晨会")).length).toBeGreaterThan(0);
  });

  it("collapses filters behind a labeled toggle panel and shows the active count", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      list_tags: ["产品"],
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("产品晨会");

    const filterToggle = screen.getByRole("button", { name: "筛选" });
    expect(filterToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("标签")).not.toBeInTheDocument();
    await user.click(filterToggle);
    expect(filterToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("标签")).toBeInTheDocument();
    expect(screen.getByLabelText("语言")).toBeInTheDocument();
    expect(screen.getByLabelText("开始日期")).toBeInTheDocument();
    expect(screen.getByLabelText("结束日期")).toBeInTheDocument();

    await user.type(screen.getByLabelText("说话人"), "Alice");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", {
        limit: 50,
        offset: 0,
        filter: { tags: [], from: null, to: null, language: null, speaker: "Alice" },
      }),
    );
    expect(within(filterToggle).getByText("1")).toBeInTheDocument();
  });

  it("shows a filter-empty state for favorites with a clear-filters button", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("产品晨会");

    const favoritesGroup = screen.getByRole("group", { name: "会话筛选" });
    await user.click(within(favoritesGroup).getByRole("button", { name: "已收藏" }));
    expect((await screen.findAllByText("没有符合条件的会话")).length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    expect((await screen.findAllByText("产品晨会")).length).toBeGreaterThan(0);
  });

  it("shows a retryable error panel when the sessions query fails", async () => {
    let attempts = 0;
    setupInvoke({
      list_sessions_page: () => {
        attempts += 1;
        if (attempts === 1) throw { kind: "storage", message: "无法读取数据库" };
        return { items: [], total: 0 };
      },
    });
    renderWithProviders(<HistoryPage />, { pipeline: true });

    expect(await screen.findByText("无法加载历史记录")).toBeInTheDocument();
    expect(screen.getByText("无法读取数据库")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  });

  it("edits a subtitle, adds it to the glossary, creates a bookmark and tags the session from the row menu", async () => {
    const user = userEvent.setup();
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      list_tags: ["产品"],
      update_segment: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], ...args, edited: true }),
      add_bookmark: { id: 1, sessionId: 1, tsMs: SEGMENTS[0].tsMs, label: "hello", createdAt: "2026-12-25T10:00:00+08:00" },
      set_session_tags: (args?: Record<string, unknown>) => args?.tags,
      patch_settings: settings,
    });
    renderWithProviders(<HistoryPage />, { pipeline: true });
    expect(await screen.findByText("你好")).toBeInTheDocument();

    const openRowMenu = async () => user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await openRowMenu();
    await user.click(screen.getByRole("menuitem", { name: "编辑字幕" }));
    const translatedInput = await screen.findByLabelText("译文");
    await user.clear(translatedInput);
    await user.type(translatedInput, "新译文");
    await user.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_segment", expect.objectContaining({ segmentId: 11, translated: "新译文" })));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await openRowMenu();
    await user.click(screen.getByRole("menuitem", { name: "加入术语表" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { translation: expect.objectContaining({ glossary: expect.stringContaining("hello => 新译文") }) } }));

    await openRowMenu();
    await user.click(screen.getByRole("menuitem", { name: "添加书签" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("add_bookmark", { sessionId: 1, tsMs: SEGMENTS[0].tsMs, label: "hello" }));

    const tagInput = screen.getByLabelText("添加标签");
    await user.type(tagInput, "会议{Enter}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_session_tags", { sessionId: 1, tags: ["会议"] }));
  });

  it("supports keyboard navigation and focus return in menus", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

    const more = screen.getByRole("button", { name: "更多" });
    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu", { name: "会话操作" });
    expect(within(menu).getByRole("menuitem", { name: "摘要" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(within(menu).getByRole("menuitem", { name: "术语候选" })).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(within(menu).getByRole("menuitem", { name: "摘要" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(more).toHaveFocus();
  });

  it("retranslates failed segments from the retranslate menu", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      retranslate_session: 1,
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

    await user.click(screen.getByRole("button", { name: "重新翻译" }));
    const failedItem = screen.getByRole("menuitem", { name: "仅重试失败段" });
    expect(failedItem).toBeEnabled();
    await user.click(failedItem);
    await user.click(await screen.findByRole("button", { name: "确认重新翻译" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("retranslate_session", { sessionId: 1, onlyFailed: true }));
  });

  it("disables retry-failed when there are no failed segments", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: [SEGMENTS[0]],
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

    await user.click(screen.getByRole("button", { name: "重新翻译" }));
    expect(screen.getByRole("menuitem", { name: "仅重试失败段" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "重新翻译全部" })).toBeEnabled();
  });

  it("exports the current session and the whole library from one dialog with a scope selector", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      export_session: "C:\\exports\\session.md",
      export_library: "C:\\exports\\library.zip",
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

    await user.click(screen.getByRole("button", { name: "导出" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "当前会话" })).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByRole("button", { name: "整个库" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "所选会话" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_session", { sessionId: 1, format: "md", variant: "bilingual" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "导出" }));
    const nextDialog = await screen.findByRole("dialog");
    await user.click(within(nextDialog).getByRole("button", { name: "整个库" }));
    expect(within(nextDialog).getByText("导出整库")).toBeInTheDocument();
    await user.click(within(nextDialog).getByRole("button", { name: "导出" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_library", { format: "md", variant: "bilingual" }));
  });

  it("selects sessions in multi-select mode and exports the selection through the same dialog", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION, SECOND_SESSION], total: 2 },
      session_segments: (args?: Record<string, unknown>) => (args?.sessionId === 1 ? SEGMENTS : []),
      export_sessions: "C:\\exports\\selected.zip",
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("产品晨会");

    await user.click(screen.getByRole("button", { name: "多选会话" }));
    const bar = screen.getByTestId("session-select-bar");
    expect(within(bar).getByText("已选 0 个会话")).toBeInTheDocument();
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

    await user.click(within(bar).getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("session-select-bar")).not.toBeInTheDocument();
  });

  it("exports session audio from the playback bar and renders bookmarks loading state", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      session_audio_path: "C:\\audio\\session.wav",
      export_session_audio: "C:\\exports\\session.wav",
      list_bookmarks: [{ id: 1, sessionId: 1, tsMs: SEGMENTS[0].tsMs, label: "重点", createdAt: "2026-12-25T10:00:00+08:00" }],
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });

    const exportButton = await screen.findByRole("button", { name: "导出录音" });
    await user.click(exportButton);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_session_audio", { sessionId: 1 }));
    expect(await screen.findByText("重点")).toBeInTheDocument();
    const row = screen.getAllByRole("button", { name: /播放该字幕/ })[0];
    expect(row).toBeInTheDocument();
    row.focus();
    await user.keyboard("{Enter}");
    expect(row).toHaveAttribute("aria-current", "true");
  });

  it("retranslates selected segments and selects only visible segments under the failed filter", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      retranslate_segments: 1,
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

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

  it("opens find and replace from the more menu and invokes replace_in_session", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      replace_in_session: 1,
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

    const more = screen.getByRole("button", { name: "更多" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("menuitem", { name: "查找替换" }));

    await user.type(await screen.findByLabelText("查找"), "hello");
    await user.type(screen.getByLabelText("替换为"), "hi");
    await user.click(screen.getByRole("button", { name: "原文" }));
    await user.click(screen.getByRole("button", { name: "替换" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("replace_in_session", { sessionId: 1, query: "hello", replacement: "hi", fields: "original" }));
  });

  it("updates the segment speaker when editing a subtitle", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      update_segment: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], ...args, edited: true }),
      update_segment_speaker: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], speaker: typeof args?.speaker === "string" ? args.speaker : null }),
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(screen.getByRole("menuitem", { name: "编辑字幕" }));
    await user.type(await screen.findByLabelText("说话人（可选）"), "Alice");
    await user.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_segment", expect.objectContaining({ segmentId: 11, speaker: "Alice" })));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_segment_speaker", { segmentId: 11, speaker: "Alice" }));
  });

  it("closes the summary panel and only renders the stored summary text", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      summarize_session: { summary: "会话摘要内容", actionItems: ["待办一"], keywords: ["关键词一"] },
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "摘要" }));
    expect(screen.getByTestId("session-summary-panel")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "生成摘要" }));
    expect(await screen.findByText("会话摘要内容")).toBeInTheDocument();
    expect(screen.queryByText("待办一")).not.toBeInTheDocument();
    expect(screen.queryByText("关键词一")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭摘要" }));
    expect(screen.queryByTestId("session-summary-panel")).not.toBeInTheDocument();
  });

  it("loads all speakers for the speaker rename dialog", async () => {
    const withSpeaker = [{ ...SEGMENTS[0], speaker: "Alice" }, SEGMENTS[1]];
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: withSpeaker,
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名说话人" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 1, limit: 500, offset: 0 }));
    expect(await screen.findByLabelText("原说话人")).toBeInTheDocument();
  });

  it("confirms before deleting a voiceprint", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      list_voiceprints: [{ id: 1, name: "Alice", createdAt: "2026-12-25T10:00:00+08:00", samples: 3 }],
      delete_voiceprint: null,
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findByText("你好");

    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(screen.getByRole("menuitem", { name: "声纹库" }));
    const deleteButton = await screen.findByRole("button", { name: "删除声纹 Alice" });
    await user.click(deleteButton);
    expect(invokeMock).not.toHaveBeenCalledWith("delete_voiceprint", expect.anything());
    await user.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_voiceprint", { id: 1 }));
  });
});
