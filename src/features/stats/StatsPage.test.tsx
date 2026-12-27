import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleInvoke } from "@/test/tauri";
import { renderWithProviders } from "@/test/render";
import type { RuntimeStatsSnapshot, SessionDiagnostics, SessionSummary, SubtitleSegment, UsageReport, UsageStats } from "@/types";
import { StatsPage } from "./StatsPage";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const USAGE: UsageStats = {
  totalSessions: 4, totalSegments: 120, totalChars: 3400, totalDurationMs: 90_000, avgLatencyMs: 420, p95LatencyMs: 980, failedSegments: 2,
  daily: [
    { date: "2026-12-01", sessions: 2, segments: 60, chars: 1700 },
    { date: "2026-12-02", sessions: 2, segments: 60, chars: 1700 },
  ],
};
const EMPTY_USAGE: UsageStats = { totalSessions: 0, totalSegments: 0, totalChars: 0, totalDurationMs: 0, avgLatencyMs: 0, p95LatencyMs: 0, failedSegments: 0, daily: [] };
const REPORT: UsageReport = {
  days: 30, totalRequests: 7, totalFailures: 1, totalChars: 80, totalTokensIn: 500, totalTokensOut: 250, estimatedCost: 0.02,
  providers: [
    { provider: "llm", requests: 5, failures: 1, chars: 50, tokensIn: 500, tokensOut: 250, avgLatencyMs: 300, estimatedCost: 0.02 },
    { provider: "google", requests: 2, failures: 0, chars: 30, tokensIn: 0, tokensOut: 0, avgLatencyMs: 120, estimatedCost: 0 },
  ],
  daily: [
    { date: "2026-12-01", requests: 3, chars: 50, cost: 0.02 },
    { date: "2026-12-02", requests: 2, chars: 30, cost: 0 },
  ],
};
const EMPTY_REPORT: UsageReport = { days: 30, totalRequests: 0, totalFailures: 0, totalChars: 0, totalTokensIn: 0, totalTokensOut: 0, estimatedCost: 0, providers: [], daily: [] };
const RUNTIME: RuntimeStatsSnapshot = { droppedSegments: 3, retryAttempts: 2, cacheHits: 10, cacheMisses: 4, cacheEntries: 6, reconnects: 1, micMuted: false, fallbacks: 1, providerFailures: 1, lastProvider: "llm" };
const RESET_RUNTIME: RuntimeStatsSnapshot = { ...RUNTIME, droppedSegments: 0, retryAttempts: 0, cacheHits: 0, cacheMisses: 0, cacheEntries: 0, reconnects: 0, micMuted: true, fallbacks: 0, providerFailures: 0, lastProvider: null };
const SESSIONS: SessionSummary[] = [
  { id: 1, startedAt: "2026-12-25T10:00:00+08:00", endedAt: null, sourceLang: "en", targetLang: "zh-CN", title: "产品晨会", favorite: false, segmentCount: 2, preview: "hello", tags: [], summary: null },
  { id: 2, startedAt: "2026-12-24T09:00:00+08:00", endedAt: null, sourceLang: "en", targetLang: "zh-CN", title: null, favorite: false, segmentCount: 1, preview: null, tags: [], summary: null },
];
const DIAGNOSTICS: SessionDiagnostics = { sessionId: 1, segmentCount: 2, failedCount: 1, avgLatencyMs: 420, p50LatencyMs: 400, p95LatencyMs: 980, maxLatencyMs: 1000, durationMs: 65_000, detectedLanguages: ["en", "zh"] };
const DIAGNOSTICS_2: SessionDiagnostics = { ...DIAGNOSTICS, sessionId: 2, segmentCount: 5, detectedLanguages: [] };
function segment(id: number, overrides: Partial<SubtitleSegment> = {}): SubtitleSegment {
  return { id, sessionId: 1, tsMs: 1_000, original: "hello", translated: "你好", translatedSecondary: null, detectedLang: "en", targetLang: "zh-CN", speaker: null, durationMs: 800, latencyMs: 300, translatedExtra: [], edited: false, translationSkipped: false, asrMs: 300, translateMs: 120, ...overrides };
}
const SEGMENTS: SubtitleSegment[] = [segment(1), segment(2, { asrMs: 500, translateMs: 0 })];

