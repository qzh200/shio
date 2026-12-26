import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PipelineProvider } from "@/features/live/usePipeline";
import { formatDateTime } from "@/lib/format";
import {
  clearHistory,
  deleteSegment,
  deleteSession,
  exportSession,
  listSessions,
  renameSession,
  retranslateSegment,
  searchHistory,
  sessionSegments,
  setSessionFavorite,
} from "@/lib/api/history";
import { getPipelineState, startSession, stopSession } from "@/lib/api/session";
import type {
  PipelineState,
  SessionSearchResult,
  SessionSummary,
  SubtitleSegment,
} from "@/types";
import { groupSessionsByDay } from "./sessionGroups";
import { HistoryPage } from "./HistoryPage";

const eventMocks = vi.hoisted(() => ({
  handlers: {} as {
    pipelineState?: (payload: PipelineState) => void;
  },
  unlisten: {
    subtitle: vi.fn(),
    subtitleInterim: vi.fn(),
    pipelineState: vi.fn(),
    pipelineError: vi.fn(),
    audioLevel: vi.fn(),
  },
}));

const clipboardMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/events", () => ({
  onSubtitle: vi.fn(() => Promise.resolve(eventMocks.unlisten.subtitle)),
  onSubtitleInterim: vi.fn(() => Promise.resolve(eventMocks.unlisten.subtitleInterim)),
  onPipelineState: vi.fn((cb: (payload: PipelineState) => void) => {
    eventMocks.handlers.pipelineState = cb;
    return Promise.resolve(eventMocks.unlisten.pipelineState);
  }),
  onPipelineError: vi.fn(() => Promise.resolve(eventMocks.unlisten.pipelineError)),
  onAudioLevel: vi.fn(() => Promise.resolve(eventMocks.unlisten.audioLevel)),
}));

vi.mock("@/lib/api/session", () => ({
  getPipelineState: vi.fn(),
  startSession: vi.fn(),
  stopSession: vi.fn(),
  pauseSession: vi.fn(),
  resumeSession: vi.fn(),
}));

vi.mock("@/lib/api/history", () => ({
  listSessions: vi.fn(),
  sessionSegments: vi.fn(),
  retranslateSegment: vi.fn(),
  deleteSession: vi.fn(),
  clearHistory: vi.fn(),
  searchHistory: vi.fn(),
  renameSession: vi.fn(),
  exportSession: vi.fn(),
  setSessionFavorite: vi.fn(),
  deleteSegment: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() },
}));

const SESSION_1: SessionSummary = {
  id: 1,
  startedAt: "2026-12-25T10:00:00+08:00",
  endedAt: "2026-12-25T10:05:00+08:00",
  sourceLang: "en",
  targetLang: "zh-CN",
  title: null,
  favorite: false,
  segmentCount: 2,
  preview: "hello",
};

const SESSION_2: SessionSummary = {
  id: 2,
  startedAt: "2026-12-24T09:30:00+08:00",
  endedAt: "2026-12-24T09:31:00+08:00",
  sourceLang: "ja",
  targetLang: "zh-CN",
  title: null,
  favorite: false,
  segmentCount: 1,
  preview: "good morning",
};

const SEGMENTS_1: SubtitleSegment[] = [
  {
    id: 11,
    sessionId: 1,
    tsMs: Date.parse("2026-12-25T10:00:01+08:00"),
    original: "hello",
    translated: "你好",
    detectedLang: "en",
    durationMs: 800,
    latencyMs: 320,
  },
  {
    id: 12,
    sessionId: 1,
    tsMs: Date.parse("2026-12-25T10:00:05+08:00"),
    original: "world",
    translated: null,
    detectedLang: "en",
    durationMs: 700,
    latencyMs: 1800,
  },
];

const RUNNING_SESSION: SessionSummary = {
  id: 3,
  startedAt: "2026-12-25T11:00:00+08:00",
  endedAt: null,
  sourceLang: "en",
  targetLang: "zh-CN",
  title: null,
  favorite: false,
  segmentCount: 1,
  preview: "live now",
};

const IDLE_STATE: PipelineState = {
  running: false,
  sessionId: null,
  phase: "idle",
  error: null,
};

const RUNNING_STATE: PipelineState = {
  running: true,
  sessionId: RUNNING_SESSION.id,
  phase: "listening",
  error: null,
};

const SEGMENTS_2: SubtitleSegment[] = [
  {
    id: 21,
    sessionId: 2,
    tsMs: Date.parse("2026-12-24T09:30:02+08:00"),
    original: "ohayou",
    translated: "早上好",
    detectedLang: "ja",
    durationMs: 500,
    latencyMs: 250,
  },
];

function clock(tsMs: number): string {
  const date = new Date(tsMs);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function buildSegments(startId: number, count: number): SubtitleSegment[] {
  const base = Date.parse("2026-12-25T10:00:00+08:00");
  return Array.from({ length: count }, (_, index) => {
    const id = startId + index;
    return {
      id,
      sessionId: SESSION_1.id,
      tsMs: base + id * 1000,
      original: `原文 ${id}`,
      translated: `译文 ${id}`,
      detectedLang: "en",
      durationMs: 500,
      latencyMs: 100,
    };
  });
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <PipelineProvider>
          <HistoryPage />
        </PipelineProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getPipelineState).mockReset().mockResolvedValue(IDLE_STATE);
  vi.mocked(startSession).mockReset();
  vi.mocked(stopSession).mockReset();
  vi.mocked(listSessions).mockResolvedValue([]);
  vi.mocked(sessionSegments).mockResolvedValue([]);
  vi.mocked(deleteSession).mockResolvedValue(undefined);
  vi.mocked(clearHistory).mockResolvedValue(undefined);
  vi.mocked(searchHistory).mockResolvedValue([]);
  vi.mocked(renameSession).mockResolvedValue(undefined);
  vi.mocked(exportSession).mockResolvedValue(null);
  vi.mocked(setSessionFavorite).mockReset().mockResolvedValue(undefined);
  vi.mocked(deleteSegment).mockReset().mockResolvedValue(undefined);
  vi.mocked(retranslateSegment).mockReset().mockResolvedValue({
    ...(SEGMENTS_1[1] as SubtitleSegment),
    translated: "世界",
  });
  clipboardMock.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: clipboardMock },
    configurable: true,
  });
});

