import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, BarChart3, Clock, Coins, FileDown, FileText, Gauge, LoaderCircle, RefreshCw, RotateCcw, Timer, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { resetRuntimeStats, runtimeStats } from "@/lib/api/app";
import { toErrorMessage } from "@/lib/api/errors";
import { exportUsageReport, listSessionsPage, sessionDiagnostics, sessionSegments, usageReport, usageStats } from "@/lib/api/history";
import { formatDateTime } from "@/lib/format";
import { formatDuration, useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { RuntimeStatsSnapshot, SessionDiagnostics, SessionSummary, UsageDay, UsageReport, UsageStats } from "@/types";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
const RANGE_OPTIONS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 7, label: "7 天" },
  { days: 30, label: "30 天" },
  { days: 90, label: "90 天" },
  { days: 0, label: "全部" },
];
const RECENT_LIMIT = 10;
const LATENCY_SAMPLE_LIMIT = 200;
const EMPTY_RECENT: SessionSummary[] = [];
function formatUsd(cost: number): string {
  const value = Number.isFinite(cost) ? cost : 0;
  return `$${value.toFixed(4)}`;
}
function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_80%,transparent)] px-3.5 py-3">
      <p className="text-[11px] font-medium text-ink-faint">{label}</p>
      <p className="mt-1 font-mono text-[20px] font-semibold leading-6 tracking-tight tabular-nums text-ink">{value}</p>
      {hint ? <p className="mt-0.5 text-[10.5px] leading-4 text-ink-faint">{hint}</p> : null}
    </div>
  );
}
function PanelHeading({ icon: Icon, title, action }: { icon: typeof BarChart3; title: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-[13px] font-semibold text-ink"><Icon className="h-4 w-4 text-primary" aria-hidden="true" />{title}</h2>
      {action}
    </div>
  );
}
function StatsLoading() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">{[0, 1, 2, 3, 4, 5].map((index) => <Skeleton key={index} className="h-[74px] w-full" />)}</div>
      <Skeleton className="h-52 w-full" />
      <div className="grid gap-4 lg:grid-cols-2"><Skeleton className="h-48 w-full" /><Skeleton className="h-48 w-full" /></div>
    </div>
  );
}
function DiagnosticsMetrics({ diagnostics, asrAvgMs, translateAvgMs }: { diagnostics: SessionDiagnostics; asrAvgMs: number | null; translateAvgMs: number | null }) {
  const { t, locale } = useI18n();
  const rows: ReadonlyArray<[string, string]> = [
    [t("字幕段"), String(diagnostics.segmentCount)],
    [t("失败段"), String(diagnostics.failedCount)],
    [t("平均延迟"), `${diagnostics.avgLatencyMs} ms`],
    [t("P50 延迟"), `${diagnostics.p50LatencyMs} ms`],
    [t("P95 延迟"), `${diagnostics.p95LatencyMs} ms`],
    [t("最大延迟"), `${diagnostics.maxLatencyMs} ms`],
    [t("平均识别耗时"), asrAvgMs !== null ? `${asrAvgMs} ms` : "—"],
    [t("平均翻译耗时"), translateAvgMs !== null ? `${translateAvgMs} ms` : "—"],
    [t("会话时长"), formatDuration(locale, diagnostics.durationMs / 1000)],
    [t("识别语言"), diagnostics.detectedLanguages.length > 0 ? diagnostics.detectedLanguages.join("、") : "—"],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-3 text-[12.5px]"><dt className="text-ink-faint">{label}</dt><dd className="truncate font-mono tabular-nums text-ink" title={value}>{value}</dd></div>
      ))}
    </dl>
  );
}
function RuntimeStatsGrid({ stats }: { stats: RuntimeStatsSnapshot }) {
  const { t } = useI18n();
  const rows: ReadonlyArray<[string, string]> = [
    [t("丢弃分段"), String(stats.droppedSegments)],
    [t("重试次数"), String(stats.retryAttempts)],
    [t("回退次数"), String(stats.fallbacks ?? 0)],
    [t("服务商失败"), String(stats.providerFailures ?? 0)],
    [t("最近服务商"), stats.lastProvider ?? "—"],
    [t("缓存命中"), String(stats.cacheHits)],
    [t("缓存未命中"), String(stats.cacheMisses)],
    [t("缓存条目"), String(stats.cacheEntries)],
    [t("重连次数"), String(stats.reconnects)],
    [t("麦克风静音"), stats.micMuted ? t("是") : t("否")],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-3 text-[12.5px]"><dt className="text-ink-faint">{label}</dt><dd className="font-mono tabular-nums text-ink">{value}</dd></div>
      ))}
    </dl>
  );
}
function DailyChart({ daily }: { daily: UsageStats["daily"] }) {
  const { t } = useI18n();
  const [view, setView] = useState<"chart" | "table">("chart");
  if (daily.length === 0) return <div className="panel-inset flex h-44 items-center justify-center text-xs text-ink-muted">{t("暂无每日数据")}</div>;
  const maxSegments = Math.max(...daily.map((day) => day.segments), 0);
  const labelStep = Math.ceil(daily.length / 10);
  return (
    <div role="group" aria-label={t("每日使用量")} className="flex flex-col gap-2">
      <div className="flex justify-end">
        <Button type="button" variant="outline" size="sm" className="h-7 rounded-lg px-2 text-xs" aria-pressed={view === "table"} onClick={() => setView((current) => (current === "chart" ? "table" : "chart"))}>{view === "chart" ? t("表格视图") : t("图表视图")}</Button>
      </div>
      {view === "table" ? (
        <div className="panel-inset overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12px]">
            <caption className="pb-2 text-left text-[11px] font-medium text-ink-faint">{t("每日使用量数据表")}</caption>
            <thead>
              <tr className="border-b border-line text-[11px] text-ink-faint">
                <th scope="col" className="py-2 pr-3 font-medium">{t("日期")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("会话")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("字幕段")}</th>
                <th scope="col" className="py-2 pl-3 text-right font-medium">{t("字数")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {daily.map((day) => (
                <tr key={day.date} className="text-ink">
                  <th scope="row" className="py-2 pr-3 font-mono text-[11.5px] font-medium text-ink">{day.date}</th>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{day.sessions}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{day.segments}</td>
                  <td className="py-2 pl-3 text-right font-mono tabular-nums">{day.chars}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div role="group" aria-label={t("每日使用量柱状图")} className="panel-inset h-48 overflow-x-auto px-3 py-3">
          <div className="flex h-full min-w-full items-stretch gap-1">
            {daily.map((day, index) => {
              const percent = maxSegments > 0 ? Math.max(3, (day.segments / maxSegments) * 100) : 0;
              const showLabel = daily.length <= 16 || index === 0 || index === daily.length - 1 || index % labelStep === 0;
              const label = t("{date}：{sessions} 个会话，{segments} 段字幕，{chars} 字", { date: day.date, sessions: day.sessions, segments: day.segments, chars: day.chars });
              return (
                <button key={day.date} type="button" aria-label={label} className="group relative flex h-full min-w-[10px] flex-1 flex-col items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
                  <span aria-hidden="true" className="pointer-events-none absolute left-1/2 top-0 z-10 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-[var(--surface-2)] px-2 py-1 text-[10.5px] text-ink shadow-sm group-hover:block group-focus-visible:block">{label}</span>
                  <span className="flex w-full flex-1 items-end"><span aria-hidden="true" className="w-full rounded-t-sm bg-gradient-to-t from-primary/45 to-primary transition-[height] duration-300" style={{ height: `${percent}%` }} /></span>
                  <span aria-hidden="true" className={cn("whitespace-nowrap font-mono text-[9px] tabular-nums text-ink-faint", !showLabel && "invisible")}>{day.date.slice(5)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
function DailyUsageCostChart({ daily }: { daily: UsageDay[] }) {
  const { t } = useI18n();
  const [view, setView] = useState<"chart" | "table">("chart");
  if (daily.length === 0) return <div className="panel-inset flex h-40 items-center justify-center text-xs text-ink-muted">{t("暂无每日用量数据")}</div>;
  const hasCost = daily.some((day) => day.cost > 0);
  const metric = (day: UsageDay) => (hasCost ? day.cost : day.requests);
  const max = Math.max(...daily.map(metric), 0);
  const labelStep = Math.ceil(daily.length / 10);
  return (
    <div role="group" aria-label={t("每日用量与费用")} className="flex flex-col gap-2">
      <div className="flex justify-end">
        <Button type="button" variant="outline" size="sm" className="h-7 rounded-lg px-2 text-xs" aria-pressed={view === "table"} onClick={() => setView((current) => (current === "chart" ? "table" : "chart"))}>{view === "chart" ? t("表格视图") : t("图表视图")}</Button>
      </div>
      {view === "table" ? (
        <div className="panel-inset overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12px]">
            <caption className="pb-2 text-left text-[11px] font-medium text-ink-faint">{t("每日用量与费用数据表")}</caption>
            <thead>
              <tr className="border-b border-line text-[11px] text-ink-faint">
                <th scope="col" className="py-2 pr-3 font-medium">{t("日期")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("请求")}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t("字符")}</th>
                <th scope="col" className="py-2 pl-3 text-right font-medium">{t("费用")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {daily.map((day) => (
                <tr key={day.date} className="text-ink">
                  <th scope="row" className="py-2 pr-3 font-mono text-[11.5px] font-medium text-ink">{day.date}</th>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{day.requests}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{day.chars}</td>
                  <td className="py-2 pl-3 text-right font-mono tabular-nums">{formatUsd(day.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div role="group" aria-label={t("每日用量与费用柱状图")} className="panel-inset h-44 overflow-x-auto px-3 py-3">
          <div className="flex h-full min-w-full items-stretch gap-1">
            {daily.map((day, index) => {
              const percent = max > 0 ? Math.max(3, (metric(day) / max) * 100) : 0;
              const showLabel = daily.length <= 16 || index === 0 || index === daily.length - 1 || index % labelStep === 0;
              const label = t("{date}：{requests} 次请求，{chars} 字符，预估费用 {cost}", { date: day.date, requests: day.requests, chars: day.chars, cost: formatUsd(day.cost) });
              return (
                <button key={day.date} type="button" aria-label={label} className="group relative flex h-full min-w-[10px] flex-1 flex-col items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
                  <span aria-hidden="true" className="pointer-events-none absolute left-1/2 top-0 z-10 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-[var(--surface-2)] px-2 py-1 text-[10.5px] text-ink shadow-sm group-hover:block group-focus-visible:block">{label}</span>
                  <span className="flex w-full flex-1 items-end"><span aria-hidden="true" className="w-full rounded-t-sm bg-gradient-to-t from-warning/40 to-warning transition-[height] duration-300" style={{ height: `${percent}%` }} /></span>
                  <span aria-hidden="true" className={cn("whitespace-nowrap font-mono text-[9px] tabular-nums text-ink-faint", !showLabel && "invisible")}>{day.date.slice(5)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
function UsageCostSection({ report, loading, error, fetching, exporting, onRetry, onExport }: { report: UsageReport | undefined; loading: boolean; error: unknown; fetching: boolean; exporting: "csv" | "json" | null; onRetry: () => void; onExport: (format: "csv" | "json") => void }) {
  const { t } = useI18n();
  const empty = report !== undefined && report.totalRequests === 0 && report.providers.length === 0;
  return (
    <section className="panel flex flex-col gap-4 p-5">
      <PanelHeading icon={Coins} title={t("用量与费用")} action={(
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" onClick={onRetry} disabled={fetching} aria-busy={fetching}><RefreshCw className={cn("h-3.5 w-3.5", fetching && "animate-spin")} aria-hidden="true" />{t("刷新")}</Button>
          <Button variant="outline" size="sm" className="h-7 rounded-lg px-2 text-xs" onClick={() => onExport("csv")} disabled={exporting !== null || !report || empty} aria-busy={exporting === "csv"}>{exporting === "csv" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <FileDown className="h-3.5 w-3.5" aria-hidden="true" />}{t("导出 CSV")}</Button>
          <Button variant="outline" size="sm" className="h-7 rounded-lg px-2 text-xs" onClick={() => onExport("json")} disabled={exporting !== null || !report || empty} aria-busy={exporting === "json"}>{exporting === "json" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <FileDown className="h-3.5 w-3.5" aria-hidden="true" />}{t("导出 JSON")}</Button>
        </div>
      )} />
      {loading ? (
        <div role="status" className="flex items-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在读取用量报表…")}</div>
      ) : error && !report ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] text-destructive-text"><TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /><span>{t("{prefix}：{error}", { prefix: t("读取用量报表失败"), error: toErrorMessage(error) })}</span><Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onRetry}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
      ) : empty ? (
        <p className="text-xs text-ink-muted">{t("暂无用量记录")}</p>
      ) : report ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <StatCard label={t("总请求")} value={report.totalRequests} />
            <StatCard label={t("失败请求")} value={report.totalFailures} />
            <StatCard label={t("总字符")} value={report.totalChars} />
            <StatCard label={t("Tokens 输入/输出")} value={`${report.totalTokensIn} / ${report.totalTokensOut}`} />
            <StatCard label={t("预估费用")} value={formatUsd(report.estimatedCost)} hint={t("按 LLM 价格配置估算，其他服务商按默认价格")} />
          </div>
          <div className="overflow-x-auto">
            <table aria-label={t("服务商用量明细")} className="w-full min-w-[680px] border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-line text-[11px] text-ink-faint">
                  <th scope="col" className="py-2 pr-3 font-medium">{t("服务商")}</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">{t("请求")}</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">{t("失败")}</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">{t("字符数")}</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">{t("Tokens 输入/输出")}</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">{t("平均延迟")}</th>
                  <th scope="col" className="py-2 pl-3 text-right font-medium">{t("预估费用")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {report.providers.map((provider) => (
                  <tr key={provider.provider} className="text-ink">
                    <th scope="row" className="py-2 pr-3 font-mono text-[11.5px] font-medium text-ink">{provider.provider}</th>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{provider.requests}</td>
                    <td className={cn("px-3 py-2 text-right font-mono tabular-nums", provider.failures > 0 && "text-destructive-text")}>{provider.failures}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{provider.chars}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{provider.tokensIn} / {provider.tokensOut}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{provider.avgLatencyMs} ms</td>
                    <td className="py-2 pl-3 text-right font-mono tabular-nums">{formatUsd(provider.estimatedCost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col gap-2">
            <p className="text-[11px] font-medium text-ink-faint">{t("每日用量与费用")}</p>
            <DailyUsageCostChart daily={report.daily} />
            <p className="text-[11px] leading-relaxed text-ink-faint">{t("有费用数据时柱高表示每日预估费用，否则表示请求次数；悬停或聚焦可查看明细。")}</p>
          </div>
        </>
      ) : null}
    </section>
  );
}
/** 使用统计：时间范围、汇总指标、每日柱状图、用量与费用、最近会话诊断、运行时健康指标。 */
export function StatsPage() {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const [days, setDays] = useState(30);
  const [manualSessionId, setManualSessionId] = useState<number | null>(null);
  const [exporting, setExporting] = useState<"csv" | "json" | null>(null);
  const [resettingRuntime, setResettingRuntime] = useState(false);
  const usageQuery = useQuery<UsageStats>({ queryKey: ["usage-stats", days], queryFn: () => usageStats(days) });
  const reportQuery = useQuery<UsageReport>({ queryKey: ["usage-report", days], queryFn: () => usageReport(days) });
  const runtimeQuery = useQuery<RuntimeStatsSnapshot>({ queryKey: ["runtime-stats"], queryFn: runtimeStats });
  const recentQuery = useQuery({ queryKey: ["sessions", "recent"], queryFn: () => listSessionsPage(RECENT_LIMIT, 0) });
  const recent = recentQuery.data?.items ?? EMPTY_RECENT;
  const selectedId = manualSessionId !== null && recent.some((session) => session.id === manualSessionId) ? manualSessionId : (recent[0]?.id ?? null);
  const selectedSession = recent.find((session) => session.id === selectedId) ?? null;
  const diagnosticsQuery = useQuery({ queryKey: ["session-diagnostics", selectedId], queryFn: () => sessionDiagnostics(selectedId as number), enabled: selectedId !== null });
  const segmentsQuery = useQuery({ queryKey: ["session-segments", selectedId, "latency"], queryFn: () => sessionSegments(selectedId as number, LATENCY_SAMPLE_LIMIT, 0), enabled: selectedId !== null });
  const usage = usageQuery.data;
  const refreshing = usageQuery.isFetching || reportQuery.isFetching || runtimeQuery.isFetching || recentQuery.isFetching;
  const handleRefresh = () => { void Promise.all([usageQuery.refetch(), reportQuery.refetch(), runtimeQuery.refetch(), recentQuery.refetch()]); };
  const handleExportUsage = async (format: "csv" | "json") => {
    if (exporting !== null) return;
    setExporting(format);
    try {
      const path = await exportUsageReport(format);
      if (path === null) toast.message(t("已取消导出用量报表")); else toast.success(t("用量报表已保存：{path}", { path }));
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("导出用量报表失败"), error: toErrorMessage(error) })); }
    finally { setExporting(null); }
  };
  const handleResetRuntime = async () => {
    if (resettingRuntime) return;
    setResettingRuntime(true);
    try {
      const snapshot = await resetRuntimeStats();
      queryClient.setQueryData(["runtime-stats"], snapshot);
      toast.success(t("运行时统计已清零"));
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("清零运行时统计失败"), error: toErrorMessage(error) })); }
    finally { setResettingRuntime(false); }
  };
  const segments = segmentsQuery.data ?? [];
  const asrSamples = segments.filter((segment) => segment.asrMs > 0);
  const translateSamples = segments.filter((segment) => segment.translateMs > 0);
  const asrAvgMs = asrSamples.length > 0 ? Math.round(asrSamples.reduce((sum, segment) => sum + segment.asrMs, 0) / asrSamples.length) : null;
  const translateAvgMs = translateSamples.length > 0 ? Math.round(translateSamples.reduce((sum, segment) => sum + segment.translateMs, 0) / translateSamples.length) : null;
  const isEmpty = usage !== undefined && usage.totalSessions === 0 && usage.totalSegments === 0 && usage.daily.length === 0;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-4">
        <div className="flex w-full max-w-[1100px] min-w-0 flex-col gap-4">
          <div className="panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-[var(--surface-2)] text-primary"><BarChart3 className="h-[15px] w-[15px]" aria-hidden="true" /></span>
              <div className="flex flex-col">
                <span id="stats-range-label" className="text-[13px] font-semibold text-ink">{t("统计范围")}</span>
                <span className="text-[11px] text-ink-faint">{t("按会话开始时间统计使用量与延迟。")}</span>
              </div>
              <div role="group" aria-labelledby="stats-range-label" className="segmented">
                {RANGE_OPTIONS.map((option) => (
                  <button key={option.days} type="button" aria-pressed={days === option.days} onClick={() => setDays(option.days)} className="segmented-item">{t(option.label)}</button>
                ))}
              </div>
            </div>
            <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing} aria-busy={refreshing}><RefreshCw className={refreshing ? "animate-spin" : undefined} aria-hidden="true" />{t("刷新")}</Button>
          </div>
          {usageQuery.isLoading ? <StatsLoading /> : usageQuery.isError && !usage ? (
            <div role="alert" className="panel w-full max-w-lg p-5">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span>
                <div className="min-w-0 space-y-1"><p className="text-[13px] font-semibold text-ink">{t("无法加载统计数据")}</p><p className="break-words text-xs leading-relaxed text-ink-muted">{toErrorMessage(usageQuery.error)}</p></div>
              </div>
              <Button className="mt-4" variant="outline" size="sm" onClick={() => void usageQuery.refetch()} disabled={usageQuery.isFetching} aria-busy={usageQuery.isFetching}><RefreshCw className={usageQuery.isFetching ? "animate-spin" : undefined} aria-hidden="true" />{t("重试")}</Button>
            </div>
          ) : isEmpty ? (
            <div className="panel flex min-h-[280px] flex-col items-center justify-center gap-3 px-6 py-10 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line-strong bg-[var(--surface-2)] text-ink-muted"><BarChart3 className="h-6 w-6" aria-hidden="true" /></span>
              <div><p className="text-sm font-semibold text-ink">{t("暂无统计数据")}</p><p className="mx-auto mt-1.5 max-w-sm text-xs leading-relaxed text-ink-muted">{t("开始翻译会话后，这里会显示使用量、延迟分布与每日趋势。")}</p></div>
            </div>
          ) : usage ? (
            <>
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <StatCard label={t("总会话")} value={usage.totalSessions} />
                <StatCard label={t("字幕段")} value={usage.totalSegments} />
                <StatCard label={t("字数")} value={usage.totalChars} />
                <StatCard label={t("平均延迟")} value={`${usage.avgLatencyMs} ms`} />
                <StatCard label={t("P95 延迟")} value={`${usage.p95LatencyMs} ms`} />
                <StatCard label={t("失败段")} value={usage.failedSegments} />
              </div>
              <section className="panel flex flex-col gap-4 p-5">
                <PanelHeading icon={BarChart3} title={t("每日使用量")} action={<span className="text-[11px] text-ink-faint">{t("总时长 {duration}", { duration: formatDuration(locale, usage.totalDurationMs / 1000) })}</span>} />
                <DailyChart daily={usage.daily} />
                <p className="text-[11px] leading-relaxed text-ink-faint">{t("柱高表示每日字幕段数，悬停或聚焦可查看当日会话、字幕段数与字数。")}</p>
              </section>
              <UsageCostSection report={reportQuery.data} loading={reportQuery.isLoading} error={reportQuery.error} fetching={reportQuery.isFetching} exporting={exporting} onRetry={() => void reportQuery.refetch()} onExport={(format) => void handleExportUsage(format)} />
              <div className="grid gap-4 lg:grid-cols-2">
                <section className="panel flex min-h-[220px] flex-col gap-4 p-5">
                  <PanelHeading icon={FileText} title={t("最近会话")} />
                  {recentQuery.isLoading ? (
                    <div role="status" className="flex items-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在读取最近会话…")}</div>
                  ) : recentQuery.isError ? (
                    <div role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] text-destructive-text"><TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /><span>{t("{prefix}：{error}", { prefix: t("读取最近会话失败"), error: toErrorMessage(recentQuery.error) })}</span><Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void recentQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
                  ) : recent.length === 0 ? (
                    <p className="text-xs text-ink-muted">{t("暂无会话记录")}</p>
                  ) : (
                    <ul aria-label={t("最近会话")} className="flex min-h-0 flex-col gap-1 overflow-y-auto">
                      {recent.map((session) => {
                        const selected = session.id === selectedId;
                        return (
                          <li key={session.id}>
                            <button type="button" onClick={() => setManualSessionId(session.id)} aria-pressed={selected} className={cn("flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60", selected ? "border-primary/30 bg-accent-soft" : "border-transparent hover:bg-[var(--surface-2)]")}>
                              <span className="min-w-0">
                                <span className="block truncate text-[12.5px] font-medium text-ink">{session.title?.trim() || formatDateTime(session.startedAt, locale)}</span>
                                <span className="block font-mono text-[10.5px] tabular-nums text-ink-faint">{formatDateTime(session.startedAt, locale)}</span>
                              </span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                {session.favorite ? <Badge variant="outline">{t("已收藏")}</Badge> : null}
                                <span className="font-mono text-[10.5px] tabular-nums text-ink-faint">{t("{count} 段", { count: session.segmentCount })}</span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
                <section className="panel flex min-h-[220px] flex-col gap-4 p-5">
                  <PanelHeading icon={Gauge} title={t("会话诊断")} action={selectedSession ? <span className="max-w-[200px] truncate text-[11px] text-ink-faint">{selectedSession.title?.trim() || formatDateTime(selectedSession.startedAt, locale)}</span> : undefined} />
                  {selectedId === null ? (
                    <p className="text-xs text-ink-muted">{t("选择一个会话查看诊断指标")}</p>
                  ) : diagnosticsQuery.isLoading ? (
                    <div role="status" className="flex items-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在读取会话诊断…")}</div>
                  ) : diagnosticsQuery.isError ? (
                    <div role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] text-destructive-text"><TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /><span>{t("{prefix}：{error}", { prefix: t("读取会话诊断失败"), error: toErrorMessage(diagnosticsQuery.error) })}</span><Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void diagnosticsQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
                  ) : diagnosticsQuery.data ? (
                    <>
                      <DiagnosticsMetrics diagnostics={diagnosticsQuery.data} asrAvgMs={asrAvgMs} translateAvgMs={translateAvgMs} />
                      <p className="flex items-center gap-1.5 text-[11px] leading-relaxed text-ink-faint"><Timer className="h-3 w-3 shrink-0" aria-hidden="true" />{t("平均识别/翻译耗时基于最近 {count} 段的计时数据。", { count: LATENCY_SAMPLE_LIMIT })}</p>
                    </>
                  ) : null}
                </section>
              </div>
              <section className="panel flex flex-col gap-4 p-5">
                <PanelHeading icon={Activity} title={t("运行时健康")} action={(
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" onClick={() => void handleResetRuntime()} disabled={resettingRuntime || !runtimeQuery.data} aria-busy={resettingRuntime}>{resettingRuntime ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}{t("清零统计")}</Button>
                    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" onClick={() => void runtimeQuery.refetch()} disabled={runtimeQuery.isFetching} aria-busy={runtimeQuery.isFetching}><RefreshCw className={cn("h-3.5 w-3.5", runtimeQuery.isFetching && "animate-spin")} aria-hidden="true" />{t("刷新")}</Button>
                  </div>
                )} />
                {runtimeQuery.isLoading ? (
                  <div role="status" className="flex items-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在读取运行时统计…")}</div>
                ) : runtimeQuery.isError ? (
                  <div role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] text-destructive-text"><TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /><span>{t("{prefix}：{error}", { prefix: t("读取运行时统计失败"), error: toErrorMessage(runtimeQuery.error) })}</span><Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void runtimeQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
                ) : runtimeQuery.data ? (
                  <RuntimeStatsGrid stats={runtimeQuery.data} />
                ) : null}
                <p className="flex items-center gap-1.5 text-[11px] leading-relaxed text-ink-faint"><Clock className="h-3 w-3 shrink-0" aria-hidden="true" />{t("运行时统计自本次启动累计；清零会同时重置已持久化的计数。")}</p>
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
