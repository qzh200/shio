import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, BarChart3, Clock, FileText, Gauge, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { runtimeStats } from "@/lib/api/app";
import { toErrorMessage } from "@/lib/api/errors";
import { listSessionsPage, sessionDiagnostics, usageStats } from "@/lib/api/history";
import { formatDateTime } from "@/lib/format";
import { formatDuration, useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { RuntimeStatsSnapshot, SessionDiagnostics, SessionSummary, UsageStats } from "@/types";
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
const EMPTY_RECENT: SessionSummary[] = [];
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
function DiagnosticsMetrics({ diagnostics }: { diagnostics: SessionDiagnostics }) {
  const { t, locale } = useI18n();
  const rows: ReadonlyArray<[string, string]> = [
    [t("字幕段"), String(diagnostics.segmentCount)],
    [t("失败段"), String(diagnostics.failedCount)],
    [t("平均延迟"), `${diagnostics.avgLatencyMs} ms`],
    [t("P50 延迟"), `${diagnostics.p50LatencyMs} ms`],
    [t("P95 延迟"), `${diagnostics.p95LatencyMs} ms`],
    [t("最大延迟"), `${diagnostics.maxLatencyMs} ms`],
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
  if (daily.length === 0) return <div className="panel-inset flex h-44 items-center justify-center text-xs text-ink-muted">{t("暂无每日数据")}</div>;
  const maxSegments = Math.max(...daily.map((day) => day.segments), 0);
  const labelStep = Math.ceil(daily.length / 10);
  return (
    <div className="panel-inset h-48 overflow-x-auto px-3 py-3">
      <div className="flex h-full min-w-full items-stretch gap-1">
        {daily.map((day, index) => {
          const percent = maxSegments > 0 ? Math.max(3, (day.segments / maxSegments) * 100) : 0;
          const showLabel = daily.length <= 16 || index === 0 || index === daily.length - 1 || index % labelStep === 0;
          return (
            <div key={day.date} title={t("{date}：{sessions} 个会话，{segments} 段字幕", { date: day.date, sessions: day.sessions, segments: day.segments })} className="flex h-full min-w-[10px] flex-1 flex-col items-center gap-1">
              <div className="flex w-full flex-1 items-end"><div aria-hidden="true" className="w-full rounded-t-sm bg-gradient-to-t from-primary/45 to-primary transition-[height] duration-300" style={{ height: `${percent}%` }} /></div>
              <span className={cn("whitespace-nowrap font-mono text-[9px] tabular-nums text-ink-faint", !showLabel && "invisible")}>{day.date.slice(5)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
/** 使用统计：时间范围、汇总指标、每日柱状图、最近会话诊断与运行时指标。 */
export function StatsPage() {
  const { t, locale } = useI18n();
  const [days, setDays] = useState(30);
  const [manualSessionId, setManualSessionId] = useState<number | null>(null);
  const usageQuery = useQuery<UsageStats>({ queryKey: ["usage-stats", days], queryFn: () => usageStats(days) });
  const runtimeQuery = useQuery<RuntimeStatsSnapshot>({ queryKey: ["runtime-stats"], queryFn: runtimeStats });
  const recentQuery = useQuery({ queryKey: ["sessions", "recent"], queryFn: () => listSessionsPage(RECENT_LIMIT, 0) });
  const recent = recentQuery.data?.items ?? EMPTY_RECENT;
  const selectedId = manualSessionId !== null && recent.some((session) => session.id === manualSessionId) ? manualSessionId : (recent[0]?.id ?? null);
  const selectedSession = recent.find((session) => session.id === selectedId) ?? null;
  const diagnosticsQuery = useQuery({ queryKey: ["session-diagnostics", selectedId], queryFn: () => sessionDiagnostics(selectedId as number), enabled: selectedId !== null });
  const usage = usageQuery.data;
  const refreshing = usageQuery.isFetching || runtimeQuery.isFetching || recentQuery.isFetching;
  const handleRefresh = () => { void Promise.all([usageQuery.refetch(), runtimeQuery.refetch(), recentQuery.refetch()]); };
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
                <p className="text-[11px] leading-relaxed text-ink-faint">{t("柱高表示每日字幕段数，悬停可查看当日会话与字幕段数。")}</p>
              </section>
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
                    <DiagnosticsMetrics diagnostics={diagnosticsQuery.data} />
                  ) : null}
                </section>
              </div>
              <section className="panel flex flex-col gap-4 p-5">
                <PanelHeading icon={Activity} title={t("运行时统计")} action={<Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" onClick={() => void runtimeQuery.refetch()} disabled={runtimeQuery.isFetching} aria-busy={runtimeQuery.isFetching}><RefreshCw className={cn("h-3.5 w-3.5", runtimeQuery.isFetching && "animate-spin")} aria-hidden="true" />{t("刷新")}</Button>} />
                {runtimeQuery.isLoading ? (
                  <div role="status" className="flex items-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在读取运行时统计…")}</div>
                ) : runtimeQuery.isError ? (
                  <div role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] text-destructive-text"><TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /><span>{t("{prefix}：{error}", { prefix: t("读取运行时统计失败"), error: toErrorMessage(runtimeQuery.error) })}</span><Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void runtimeQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
                ) : runtimeQuery.data ? (
                  <RuntimeStatsGrid stats={runtimeQuery.data} />
                ) : null}
                <p className="flex items-center gap-1.5 text-[11px] leading-relaxed text-ink-faint"><Clock className="h-3 w-3 shrink-0" aria-hidden="true" />{t("运行时统计自本次启动累计，重启应用后清零。")}</p>
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