test("shows empty state when no sessions", async () => {
  renderPage();

  expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  const icon = screen.getByTestId("history-empty-icon");
  expect(icon.querySelector("svg")).not.toBeNull();
  expect(screen.getByText(/完成一次翻译会话/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "导出 Markdown" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "导出" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "清空历史" })).not.toBeInTheDocument();
});

test("selecting a session loads and shows its segments", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1, SESSION_2]);
  vi.mocked(sessionSegments).mockImplementation(async (sessionId) =>
    sessionId === 1 ? SEGMENTS_1 : SEGMENTS_2,
  );
  renderPage();

  // 列表加载后自动选中第一条会话并加载字幕。
  await waitFor(() => expect(sessionSegments).toHaveBeenCalledWith(1, 200, 0));
  expect(await screen.findByText("你好")).toBeInTheDocument();
  expect(screen.getByText(clock(SEGMENTS_1[0].tsMs))).toBeInTheDocument();
  expect(screen.getByText(clock(SEGMENTS_1[1].tsMs))).toBeInTheDocument();
  expect(screen.getByText("world")).toBeInTheDocument();
  expect(screen.getByText("翻译失败")).toBeInTheDocument();
  expect(screen.getByText("1800 ms")).toBeInTheDocument();
  expect(screen.getByText("English → 简体中文")).toBeInTheDocument();

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /good morning/ }));

  await waitFor(() => expect(sessionSegments).toHaveBeenCalledWith(2, 200, 0));
  expect(await screen.findByText("早上好")).toBeInTheDocument();
  expect(screen.getByText("ohayou")).toBeInTheDocument();
  expect(screen.getByText("日本語 → 简体中文")).toBeInTheDocument();
  expect(screen.queryByText("翻译失败")).not.toBeInTheDocument();
});

test("shows the language chip only when the detected language changes between rows", async () => {
  const mixed: SubtitleSegment[] = [
    { ...(SEGMENTS_1[0] as SubtitleSegment), id: 101, detectedLang: "en" },
    { ...(SEGMENTS_1[0] as SubtitleSegment), id: 102, detectedLang: "en" },
    { ...(SEGMENTS_1[0] as SubtitleSegment), id: 103, detectedLang: "ja" },
    { ...(SEGMENTS_1[0] as SubtitleSegment), id: 104, detectedLang: "ja" },
  ];
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(mixed);
  renderPage();

  expect(await screen.findAllByText("你好")).toHaveLength(4);
  expect(screen.getAllByText("EN")).toHaveLength(1);
  expect(screen.getAllByText("JA")).toHaveLength(1);
  const transcript = screen.getByRole("list", { name: "字幕记录" });
  const rows = within(transcript).getAllByRole("listitem");
  expect(within(rows[0] as HTMLElement).getByText("EN")).toBeInTheDocument();
  expect(within(rows[1] as HTMLElement).queryByText("EN")).not.toBeInTheDocument();
  expect(within(rows[2] as HTMLElement).getByText("JA")).toBeInTheDocument();
  expect(within(rows[3] as HTMLElement).queryByText("JA")).not.toBeInTheDocument();
});

test("shows session title in list and detail header, falling back to date", async () => {
  const titled: SessionSummary = { ...SESSION_1, title: "产品晨会" };
  vi.mocked(listSessions).mockResolvedValue([titled, SESSION_2]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  expect(screen.getByRole("heading", { name: "产品晨会" })).toBeInTheDocument();
  const list = screen.getByRole("list", { name: "历史会话" });
  expect(within(list).getByText("产品晨会")).toBeInTheDocument();
  expect(within(list).getByText(formatDateTime(SESSION_1.startedAt))).toBeInTheDocument();
  const untitled = within(list).getByRole("button", { name: /good morning/ });
  expect(untitled).toHaveTextContent(formatDateTime(SESSION_2.startedAt));
});

test("groups sessions by day in the list when not searching", async () => {
  const now = new Date();
  const todayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0).toISOString();
  const yesterdayIso = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
    9,
    0,
    0,
  ).toISOString();
  const earlierIso = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 5,
    8,
    0,
    0,
  ).toISOString();
  vi.mocked(listSessions).mockResolvedValue([
    { ...SESSION_1, id: 1, startedAt: todayIso, preview: "today preview" },
    { ...SESSION_1, id: 2, startedAt: yesterdayIso, preview: "yesterday preview" },
    { ...SESSION_1, id: 3, startedAt: earlierIso, preview: "earlier preview" },
  ]);
  vi.mocked(sessionSegments).mockResolvedValue([]);
  renderPage();

  await screen.findByText("today preview");
  const list = screen.getByRole("list", { name: "历史会话" });
  const items = within(list).getAllByRole("listitem");
  const textOf = (item: HTMLElement) => item.textContent ?? "";
  const todayLabelIndex = items.findIndex((item) => textOf(item) === "今天");
  const yesterdayLabelIndex = items.findIndex((item) => textOf(item) === "昨天");
  const earlierLabelIndex = items.findIndex((item) => textOf(item) === "更早");
  const todayIndex = items.findIndex((item) => textOf(item).includes("today preview"));
  const yesterdayIndex = items.findIndex((item) => textOf(item).includes("yesterday preview"));
  const earlierIndex = items.findIndex((item) => textOf(item).includes("earlier preview"));

  expect(todayLabelIndex).toBeGreaterThanOrEqual(0);
  expect(yesterdayLabelIndex).toBeGreaterThanOrEqual(0);
  expect(earlierLabelIndex).toBeGreaterThanOrEqual(0);
  expect(todayLabelIndex).toBeLessThan(todayIndex);
  expect(todayIndex).toBeLessThan(yesterdayLabelIndex);
  expect(yesterdayLabelIndex).toBeLessThan(yesterdayIndex);
  expect(yesterdayIndex).toBeLessThan(earlierLabelIndex);
  expect(earlierLabelIndex).toBeLessThan(earlierIndex);
});

