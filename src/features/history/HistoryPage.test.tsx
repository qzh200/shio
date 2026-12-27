import { screen, waitFor } from "@testing-library/react";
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
      update_segment_speaker: (args?: Record<string, unknown>) => ({ ...SEGMENTS[0], speaker: typeof args?.speaker === "string" ? args.speaker : null }),
      retranslate_segments: 0,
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
  it("renders the empty state when list_sessions_page returns no items", async () => {
    renderWithProviders(<HistoryPage />, { pipeline: true });

    expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
    expect(screen.getByTestId("history-empty-icon")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 0 });
    expect(screen.queryByRole("button", { name: "清空历史" })).not.toBeInTheDocument();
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
    expect(screen.getByText("重试失败段")).toBeInTheDocument();
  });

  it("debounces search and renders search results from search_history", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      search_history: [{ session: SESSION, matches: [SEGMENTS[0]], matchCount: 1 }],
    });
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("产品晨会");

    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox"), "hello");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("search_history", { query: "hello" }), { timeout: 2000 });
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

  it("edits a subtitle, adds it to the glossary, creates a bookmark and tags the session", async () => {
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

    await user.click(screen.getAllByRole("button", { name: "编辑字幕" })[0]);
    const translatedInput = await screen.findByLabelText("译文");
    await user.clear(translatedInput);
    await user.type(translatedInput, "新译文");
    await user.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_segment", expect.objectContaining({ segmentId: 11, translated: "新译文" })));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getAllByRole("button", { name: "加入术语表" })[0]);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("patch_settings", { patch: { translation: expect.objectContaining({ glossary: expect.stringContaining("hello => 新译文") }) } }));

    await user.click(screen.getAllByRole("button", { name: "添加书签" })[0]);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("add_bookmark", { sessionId: 1, tsMs: SEGMENTS[0].tsMs, label: "hello" }));

    const tagInput = screen.getByLabelText("添加标签");
    await user.type(tagInput, "会议{Enter}");
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("set_session_tags", { sessionId: 1, tags: ["会议"] }));
  });

  it("exports session audio from the playback bar", async () => {
    setupInvoke({
      list_sessions_page: { items: [SESSION], total: 1 },
      session_segments: SEGMENTS,
      session_audio_path: "C:\\audio\\session.wav",
      export_session_audio: "C:\\exports\\session.wav",
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });

    const exportButton = await screen.findByRole("button", { name: "导出录音" });
    await user.click(exportButton);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_session_audio", { sessionId: 1 }));
  });

  it("retranslates selected segments from the multi-select toolbar", async () => {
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
    await user.click(screen.getByRole("button", { name: "查找替换" }));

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

    await user.click(screen.getAllByRole("button", { name: "编辑字幕" })[0]);
    await user.type(await screen.findByLabelText("说话人（可选）"), "Alice");
    await user.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_segment", expect.objectContaining({ segmentId: 11, speaker: "Alice" })));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("update_segment_speaker", { segmentId: 11, speaker: "Alice" }));
  });
});