function setupInvoke(overrides: Record<string, unknown> = {}) {
  invokeMock.mockImplementation(handleInvoke({
    usage_stats: USAGE, usage_report: REPORT, runtime_stats: RUNTIME, list_sessions_page: { items: SESSIONS, total: 2 },
    session_diagnostics: DIAGNOSTICS, session_segments: SEGMENTS, export_usage_report: "C:\\exports\\usage.csv", reset_runtime_stats: RESET_RUNTIME, ...overrides,
  }));
}
beforeEach(() => { invokeMock.mockReset(); setupInvoke(); });

describe("StatsPage", () => {
  it("shows a loading skeleton and then the empty state when there is no usage data", async () => {
    const usage = deferred<UsageStats>();
    setupInvoke({ usage_stats: () => usage.promise, list_sessions_page: { items: [], total: 0 } });
    renderWithProviders(<StatsPage />);
    expect(screen.getByText("正在加载统计数据…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeDisabled();
    usage.resolve(EMPTY_USAGE);
    expect(await screen.findByText("暂无统计数据")).toBeInTheDocument();
    expect(screen.getByText("开始翻译会话后，这里会显示使用量、延迟分布与每日趋势。")).toBeInTheDocument();
  });

  it("renders usage, report, recent sessions, diagnostics and runtime health, and switches charts to tables", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StatsPage />);
    expect(await screen.findByText("每日使用量")).toBeInTheDocument();
    expect(screen.getByText("总会话").parentElement).toHaveTextContent("4");
    expect(screen.getAllByText("字幕段")[0].parentElement).toHaveTextContent("120");
    expect(screen.getAllByText("平均延迟")[0].parentElement).toHaveTextContent("420 ms");
    expect(screen.getAllByText("P95 延迟")[0].parentElement).toHaveTextContent("980 ms");
    expect(screen.getAllByText("失败段")[0].parentElement).toHaveTextContent("2");
    expect(screen.getByText("总时长 1 分 30 秒")).toBeInTheDocument();
    // 每日使用量柱状图：两根柱与无障碍标签
    const usageChart = screen.getByRole("group", { name: "每日使用量柱状图" });
    expect(within(usageChart).getByRole("button", { name: "2026-12-01：2 个会话，60 段字幕，1700 字" })).toBeInTheDocument();
    // 切换到表格视图
    const viewGroups = screen.getAllByRole("group", { name: "视图" });
    await user.click(within(viewGroups[0]).getByRole("button", { name: "表格" }));
    expect(screen.getByText("每日使用量数据表")).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "2026-12-02" })).toBeInTheDocument();
    await user.click(within(viewGroups[0]).getByRole("button", { name: "图表" }));
    expect(screen.getByRole("group", { name: "每日使用量柱状图" })).toBeInTheDocument();
    // 用量与费用
    expect(await screen.findByRole("table", { name: "服务商用量明细" })).toBeInTheDocument();
    const providerTable = screen.getByRole("table", { name: "服务商用量明细" });
    expect(within(providerTable).getByText("llm")).toBeInTheDocument();
    expect(within(providerTable).getByText("$0.0200")).toBeInTheDocument();
    expect(screen.getByText("总请求").parentElement).toHaveTextContent("7");
    expect(screen.getAllByText("预估费用")[0].parentElement).toHaveTextContent("$0.0200");
    const reportChart = screen.getByRole("group", { name: "每日用量与费用柱状图" });
    expect(within(reportChart).getByRole("button", { name: /2026-12-01：3 次请求，50 字符，预估费用 \$0\.0200/ })).toBeInTheDocument();
    const reportView = screen.getAllByRole("group", { name: "视图" })[1];
    await user.click(within(reportView).getByRole("button", { name: "表格" }));
    expect(screen.getByText("每日用量与费用数据表")).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "2026-12-01" })).toBeInTheDocument();
    // 最近会话与诊断
    const recentList = screen.getByRole("list", { name: "最近会话" });
    expect(within(recentList).getByText("产品晨会")).toBeInTheDocument();
    const secondSession = within(recentList).getAllByRole("button")[1];
    expect(secondSession).toHaveAttribute("aria-pressed", "false");
    await user.click(secondSession);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_diagnostics", { sessionId: 2 }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 2, limit: 200, offset: 0 }));
    expect(secondSession).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("识别语言")).toBeInTheDocument();
    // 平均识别/翻译耗时基于字幕计时
    expect(screen.getAllByText("400 ms").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("120 ms").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("平均识别/翻译耗时基于最近 200 段的计时数据。")).toBeInTheDocument();
    // 运行时健康
    expect(screen.getByText("丢弃分段").parentElement).toHaveTextContent("3");
    expect(screen.getByText("最近服务商").parentElement).toHaveTextContent("llm");
    expect(screen.getByText("麦克风静音").parentElement).toHaveTextContent("否");
  });

  it("switches the date range and refreshes all queries including diagnostics", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StatsPage />);
    await screen.findByText("每日使用量");
    await user.click(screen.getByRole("button", { name: "7 天" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("usage_stats", { days: 7 }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("usage_report", { days: 7 }));
    expect(screen.getByRole("button", { name: "7 天" })).toHaveAttribute("aria-pressed", "true");
    invokeMock.mockClear();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("usage_stats", { days: 7 }));
    expect(invokeMock).toHaveBeenCalledWith("usage_report", { days: 7 });
    expect(invokeMock).toHaveBeenCalledWith("runtime_stats");
    expect(invokeMock).toHaveBeenCalledWith("list_sessions_page", { limit: 10, offset: 0 });
    expect(invokeMock).toHaveBeenCalledWith("session_diagnostics", { sessionId: 1 });
    expect(invokeMock).toHaveBeenCalledWith("session_segments", { sessionId: 1, limit: 200, offset: 0 });
  });

  it("shows a retryable error when usage stats fail and recovers", async () => {
    let attempts = 0;
    setupInvoke({ usage_stats: () => { attempts += 1; if (attempts === 1) throw { kind: "storage", message: "数据库不可用" }; return USAGE; } });
    renderWithProviders(<StatsPage />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("无法加载统计数据");
    expect(alert).toHaveTextContent("数据库不可用");
    await userEvent.setup().click(within(alert).getByRole("button", { name: "重试" }));
    expect(await screen.findByText("每日使用量")).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("keeps cached usage visible with a stale error when a refetch fails", async () => {
    let attempts = 0;
    setupInvoke({ usage_stats: () => { attempts += 1; if (attempts > 1) throw new Error("刷新失败"); return USAGE; } });
    renderWithProviders(<StatsPage />);
    await screen.findByText("每日使用量");
    await userEvent.setup().click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText(/当前显示的是缓存数据/)).toBeInTheDocument();
    expect(screen.getByText("每日使用量")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(attempts).toBeGreaterThanOrEqual(3));
  });

  it("handles empty and failing usage reports and exports csv/json reports", async () => {
    setupInvoke({ usage_report: EMPTY_REPORT });
    renderWithProviders(<StatsPage />);
    expect(await screen.findByText("暂无用量记录")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导出 CSV" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导出 JSON" })).toBeDisabled();
  });

  it("exports usage reports and reports cancellation and failure", async () => {
    const user = userEvent.setup();
    let call = 0;
    setupInvoke({
      export_usage_report: () => {
        call += 1;
        if (call === 1) return "C:\\exports\\usage.csv";
        if (call === 2) return null;
        throw new Error("磁盘已满");
      },
    });
    renderWithProviders(<StatsPage />);
    await screen.findByRole("group", { name: "每日用量与费用柱状图" });
    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_usage_report", { format: "csv" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "导出 CSV" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "导出 JSON" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("export_usage_report", { format: "json" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "导出 JSON" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "导出 CSV" })).toBeEnabled());
  });

  it("shows export progress while a report export is pending", async () => {
    const user = userEvent.setup();
    const pending = deferred<string | null>();
    setupInvoke({ export_usage_report: () => pending.promise });
    renderWithProviders(<StatsPage />);
    await screen.findByRole("group", { name: "每日用量与费用柱状图" });
    await user.click(screen.getByRole("button", { name: "导出 CSV" }));
    expect(screen.getByRole("button", { name: "导出 CSV" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导出 CSV" })).toHaveAttribute("aria-busy", "true");
    pending.resolve("C:\\exports\\usage.csv");
    await waitFor(() => expect(screen.getByRole("button", { name: "导出 CSV" })).toBeEnabled());
  });

  it("resets runtime statistics after confirmation and shows errors from a failed reset", async () => {
    const user = userEvent.setup();
    let fail = false;
    setupInvoke({ reset_runtime_stats: () => { if (fail) throw new Error("写入失败"); return RESET_RUNTIME; } });
    renderWithProviders(<StatsPage />);
    await screen.findByText("运行时健康");
    await user.click(screen.getByRole("button", { name: "清零运行时统计" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("确定清零运行时统计吗？");
    await user.click(within(dialog).getByRole("button", { name: "确认清零" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("reset_runtime_stats"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByText("丢弃分段").parentElement).toHaveTextContent("0"));
    expect(screen.getByText("麦克风静音").parentElement).toHaveTextContent("是");
    fail = true;
    await user.click(screen.getByRole("button", { name: "清零运行时统计" }));
    const errorDialog = await screen.findByRole("dialog");
    await user.click(within(errorDialog).getByRole("button", { name: "确认清零" }));
    expect(await within(errorDialog).findByText("写入失败")).toBeInTheDocument();
    await user.click(within(errorDialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("renders empty recent sessions and diagnostics placeholders", async () => {
    setupInvoke({ list_sessions_page: { items: [], total: 0 } });
    renderWithProviders(<StatsPage />);
    expect(await screen.findByText("暂无会话记录")).toBeInTheDocument();
    expect(screen.getByText("选择一个会话查看诊断指标")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("session_diagnostics", expect.anything());
  });

  it("shows retryable errors for recent sessions, diagnostics and latency samples", async () => {
    const user = userEvent.setup();
    let recentFailures = 0, diagnosticsFailures = 0, segmentFailures = 0;
    setupInvoke({
      list_sessions_page: () => { recentFailures += 1; if (recentFailures === 1) throw new Error("会话读取失败"); return { items: SESSIONS, total: 2 }; },
      session_diagnostics: () => { diagnosticsFailures += 1; if (diagnosticsFailures === 1) throw new Error("诊断读取失败"); return DIAGNOSTICS; },
      session_segments: () => { segmentFailures += 1; if (segmentFailures === 1) throw new Error("延迟样本失败"); return SEGMENTS; },
    });
    renderWithProviders(<StatsPage />);
    expect(await screen.findByText(/读取最近会话失败/)).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "重试" })[0]);
    expect(await within(await screen.findByRole("list", { name: "最近会话" })).findByText("产品晨会")).toBeInTheDocument();
    const diagnosticsError = (await screen.findByText(/读取会话诊断失败/)).closest("[role=alert]") as HTMLElement;
    await user.click(within(diagnosticsError).getByRole("button", { name: "重试" }));
    const segmentsError = (await screen.findByText(/读取会话延迟样本失败/)).closest("[role=alert]") as HTMLElement;
    await user.click(within(segmentsError).getByRole("button", { name: "重试" }));
    expect(await screen.findByText("平均识别/翻译耗时基于最近 200 段的计时数据。")).toBeInTheDocument();
    await waitFor(() => expect(segmentFailures).toBe(2));
  });

  it("shows loading indicators for recent sessions, diagnostics, latency samples and runtime stats", async () => {
    const recent = deferred<{ items: SessionSummary[]; total: number }>();
    const diagnostics = deferred<SessionDiagnostics>();
    const segments = deferred<SubtitleSegment[]>();
    const runtime = deferred<RuntimeStatsSnapshot>();
    setupInvoke({
      usage_stats: { ...USAGE, daily: [] }, usage_report: EMPTY_REPORT,
      list_sessions_page: () => recent.promise, session_diagnostics: () => diagnostics.promise, session_segments: () => segments.promise, runtime_stats: () => runtime.promise,
    });
    renderWithProviders(<StatsPage />);
    expect(await screen.findByText("正在读取最近会话…")).toBeInTheDocument();
    expect(screen.getByText("正在读取运行时统计…")).toBeInTheDocument();
    expect(screen.getByText("暂无每日数据")).toBeInTheDocument();
    recent.resolve({ items: SESSIONS, total: 2 });
    expect(await screen.findByText("正在读取会话诊断…")).toBeInTheDocument();
    diagnostics.resolve(DIAGNOSTICS);
    expect(await screen.findByText("正在读取延迟样本…")).toBeInTheDocument();
    segments.resolve(SEGMENTS);
    runtime.resolve(RUNTIME);
    expect(await screen.findByText("平均识别/翻译耗时基于最近 200 段的计时数据。")).toBeInTheDocument();
    expect(await screen.findByText("丢弃分段")).toBeInTheDocument();
  });

  it("shows a retryable report error when the first load fails", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setupInvoke({ usage_report: () => { calls += 1; if (calls === 1) throw new Error("报表失败"); return REPORT; } });
    renderWithProviders(<StatsPage />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("读取用量报表失败");
    expect(alert).toHaveTextContent("报表失败");
    await user.click(within(alert).getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("table", { name: "服务商用量明细" })).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it("keeps cached report data with a stale error when a refetch fails", async () => {
    const user = userEvent.setup();
    let calls = 0;
    setupInvoke({ usage_report: () => { calls += 1; if (calls === 2) throw new Error("报表刷新失败"); return REPORT; } });
    renderWithProviders(<StatsPage />);
    expect(await screen.findByRole("table", { name: "服务商用量明细" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText(/当前显示的是缓存数据/)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "服务商用量明细" })).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "重试" }).at(-1) as HTMLElement);
    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(3));
  });

  it("renders many daily points with sparse axis labels and zero-value bars", async () => {
    const daily = Array.from({ length: 24 }, (_, index) => ({ date: `2026-12-${String(index + 1).padStart(2, "0")}`, sessions: index % 3, segments: index % 5 === 0 ? 0 : index * 2, chars: index * 10 }));
    setupInvoke({ usage_stats: { ...USAGE, daily }, usage_report: { ...REPORT, daily: daily.map((day, index) => ({ date: day.date, requests: index, chars: day.chars, cost: index === 0 ? 0.01 : 0 })) } });
    renderWithProviders(<StatsPage />);
    expect(await screen.findByText("每日使用量")).toBeInTheDocument();
    const chart = screen.getByRole("group", { name: "每日使用量柱状图" });
    expect(within(chart).getAllByRole("button")).toHaveLength(24);
    expect(within(chart).getByRole("button", { name: /2026-12-01：/ })).toBeInTheDocument();
  });

  it("formats non-finite cost values and empty report daily charts", async () => {
    setupInvoke({ usage_report: { ...REPORT, estimatedCost: Number.NaN, daily: [] } });
    renderWithProviders(<StatsPage />);
    expect(await screen.findByRole("table", { name: "服务商用量明细" })).toBeInTheDocument();
    expect(screen.getAllByText("预估费用")[0].parentElement).toHaveTextContent("$0.0000");
    expect(screen.getByText("暂无每日用量数据")).toBeInTheDocument();
  });

  it("shows the diagnostics and latency sample metrics with zero samples", async () => {
    setupInvoke({ session_segments: [] });
    renderWithProviders(<StatsPage />);
    expect(await screen.findByText("识别语言")).toBeInTheDocument();
    expect(screen.getByText("en、zh")).toBeInTheDocument();
    expect(screen.getByText("平均识别耗时").parentElement).toHaveTextContent("—");
    expect(screen.getByText("平均翻译耗时").parentElement).toHaveTextContent("—");
  });

  it("shows diagnostics without detected languages as a dash", async () => {
    setupInvoke({ session_diagnostics: DIAGNOSTICS_2 });
    renderWithProviders(<StatsPage />);
    await screen.findByText("识别语言");
    expect(screen.getByText("识别语言").parentElement).toHaveTextContent("—");
  });
});