test("search debounces, shows match badge and snippet, highlights and scrolls to first match", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1, SESSION_2]);
  vi.mocked(sessionSegments).mockImplementation(async (sessionId) =>
    sessionId === 1 ? SEGMENTS_1 : SEGMENTS_2,
  );
  const searchResult: SessionSearchResult = {
    session: { ...SESSION_1, title: "晨会纪要" },
    matches: [SEGMENTS_1[0] as SubtitleSegment],
    matchCount: 1,
  };
  vi.mocked(searchHistory).mockResolvedValue([searchResult]);
  renderPage();

  await screen.findByText("你好");
  const scrollSpy = vi.spyOn(Element.prototype, "scrollIntoView");

  const user = userEvent.setup();
  const input = screen.getByRole("searchbox", { name: "搜索会话" });
  await user.type(input, "hello");
  expect(searchHistory).not.toHaveBeenCalled();

  await waitFor(() => expect(searchHistory).toHaveBeenCalledWith("hello"));
  expect(searchHistory).toHaveBeenCalledTimes(1);
  expect(await screen.findByText("1 处匹配")).toBeInTheDocument();

  const list = screen.getByRole("list", { name: "历史会话" });
  expect(within(list).getByText("晨会纪要")).toBeInTheDocument();
  expect(within(list).getByText("hello")).toBeInTheDocument();
  for (const label of ["今天", "昨天", "更早"]) {
    expect(within(list).queryByText(label)).not.toBeInTheDocument();
  }

  await waitFor(() =>
    expect(document.querySelector('[data-segment-id="11"]')).toHaveAttribute(
      "data-highlighted",
      "true",
    ),
  );
  const highlighted = document.querySelector<HTMLElement>('[data-segment-id="11"]');
  expect(document.querySelector('[data-segment-id="12"]')).not.toHaveAttribute("data-highlighted");
  expect(scrollSpy).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
  expect(scrollSpy.mock.contexts).toContain(highlighted);

  await user.clear(input);
  await waitFor(() => expect(screen.queryByText("1 处匹配")).not.toBeInTheDocument());
  expect(await screen.findByText("good morning")).toBeInTheDocument();
  const expectedGroup = groupSessionsByDay([SESSION_1], new Date())[0]?.label ?? "";
  expect(expectedGroup.length).toBeGreaterThan(0);
  expect(screen.getAllByText(expectedGroup).length).toBeGreaterThan(0);
  scrollSpy.mockRestore();
});

test("search shows empty state and ignores whitespace-only queries", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(searchHistory).mockResolvedValue([]);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  const input = screen.getByRole("searchbox", { name: "搜索会话" });

  await user.click(input);
  await user.keyboard("   ");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(searchHistory).not.toHaveBeenCalled();

  await user.clear(input);
  await user.type(input, "zzz");
  await waitFor(() => expect(searchHistory).toHaveBeenCalledWith("zzz"));
  expect(await screen.findByText("没有匹配的会话")).toBeInTheDocument();
  expect(screen.getByText("从左侧选择一个会话查看字幕详情")).toBeInTheDocument();
});

test("search failure shows inline error with retry", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(searchHistory)
    .mockRejectedValueOnce({ kind: "database", message: "搜索失败" })
    .mockResolvedValueOnce([
      { session: SESSION_1, matches: [SEGMENTS_1[0] as SubtitleSegment], matchCount: 1 },
    ]);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.type(screen.getByRole("searchbox", { name: "搜索会话" }), "hello");

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("搜索会话失败");
  expect(alert).toHaveTextContent("搜索失败");

  await user.click(within(alert).getByRole("button", { name: "重试" }));
  await waitFor(() => expect(searchHistory).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("1 处匹配")).toBeInTheDocument();
});

test("renames a session inline from the detail header and updates list and header", async () => {
  let renamedTitle: string | null = null;
  vi.mocked(listSessions).mockImplementation(async () => [
    { ...SESSION_1, title: renamedTitle },
    SESSION_2,
  ]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(renameSession).mockImplementation(async (_sessionId, title) => {
    renamedTitle = title;
  });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "重命名会话" }));
  const input = screen.getByLabelText("会话标题");
  expect(input).toHaveValue("");
  await user.type(input, "产品晨会");
  await user.keyboard("{Enter}");

  await waitFor(() => expect(renameSession).toHaveBeenCalledWith(1, "产品晨会"));
  expect(
    await screen.findByRole("heading", { name: "产品晨会" }),
  ).toBeInTheDocument();
  const list = screen.getByRole("list", { name: "历史会话" });
  expect(within(list).getByText("产品晨会")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByLabelText("会话标题")).not.toBeInTheDocument());
  await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2));
});

