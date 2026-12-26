import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  clearHistory,
  deleteSession,
  exportSessionMarkdown,
  listSessions,
  sessionSegments,
} from "@/lib/api/history";
import type { SessionSummary, SubtitleSegment } from "@/types";
import { HistoryPage } from "./HistoryPage";

vi.mock("@/lib/api/history", () => ({
  listSessions: vi.fn(),
  sessionSegments: vi.fn(),
  deleteSession: vi.fn(),
  clearHistory: vi.fn(),
  sessionMarkdown: vi.fn(),
  exportSessionMarkdown: vi.fn(),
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
  segmentCount: 2,
  preview: "hello",
};

const SESSION_2: SessionSummary = {
  id: 2,
  startedAt: "2026-12-24T09:30:00+08:00",
  endedAt: "2026-12-24T09:31:00+08:00",
  sourceLang: "ja",
  targetLang: "zh-CN",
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
        <HistoryPage />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listSessions).mockResolvedValue([]);
  vi.mocked(sessionSegments).mockResolvedValue([]);
  vi.mocked(deleteSession).mockResolvedValue(undefined);
  vi.mocked(clearHistory).mockResolvedValue(undefined);
  vi.mocked(exportSessionMarkdown).mockResolvedValue(null);
});

test("shows empty state when no sessions", async () => {
  renderPage();

  expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
  const icon = screen.getByTestId("history-empty-icon");
  expect(icon.querySelector("svg")).not.toBeNull();
  expect(screen.getByText(/完成一次翻译会话/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "导出 Markdown" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "清空历史" })).not.toBeInTheDocument();
});

test("selecting a session loads and shows its segments", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1, SESSION_2]);
  vi.mocked(sessionSegments).mockImplementation(async (sessionId) =>
    sessionId === 1 ? SEGMENTS_1 : SEGMENTS_2,
  );
  renderPage();

  // 列表加载后自动选中第一条会话并加载字幕。
  await waitFor(() => expect(sessionSegments).toHaveBeenCalledWith(1));
  expect(await screen.findByText("你好")).toBeInTheDocument();
  expect(screen.getByText(clock(SEGMENTS_1[0].tsMs))).toBeInTheDocument();
  expect(screen.getByText(clock(SEGMENTS_1[1].tsMs))).toBeInTheDocument();
  expect(screen.getByText("world")).toBeInTheDocument();
  expect(screen.getByText("翻译失败")).toBeInTheDocument();
  expect(screen.getByText("1800 ms")).toBeInTheDocument();
  expect(screen.getByText("English → 简体中文")).toBeInTheDocument();

  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /good morning/ }));

  await waitFor(() => expect(sessionSegments).toHaveBeenCalledWith(2));
  expect(await screen.findByText("早上好")).toBeInTheDocument();
  expect(screen.getByText("ohayou")).toBeInTheDocument();
  expect(screen.getByText("日本語 → 简体中文")).toBeInTheDocument();
  expect(screen.queryByText("翻译失败")).not.toBeInTheDocument();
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
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "清空历史" }));

  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("清空历史记录")).toBeInTheDocument();
  expect(clearHistory).not.toHaveBeenCalled();

  await user.click(within(dialog).getByRole("button", { name: "确认清空" }));

  await waitFor(() => expect(clearHistory).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(listSessions).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已清空历史记录"));
  expect(await screen.findByText("还没有历史记录")).toBeInTheDocument();
});

test("export calls exportSessionMarkdown and toasts the saved path", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(exportSessionMarkdown)
    .mockResolvedValueOnce("C:/tmp/a.md")
    .mockResolvedValueOnce(null);
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "导出 Markdown" }));

  await waitFor(() => expect(exportSessionMarkdown).toHaveBeenCalledWith(1));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("C:/tmp/a.md")),
  );

  await user.click(screen.getByRole("button", { name: "导出 Markdown" }));
  await waitFor(() => expect(exportSessionMarkdown).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(toast.message).toHaveBeenCalledWith("已取消"));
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

test("export failure shows error toast", async () => {
  vi.mocked(listSessions).mockResolvedValue([SESSION_1]);
  vi.mocked(sessionSegments).mockResolvedValue(SEGMENTS_1);
  vi.mocked(exportSessionMarkdown).mockRejectedValueOnce({
    kind: "io",
    message: "写入文件失败",
  });
  renderPage();

  await screen.findByText("你好");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "导出 Markdown" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("写入文件失败")),
  );
});
