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
});