test("rename trims on blur, clears to null, and cancels on Escape", async () => {
  let title: string | null = "旧标题";
  vi.mocked(listSessions).mockImplementation(async () => [
    { ...SESSION_1, title },
    SESSION_2,
  ]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(renameSession).mockImplementation(async (_sessionId, next) => {
    title = next;
  });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();

  // Esc 取消不保存。
  await user.click(screen.getByRole("button", { name: "重命名会话" }));
  let input = screen.getByLabelText("会话标题");
  expect(input).toHaveValue("旧标题");
  await user.clear(input);
  await user.type(input, "临时标题");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByLabelText("会话标题")).not.toBeInTheDocument());
  expect(renameSession).not.toHaveBeenCalled();
  expect(screen.getByRole("heading", { name: "旧标题" })).toBeInTheDocument();

  // 失焦保存并去除首尾空白。
  await user.click(screen.getByRole("button", { name: "重命名会话" }));
  input = screen.getByLabelText("会话标题");
  fireEvent.change(input, { target: { value: "  晨间同步  " } });
  await user.tab();
  await waitFor(() => expect(renameSession).toHaveBeenCalledWith(1, "晨间同步"));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "晨间同步" })).toBeInTheDocument(),
  );

  // 清空输入保存为 null。
  await user.click(screen.getByRole("button", { name: "重命名会话" }));
  input = screen.getByLabelText("会话标题");
  await user.clear(input);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(renameSession).toHaveBeenCalledWith(1, null));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: formatDateTime(SESSION_1.startedAt) })).toBeInTheDocument(),
  );
});

test("rename failure shows error toast and keeps editing", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(renameSession).mockRejectedValueOnce({
    kind: "validation",
    message: "标题不能超过 80 个字符",
  });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "重命名会话" }));
  const input = screen.getByLabelText("会话标题");
  await user.type(input, "新标题");
  await user.keyboard("{Enter}");

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("标题不能超过 80 个字符")),
  );
  expect(screen.getByLabelText("会话标题")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText("会话标题")).toHaveFocus());
  expect(screen.queryByRole("heading", { name: "新标题" })).not.toBeInTheDocument();
});

test("copies all segments and single segments to the clipboard", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: clipboardMock },
    configurable: true,
  });
  await user.click(screen.getByRole("button", { name: "复制全部" }));
  await waitFor(() => expect(clipboardMock).toHaveBeenCalledWith("hello\n你好\n\nworld"));
  expect(toast.success).toHaveBeenCalledWith("已复制到剪贴板");

  clipboardMock.mockClear();
  const copyButtons = screen.getAllByRole("button", { name: "复制字幕" });
  expect(copyButtons).toHaveLength(2);
  await user.click(copyButtons[0] as HTMLElement);
  await waitFor(() => expect(clipboardMock).toHaveBeenCalledWith("hello\n你好"));

  clipboardMock.mockClear();
  await user.click(copyButtons[1] as HTMLElement);
  await waitFor(() => expect(clipboardMock).toHaveBeenCalledWith("world"));
});

test("clipboard failure shows error toast", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  clipboardMock.mockRejectedValueOnce(new Error("权限被拒绝"));
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: clipboardMock },
    configurable: true,
  });
  await user.click(screen.getByRole("button", { name: "复制全部" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("复制失败")),
  );
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("权限被拒绝"));
  expect(toast.success).not.toHaveBeenCalled();
});

test("filters failed segments and restores all", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  const filter = screen.getByRole("group", { name: "字幕筛选" });
  expect(within(filter).getByRole("button", { name: "全部" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await user.click(within(filter).getByRole("button", { name: "仅看失败 (1)" }));
  expect(screen.queryByText("你好")).not.toBeInTheDocument();
  expect(screen.getByText("world")).toBeInTheDocument();
  expect(screen.getByText("翻译失败")).toBeInTheDocument();
  expect(within(filter).getByRole("button", { name: "仅看失败 (1)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await user.click(within(filter).getByRole("button", { name: "全部" }));
  expect(screen.getByText("你好")).toBeInTheDocument();
  expect(screen.getByText("world")).toBeInTheDocument();
});

test("hides the failed filter while searching and shows all matched segments", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(searchHistory).mockResolvedValue([
    { session: SESSION_1, matches: [SEGMENTS_1[0] as SubtitleSegment], matchCount: 1 },
  ]);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "仅看失败 (1)" }));
  expect(screen.queryByText("你好")).not.toBeInTheDocument();

  await user.type(screen.getByRole("searchbox", { name: "搜索会话" }), "hello");
  await waitFor(() => expect(searchHistory).toHaveBeenCalledWith("hello"));
  expect(await screen.findByText("1 处匹配")).toBeInTheDocument();

  expect(screen.queryByRole("group", { name: "字幕筛选" })).not.toBeInTheDocument();
  expect(screen.getByText("你好")).toBeInTheDocument();
  expect(screen.getByText("world")).toBeInTheDocument();
  expect(document.querySelector('[data-segment-id="11"]')).toHaveAttribute(
    "data-highlighted",
    "true",
  );
});

test("keeps the failed filter usable when live refetch clears failures", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(getPipelineState).mockResolvedValue(RUNNING_STATE);
  vi.mocked(sessionSegments)
    .mockResolvedValueOnce(SEGMENTS_1)
    .mockResolvedValue(
      SEGMENTS_1.map((segment) =>
        segment.translated === null ? { ...segment, translated: "世界" } : segment,
      ),
    );
  renderPage();

  await screen.findByText("翻译失败");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "仅看失败 (1)" }));
  expect(screen.getByText("world")).toBeInTheDocument();

  await waitFor(
    () => expect(screen.getByText("该会话没有翻译失败的字幕")).toBeInTheDocument(),
    { timeout: 3000 },
  );
  const retainedFilter = screen.getByRole("group", { name: "字幕筛选" });
  expect(within(retainedFilter).getByRole("button", { name: "仅看失败 (0)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(vi.mocked(listSessions).mock.calls.length).toBeGreaterThanOrEqual(2);

  await user.click(within(retainedFilter).getByRole("button", { name: "全部" }));
  expect(screen.queryByText("该会话没有翻译失败的字幕")).not.toBeInTheDocument();
  expect(screen.getByText("你好")).toBeInTheDocument();
  expect(screen.getByText("世界")).toBeInTheDocument();
});

test("does not poll while the pipeline is idle", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1700));
  });
  expect(listSessions).toHaveBeenCalledTimes(1);
  expect(sessionSegments).toHaveBeenCalledTimes(1);
});

