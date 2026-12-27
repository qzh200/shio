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
const SESSION: SessionSummary = { id: 1, startedAt: "2026-12-25T10:00:00+08:00", endedAt: null, sourceLang: "en", targetLang: "zh-CN", title: "产品晨会", favorite: false, segmentCount: 2, preview: "hello", tags: [], summary: null };
function seg(id: number, overrides: Partial<SubtitleSegment> = {}): SubtitleSegment {
  return { id, sessionId: 1, tsMs: Date.parse("2026-12-25T10:00:01+08:00") + (id - 11) * 4000, original: `line ${id}`, translated: `译文 ${id}`, translatedSecondary: null, detectedLang: "en", targetLang: "zh-CN", speaker: null, durationMs: 800, latencyMs: 320, translatedExtra: [], edited: false, translationSkipped: false, asrMs: 0, translateMs: 0, ...overrides };
}
function manySegments(count: number, startId = 1): SubtitleSegment[] { return Array.from({ length: count }, (_, index) => seg(startId + index)); }
const BASE_HANDLERS: Record<string, unknown> = {
  get_settings: settings, pipeline_state: IDLE_PIPELINE_STATE, last_open_session: null, list_sessions_page: { items: [SESSION], total: 1 }, session_segments: [seg(11), seg(12)],
  session_audio_path: null, search_history: [], list_tags: [], list_bookmarks: [], list_voiceprints: [], glossary_candidates: [], summarize_session: { summary: "摘要", actionItems: [], keywords: [] },
  delete_voiceprint: null, delete_bookmark: null, retranslate_segments: 1, retranslate_session: 1, retranslate_segment: seg(11), delete_segment: null, delete_segments: (args?: Record<string, unknown>) => (Array.isArray(args?.ids) ? args.ids.length : 0),
  delete_sessions: 1, delete_session: null, clear_history: null, set_sessions_tags: 1, replace_in_session: 0, export_sessions: null, export_session_audio: null, export_session: null, export_library: null,
  update_segment: (args?: Record<string, unknown>) => ({ ...seg(11), ...args, edited: true }), update_segment_speaker: seg(11), set_session_tags: [], add_bookmark: { id: 1, sessionId: 1, tsMs: 0, label: "x", createdAt: "" },
  rename_session: null, set_session_favorite: null, split_session: 2, merge_sessions: 2, import_subtitles: 2, cancel_retranslate: true, patch_settings: settings, rename_speaker: 0,
};
function setupInvoke(overrides: Record<string, unknown> = {}) { invokeMock.mockImplementation(handleInvoke({ ...BASE_HANDLERS, ...overrides })); }
async function openPage(overrides: Record<string, unknown> = {}, waitText = "译文 11") {
  setupInvoke(overrides);
  const user = userEvent.setup();
  renderWithProviders(<HistoryPage />, { pipeline: true });
  if (waitText) await screen.findAllByText(waitText);
  return user;
}
beforeEach(() => { invokeMock.mockReset(); bus.reset(); setupInvoke(); });