test("delete confirm calls deleteSession and refreshes list", async () => {
  vi.mocked(listSessions)
    .mockResolvedValueOnce([SESSION_1])
    .mockResolvedValueOnce([]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^删除会话/ }));

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("删除会话")).toBeInTheDocument();
  expect(within(dialog).getByText(/不可撤销/)).toBeInTheDocument();
  expect(deleteSession).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "确认删除" }));

  await waitFor(() => expect(deleteSession).toHaveBeenCalledWith(1));
  await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已删除会话"));
  expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("delete cancel does not call deleteSession", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^删除会话/ }));

  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "取消" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(deleteSession).not.toHaveBeenCalled();
});

test("clear history confirm calls clearHistory and refreshes list", async () => {
  vi.mocked(listSessions)
    .mockResolvedValueOnce([SESSION_1])
    .mockResolvedValueOnce([]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const listPanel = screen.getByRole("complementary");
  expect(within(listPanel).getByRole("heading", { name: "会话列表" })).toBeInTheDocument();
  const clearButton = within(listPanel).getByRole("button", { name: "清空历史" });
  const user = userEvent.setup();
  await user.click(clearButton);

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("清空历史记录")).toBeInTheDocument();
  expect(clearHistory).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "确认清空" }));

  await waitFor(() => expect(clearHistory).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已清空历史记录"));
  expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
});

test("export dialog exports the selected format and toasts the saved path", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(exportSession)
    .mockResolvedValueOnce("C:/tmp/a.srt")
    .mockResolvedValueOnce(null);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "导出" }));
  let dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("导出会话")).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Markdown (.md)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(within(dialog).getByRole("button", { name: "WebVTT (.vtt)" })).toBeInTheDocument();

  await user.click(within(dialog).getByRole("button", { name: "SRT 字幕 (.srt)" }));
  expect(within(dialog).getByRole("button", { name: "SRT 字幕 (.srt)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(within(dialog).getByRole("button", { name: "导出" }));

  await waitFor(() => expect(exportSession).toHaveBeenCalledWith(1, "srt"));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("C:/tmp/a.srt")),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

  await user.click(screen.getByRole("button", { name: "导出" }));
  dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "导出" }));
  await waitFor(() => expect(exportSession).toHaveBeenCalledTimes(2));
  expect(exportSession).toHaveBeenLastCalledWith(1, "md");
  await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已取消"));
});

test("export confirm is disabled while exporting", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  let resolveExport: (value: string | null) => void = () => {};
  vi.mocked(exportSession).mockImplementation(
    () =>
      new Promise<string | null>((resolve) => {
        resolveExport = resolve;
      }),
  );
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "导出" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "导出" }));

  await waitFor(() => expect(exportSession).toHaveBeenCalledWith(1, "md"));
  await waitFor(() =>
    expect(within(dialog).getByRole("button", { name: "导出" })).toBeDisabled(),
  );
  expect(within(dialog).getByRole("button", { name: "取消" })).toBeDisabled();
  expect(within(dialog).getByRole("button", { name: "SRT 字幕 (.srt)" })).toBeDisabled();

  await act(async () => {
    resolveExport("C:/tmp/a.md");
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("C:/tmp/a.md"));
});

test("shows error state with retry when sessions fail to load", async () => {
  vi.mocked(listSessions)
    .mockRejectedValueOnce({ kind: "database", message: "读取历史失败" })
    .mockResolvedValueOnce([]);
  renderPage();

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("读取历史失败");

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "重试" }));

  await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
});

test("shows segments error with retry", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments)
    .mockRejectedValueOnce({ kind: "database", message: "读取字幕失败" })
    .mockResolvedValueOnce(SEGMENTS_1);
  renderPage();

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("读取字幕失败");

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "重试" }));

  expect(await screen.findByText("你好")).toBeInTheDocument();
  expect(sessionSegments).toHaveBeenCalledTimes(2);
});

test("delete failure shows error toast and keeps the dialog open", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(deleteSession).mockRejectedValueOnce({ kind: "database", message: "删除失败" });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^删除会话/ }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认删除" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("删除失败")),
  );
  expect(toast.success).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});

test("clear failure shows error toast", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(clearHistory).mockRejectedValueOnce({ kind: "database", message: "清空失败" });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "清空历史" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认清空" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("清空失败")),
  );
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});

test("export failure shows error toast and keeps the dialog open", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(exportSession).mockRejectedValueOnce({
    kind: "io",
    message: "写入文件失败",
  });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "导出" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "导出" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("写入文件失败")),
  );
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});

test("disables deleting the running session and clearing history while running", async () => {
  vi.mocked(listSessions).mockResolvedValue([RUNNING_SESSION, SESSION_2]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(getPipelineState).mockResolvedValue(RUNNING_STATE);
  renderPage();

  const runningRow = (await screen.findByText("live now")).closest("li") as HTMLElement;
  expect(runningRow).not.toBeNull();
  const activeDelete = within(runningRow).getByRole("button", { name: /^删除会话/ });
  const clearButton = await screen.findByRole("button", { name: "清空历史" });

  await waitFor(() => expect(within(runningRow).getByText("进行中")).toBeInTheDocument());
  await waitFor(() => expect(activeDelete).toBeDisabled());
  expect(clearButton).toBeDisabled();

  const completedRow = screen.getByText("good morning").closest("li") as HTMLElement;
  const completedDelete = within(completedRow).getByRole("button", { name: /^删除会话/ });
  expect(completedDelete).toBeEnabled();
  expect(within(completedRow).queryByText("进行中")).not.toBeInTheDocument();

  // 禁用态点击不会打开确认框或调用删除接口。
  const user = userEvent.setup();
  await user.click(activeDelete);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(deleteSession).not.toHaveBeenCalled();

  // 会话停止后，进行中徽标消失，删除与清空恢复可用。
  await waitFor(() => expect(eventMocks.handlers.pipelineState).toBeTypeOf("function"));
  await act(async () => {
    eventMocks.handlers.pipelineState?.(IDLE_STATE);
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "清空历史" })).toBeEnabled());
  expect(screen.queryByText("进行中")).not.toBeInTheDocument();
  const deleteButtons = screen.getAllByRole("button", { name: /^删除会话/ });
  expect(deleteButtons).toHaveLength(2);
  for (const button of deleteButtons) expect(button).toBeEnabled();
});

test("keeps delete and clear enabled when the pipeline is idle", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  await waitFor(() => expect(getPipelineState).toHaveBeenCalled());
  expect(screen.getByRole("button", { name: /^删除会话/ })).toBeEnabled();
  expect(screen.getByRole("button", { name: "清空历史" })).toBeEnabled();
  expect(screen.queryByText("进行中")).not.toBeInTheDocument();
});

test("blocks clear confirm if a session starts while the dialog is open", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "清空历史" }));
  const dialog = await screen.findByRole("dialog");

  await waitFor(() => expect(eventMocks.handlers.pipelineState).toBeTypeOf("function"));
  await act(async () => {
    eventMocks.handlers.pipelineState?.(RUNNING_STATE);
  });
  await user.click(within(dialog).getByRole("button", { name: "确认清空" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("会话进行中，请先停止后再清空"),
  );
  expect(clearHistory).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("blocks delete confirm if the session starts while the dialog is open", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /^删除会话/ }));
  const dialog = await screen.findByRole("dialog");

  await waitFor(() => expect(eventMocks.handlers.pipelineState).toBeTypeOf("function"));
  await act(async () => {
    eventMocks.handlers.pipelineState?.({ ...RUNNING_STATE, sessionId: SESSION_1.id });
  });
  await user.click(within(dialog).getByRole("button", { name: "确认删除" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("会话进行中，请先停止后再删除"),
  );
  expect(deleteSession).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("loads more segments at the next offset, dedupes by id, and hides the button on a short page", async () => {
  const firstPage = buildSegments(1, 200);
  const duplicate = firstPage[199] as SubtitleSegment;
  const secondPage = [duplicate, ...buildSegments(201, 29)];
  vi.mocked(listSessions).mockResolvedValue([{ ...SESSION_1, segmentCount: 229 }]);
  vi.mocked(sessionSegments)
    .mockResolvedValueOnce(firstPage)
    .mockResolvedValueOnce(secondPage);
  renderPage();

  expect(await screen.findByText("译文 1", undefined, { timeout: 3000 })).toBeInTheDocument();
  expect(document.querySelectorAll('[data-segment-id="1"]')).toHaveLength(1);
  const loadMoreButton = screen.getByRole("button", { name: "加载更多" });
  expect(loadMoreButton).toBeEnabled();

  const user = userEvent.setup();
  await user.click(loadMoreButton);

  await waitFor(() => expect(sessionSegments).toHaveBeenLastCalledWith(1, 200, 200));
  expect(await screen.findByText("译文 229")).toBeInTheDocument();
  expect(document.querySelectorAll('[data-segment-id="200"]')).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument();
});

test("polling refreshes the loaded range and shows newly added segments", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(getPipelineState).mockResolvedValue({ ...RUNNING_STATE, sessionId: SESSION_1.id });
  vi.mocked(sessionSegments)
    .mockResolvedValueOnce([SEGMENTS_1[0] as SubtitleSegment])
    .mockResolvedValue(SEGMENTS_1);
  renderPage();

  expect(await screen.findByText("你好")).toBeInTheDocument();
  expect(screen.queryByText("world")).not.toBeInTheDocument();

  await waitFor(() => expect(screen.getByText("world")).toBeInTheDocument(), { timeout: 3000 });
  expect(sessionSegments).toHaveBeenLastCalledWith(1, 200, 0);
});

test("retries a failed segment translation and updates the detail list", async () => {
  const updated = { ...(SEGMENTS_1[1] as SubtitleSegment), translated: "世界" };
  let currentSegments = SEGMENTS_1;
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockImplementation(async () => currentSegments);
  let resolveRetry: (value: SubtitleSegment) => void = () => {};
  vi.mocked(retranslateSegment).mockImplementation(
    () =>
      new Promise<SubtitleSegment>((resolve) => {
        resolveRetry = resolve;
      }),
  );
  renderPage();

  await screen.findByText("翻译失败");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "重试翻译" }));

  await waitFor(() => expect(retranslateSegment).toHaveBeenCalledWith(12));
  const pendingButton = screen.getByRole("button", { name: "重试翻译" });
  expect(pendingButton).toBeDisabled();
  expect(pendingButton).toHaveAttribute("aria-busy", "true");

  currentSegments = SEGMENTS_1.map((segment) => (segment.id === 12 ? updated : segment));
  await act(async () => {
    resolveRetry(updated);
  });

  expect(await screen.findByText("世界")).toBeInTheDocument();
  expect(screen.queryByText("翻译失败")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "重试翻译" })).not.toBeInTheDocument();
  expect(toast.success).toHaveBeenCalledWith("已重新翻译");
});