describe("HistoryPage pagination, retries and destructive actions", () => {
  it("shows search errors with retry and loads more sessions", async () => {
    const sessions = manySegments(50).map((_, index) => ({ ...SESSION, id: index + 1, title: `会话 ${index + 1}` }));
    let searchAttempts = 0;
    setupInvoke({
      list_sessions_page: (args?: Record<string, unknown>) => args?.offset === 50 ? { items: [{ ...SESSION, id: 51, title: "会话 51" }], total: 51 } : { items: sessions, total: 51 },
      search_history: () => { searchAttempts += 1; if (searchAttempts === 1) throw new Error("搜索失败"); return [{ session: SESSION, matches: [seg(11)], matchCount: 1 }]; },
    });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    expect(await screen.findByRole("button", { name: "加载更多会话" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更多会话" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 50, offset: 50 }));
    await user.type(screen.getByRole("searchbox"), "hello");
    expect(await screen.findByText(/搜索会话失败/)).toBeInTheDocument();
    await user.click(within(screen.getByText(/搜索会话失败/).closest("[role=alert]") as HTMLElement).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(searchAttempts).toBe(2));
    expect((await screen.findAllByText("产品晨会")).length).toBeGreaterThanOrEqual(1);
  });

  it("paginates segments and retries segment and audio path errors", async () => {
    const firstPage = manySegments(200, 1), secondPage = [seg(200), seg(201)];
    let segmentAttempts = 0, audioAttempts = 0;
    const user = await openPage({
      session_segments: (args?: Record<string, unknown>) => {
        if (args?.offset === 200) return secondPage;
        segmentAttempts += 1;
        if (segmentAttempts === 1) throw new Error("字幕读取失败");
        return firstPage;
      },
      session_audio_path: () => { audioAttempts += 1; if (audioAttempts === 1) throw new Error("录音不可用"); return "C:\\audio\\s1.wav"; },
    }, "");
    const errorPanel = await screen.findByText("无法加载字幕记录");
    await user.click(within(errorPanel.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "加载更多" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 1, limit: 200, offset: 200 }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument());
    const audioAlert = await screen.findByText(/加载录音失败/);
    await user.click(within(audioAlert.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(audioAttempts).toBe(2));
    expect(await screen.findByLabelText("会话音频回放")).toBeInTheDocument();
  });

  it("deletes a segment after confirmation and keeps the dialog open on failure", async () => {
    let attempts = 0;
    const user = await openPage({ delete_segment: () => { attempts += 1; if (attempts === 1) throw new Error("删除失败"); return null; } });
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(await screen.findByRole("menuitem", { name: "删除字幕" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    expect(await within(dialog).findByText("删除失败")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("delete_segment", { segmentId: 11 }));
    expect(attempts).toBe(2);
  });

  it("deletes selected segments after confirmation and cancels segment selection mode", async () => {
    const user = await openPage({ delete_segments: () => 2 });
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

  it("closes every dialog and tool panel cleanly", async () => {
    const user = await openPage({ list_voiceprints: [{ id: 1, name: "Alice", createdAt: "2026-12-25T10:00:00+08:00", samples: 2 }], session_segments: [seg(11, { speaker: "Alice" }), seg(12)] });
    // 导出对话框
    await user.click(screen.getByRole("button", { name: "导出" }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // 编辑字幕对话框
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    await user.click(await screen.findByRole("menuitem", { name: "编辑字幕" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // 声纹库与快捷键帮助等工具面板
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(await screen.findByRole("menuitem", { name: "声纹库" }));
    expect(await screen.findByRole("button", { name: "删除声纹 Alice" })).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "关闭" }).at(-1) as HTMLElement);
    await waitFor(() => expect(screen.queryByRole("button", { name: "删除声纹 Alice" })).not.toBeInTheDocument());
    // 查找替换
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(await screen.findByRole("menuitem", { name: "查找替换" }));
    await screen.findByLabelText("查找");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByLabelText("查找")).not.toBeInTheDocument());
    // 重命名说话人
    await user.click(screen.getByRole("button", { name: "更多" }));
    await user.click(await screen.findByRole("menuitem", { name: "重命名说话人" }));
    await screen.findByLabelText("原说话人");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByLabelText("原说话人")).not.toBeInTheDocument());
    // 删除会话确认框取消
    const deleteButton = screen.getAllByRole("button", { name: /^删除会话 / })[0];
    await user.click(deleteButton);
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // 清空历史确认框取消
    await user.click(screen.getByRole("button", { name: "清空历史" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("opens merge and tag dialogs from multi-select and cancels them", async () => {
    const sessions = [SESSION, { ...SESSION, id: 2, title: "设计评审" }];
    const user = await openPage({ list_sessions_page: { items: sessions, total: 2 }, session_segments: [seg(11)], set_sessions_tags: 2 });
    await user.click(screen.getByRole("button", { name: "多选会话" }));
    const boxes = screen.getAllByRole("checkbox", { name: /选择会话/ });
    await user.click(boxes[0]); await user.click(boxes[1]);
    await user.click(screen.getByRole("button", { name: "设置标签" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "合并所选 (2)" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "删除" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("prevents destructive actions while the selected session is running", async () => {
    setupInvoke({ pipeline_state: { running: true, sessionId: 1, phase: "listening", error: null } });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />, { pipeline: true });
    await screen.findAllByText("译文 11");
    expect(screen.getByRole("button", { name: "清空历史" })).toBeDisabled();
    expect(screen.getAllByRole("button", { name: /^删除会话 / })[0]).toBeDisabled();
    await user.click(screen.getAllByRole("button", { name: "更多字幕操作" })[0]);
    expect(await screen.findByRole("menuitem", { name: "删除字幕" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "从此处拆分会话" })).toBeDisabled();
  });
});