test("retry failure shows an error toast and keeps the failed segment", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(retranslateSegment).mockRejectedValueOnce({
    kind: "translation",
    message: "翻译服务不可用",
  });
  renderPage();

  await screen.findByText("翻译失败");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "重试翻译" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("翻译服务不可用")),
  );
  expect(toast.success).not.toHaveBeenCalled();
  expect(screen.getByText("翻译失败")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "重试翻译" })).toBeEnabled();
});

test("toggles favorite from the session card and detail header and refetches", async () => {
  let favorite = false;
  vi.mocked(listSessions).mockImplementation(async () => [
    { ...SESSION_1, favorite },
    SESSION_2,
  ]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(setSessionFavorite).mockImplementation(async (_sessionId, next) => {
    favorite = next;
  });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  const cardRow = within(screen.getByRole("list", { name: "历史会话" }))
    .getByText("hello")
    .closest("li") as HTMLElement;
  const cardStar = within(cardRow).getByRole("button", { name: "收藏会话" });
  expect(cardStar).toHaveAttribute("aria-pressed", "false");

  await user.click(cardStar);
  await waitFor(() => expect(setSessionFavorite).toHaveBeenCalledWith(1, true));
  await waitFor(() =>
    expect(within(cardRow).getByRole("button", { name: "取消收藏会话" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );
  await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2));

  const detailHeader = screen
    .getByRole("button", { name: "复制全部" })
    .closest("header") as HTMLElement;
  const detailStar = within(detailHeader).getByRole("button", { name: "取消收藏会话" });
  expect(detailStar).toHaveAttribute("aria-pressed", "true");

  await user.click(detailStar);
  await waitFor(() => expect(setSessionFavorite).toHaveBeenLastCalledWith(1, false));
  await waitFor(() =>
    expect(
      within(detailHeader).getByRole("button", { name: "收藏会话" }),
    ).toHaveAttribute("aria-pressed", "false"),
  );
  expect(within(cardRow).getByRole("button", { name: "收藏会话" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

test("favorite failure shows an error toast and leaves the star unchanged", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(setSessionFavorite).mockRejectedValueOnce({
    kind: "database",
    message: "写入收藏失败",
  });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  const cardRow = within(screen.getByRole("list", { name: "历史会话" }))
    .getByText("hello")
    .closest("li") as HTMLElement;
  await user.click(within(cardRow).getByRole("button", { name: "收藏会话" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("写入收藏失败")),
  );
  expect(toast.success).not.toHaveBeenCalled();
  expect(within(cardRow).getByRole("button", { name: "收藏会话" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

test("favorites filter narrows sessions and search results with a distinct empty state", async () => {
  vi.mocked(listSessions).mockResolvedValue([
    { ...SESSION_1, favorite: true },
    { ...SESSION_2, favorite: false },
  ]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(searchHistory).mockResolvedValue([
    {
      session: { ...SESSION_1, title: "收藏结果", favorite: true },
      matches: [SEGMENTS_1[0] as SubtitleSegment],
      matchCount: 1,
    },
    {
      session: { ...SESSION_2, title: "未收藏结果", favorite: false },
      matches: [SEGMENTS_2[0] as SubtitleSegment],
      matchCount: 1,
    },
  ]);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  const filter = screen.getByRole("group", { name: "会话筛选" });
  expect(within(filter).getByRole("button", { name: "全部" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await user.click(within(filter).getByRole("button", { name: "收藏" }));
  expect(within(filter).getByRole("button", { name: "收藏" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    within(screen.getByRole("list", { name: "历史会话" })).getByText("hello"),
  ).toBeInTheDocument();
  expect(screen.queryByText("good morning")).not.toBeInTheDocument();

  await user.type(screen.getByRole("searchbox", { name: "搜索会话" }), "hello");
  await waitFor(() => expect(searchHistory).toHaveBeenCalledWith("hello"));
  const list = await screen.findByRole("list", { name: "历史会话" });
  expect(within(list).getByText("收藏结果")).toBeInTheDocument();
  expect(within(list).queryByText("未收藏结果")).not.toBeInTheDocument();
  // 收藏筛选仍保留在侧栏。
  expect(screen.getByRole("group", { name: "会话筛选" })).toBeInTheDocument();

  await user.clear(screen.getByRole("searchbox", { name: "搜索会话" }));
  await waitFor(() => expect(screen.queryByText("收藏结果")).not.toBeInTheDocument());
  // 收藏筛选仍生效：未收藏的 SESSION_2 不出现。
  expect(screen.queryByText("good morning")).not.toBeInTheDocument();
  await user.click(within(filter).getByRole("button", { name: "全部" }));
  expect(await screen.findByText("good morning")).toBeInTheDocument();
});

test("empty favorites shows distinct text and keeps the filter switchable", async () => {
  vi.mocked(listSessions).mockResolvedValue([{ ...SESSION_1, favorite: false }]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  const filter = screen.getByRole("group", { name: "会话筛选" });
  await user.click(within(filter).getByRole("button", { name: "收藏" }));

  expect(screen.getByText("还没有收藏的会话")).toBeInTheDocument();
  expect(screen.queryByText("还没有历史记录")).not.toBeInTheDocument();
  expect(screen.getByText("从左侧选择一个会话查看字幕详情")).toBeInTheDocument();

  await user.click(within(filter).getByRole("button", { name: "全部" }));
  expect(await screen.findByText("你好")).toBeInTheDocument();
});

test("favorites filter stays applied during live refetch", async () => {
  let sessions = [{ ...SESSION_1, favorite: false }];
  vi.mocked(listSessions).mockImplementation(async () => sessions);
  vi.mocked(getPipelineState).mockResolvedValue({
    ...RUNNING_STATE,
    sessionId: SESSION_2.id,
  });
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(
    within(screen.getByRole("group", { name: "会话筛选" })).getByRole("button", { name: "收藏" }),
  );
  expect(screen.getByText("还没有收藏的会话")).toBeInTheDocument();

  sessions = [{ ...SESSION_1, favorite: true }];
  await waitFor(
    () =>
      expect(
        within(screen.getByRole("list", { name: "历史会话" })).getByText("hello"),
      ).toBeInTheDocument(),
    { timeout: 3000 },
  );
  expect(screen.queryByText("还没有收藏的会话")).not.toBeInTheDocument();
});

test("deletes a segment after confirm, updates failed count and refreshes sessions", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  let resolveDelete: () => void = () => {};
  vi.mocked(deleteSegment).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        resolveDelete = resolve;
      }),
  );
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  expect(screen.getByRole("button", { name: "仅看失败 (1)" })).toBeInTheDocument();

  const deleteButtons = screen.getAllByRole("button", { name: "删除字幕" });
  expect(deleteButtons).toHaveLength(2);
  await user.click(deleteButtons[1] as HTMLElement);

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("删除字幕")).toBeInTheDocument();
  expect(within(dialog).getByText(/不可撤销/)).toBeInTheDocument();
  expect(deleteSegment).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
  await waitFor(() => expect(deleteSegment).toHaveBeenCalledWith(12));
  expect(within(dialog).getByRole("button", { name: "确认删除" })).toBeDisabled();
  expect(within(dialog).getByRole("button", { name: "确认删除" })).toHaveAttribute(
    "aria-busy",
    "true",
  );
  // 弹窗打开时背景被 aria-hidden，用 DOM 查询确认行内删除按钮同时禁用。
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    'button[aria-label="删除字幕"]',
  )) {
    expect(button).toBeDisabled();
  }

  await act(async () => {
    resolveDelete();
  });

  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已删除字幕"));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByText("world")).not.toBeInTheDocument();
  expect(screen.queryByText("翻译失败")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /仅看失败/ })).not.toBeInTheDocument();
  expect(screen.getByText("你好")).toBeInTheDocument();
  await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2));
});

test("segment delete cancel does not call deleteSegment", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getAllByRole("button", { name: "删除字幕" })[0] as HTMLElement);
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "取消" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(deleteSegment).not.toHaveBeenCalled();
  expect(screen.getByText("你好")).toBeInTheDocument();
});

test("segment delete failure keeps the dialog open with inline error and toast", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(deleteSegment).mockRejectedValueOnce({ kind: "database", message: "删除字幕失败啦" });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getAllByRole("button", { name: "删除字幕" })[0] as HTMLElement);
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认删除" }));

  const alert = await within(dialog).findByRole("alert");
  expect(alert).toHaveTextContent("删除字幕失败啦");
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("删除字幕失败啦"));
  expect(toast.success).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.getByText("你好")).toBeInTheDocument();
});

test("disables segment deletion for the running session until it stops", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(getPipelineState).mockResolvedValue({ ...RUNNING_STATE, sessionId: SESSION_1.id });
  renderPage();

  await screen.findByText("进行中");
  await screen.findByText("你好");
  await waitFor(() => {
    const buttons = screen.getAllByRole("button", { name: "删除字幕" });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toBeDisabled();
  });

  const user = userEvent.setup();
  await user.click(screen.getAllByRole("button", { name: "删除字幕" })[0] as HTMLElement);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(deleteSegment).not.toHaveBeenCalled();

  await waitFor(() => expect(eventMocks.handlers.pipelineState).toBeTypeOf("function"));
  await act(async () => {
    eventMocks.handlers.pipelineState?.(IDLE_STATE);
  });
  await waitFor(() => {
    const buttons = screen.getAllByRole("button", { name: "删除字幕" });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toBeEnabled();
  });
});

test("shows empty detail state after deleting the last segment", async () => {
  vi.mocked(listSessions).mockResolvedValue([{ ...SESSION_1, segmentCount: 1 }]);
  vi.mocked(sessionSegments).mockResolvedValue([SEGMENTS_1[0] as SubtitleSegment]);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "删除字幕" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "确认删除" }));

  await waitFor(() => expect(deleteSegment).toHaveBeenCalledWith(11));
  await waitFor(() => expect(screen.queryByText("你好")).not.toBeInTheDocument());
  expect(screen.getByText("该会话没有字幕记录")).toBeInTheDocument();
});
