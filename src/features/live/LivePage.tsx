import { useEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Activity, ArrowDown, AudioLines, Captions, ChevronLeft, ChevronRight, FileAudio, History, Info, LoaderCircle, Lock, Pause, Play, RefreshCw, Search, Square, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { getSettings } from "@/lib/api/settings";
import { copyToClipboard, formatSegmentForCopy } from "@/lib/clipboard";
import { formatClock, formatElapsed } from "@/lib/format";
import { AUDIO_SOURCE_OPTIONS, PHASE_ICONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { localizeReadiness } from "@/lib/i18n-parts/live-extras";
import type { SettingsSectionId } from "@/lib/navigation";
import { ACTIVE_PHASES, PHASE_META, sessionPhase } from "@/lib/pipeline-status";
import { ASR_LABELS, TRANSLATION_LABELS } from "@/lib/providers";
import { cn } from "@/lib/utils";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "@/features/settings/useSettings";
import type { AudioSettings, AudioSourceKind, EngineReadiness, InterimSubtitle, LiveSessionConfig, LiveSessionOptions, PipelineErrorPayload, PipelineState, Settings, SubtitleSegment } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AudioDeviceSelect, AudioProcessMultiSelect } from "@/components/settings/AudioSourceFields";
import { TranscriptItem } from "@/components/transcript/TranscriptItem";
import { MAX_SUBTITLES, usePipeline, type MediaImportTaskState, type SubtitleGap } from "./usePipeline";
import { LiveSessionControls } from "./LiveSessionControls";
export interface LivePageProps { onOpenSettings?: (section?: SettingsSectionId) => void; onOpenHistory?: () => void }
type PipelinePending = "start" | "stop" | "pause" | "resume" | null;
const errorSettingsSection = (phase: string): SettingsSectionId | undefined => (phase === "识别" ? "asr" : phase === "翻译" ? "translation" : undefined);
const readinessSettingsSection = (readiness: EngineReadiness | undefined): SettingsSectionId | undefined => (!readiness ? undefined : !readiness.asr.ready ? "asr" : !readiness.translation.ready ? "translation" : undefined);
const BANNER_CLASS = { open: "flex shrink-0 flex-wrap items-center gap-3 rounded-xl border border-primary/25 bg-accent-soft/40 px-4 py-3", warning: "flex shrink-0 items-start gap-3 rounded-xl border border-warning/25 bg-warning/[0.07] px-4 py-3", error: "flex shrink-0 items-start gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-4 py-3", summary: "flex shrink-0 flex-wrap items-center gap-3 rounded-xl border border-line bg-[var(--surface-2)] px-4 py-3" } as const;
const BANNER_ICON = { primary: "bg-accent-soft text-primary", warning: "bg-warning/12 text-warning-text", error: "bg-destructive/12 text-destructive-text" } as const;
const Banner = ({ kind, testId, role, children }: { kind: keyof typeof BANNER_CLASS; testId?: string; role?: "alert"; children: ReactNode }) => <div data-testid={testId} role={role} className={BANNER_CLASS[kind]}>{children}</div>;
const BannerIcon = ({ tone, children }: { tone: keyof typeof BANNER_ICON; children: ReactNode }) => <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", BANNER_ICON[tone])}>{children}</span>;
/** 会话统计三宫格：大号等宽数字，单位弱化。 */
function SessionStats({ segmentCount, averageLatency, elapsedSec, className }: { segmentCount: number; averageLatency: number | null; elapsedSec: number; className?: string }) {
  const { t } = useI18n();
  const stats: Array<{ id: string; label: string; value: ReactNode }> = [{ id: "stat-segments", label: t("字幕段数"), value: segmentCount }, { id: "stat-latency", label: t("平均延迟"), value: averageLatency === null ? "—" : `${averageLatency} ms` }, { id: "stat-duration", label: t("会话时长"), value: formatElapsed(elapsedSec) }];
  return <div className={cn("min-w-0", className)}><dl className="flex flex-wrap items-baseline gap-x-4 gap-y-1">{stats.map((stat) => <div key={stat.id} data-testid={stat.id} className="flex items-baseline gap-1.5 whitespace-nowrap"><dt className="text-[11px] font-medium text-ink-muted">{stat.label}</dt><dd className="font-mono text-[15px] font-semibold leading-5 text-ink">{stat.value}</dd></div>)}</dl></div>;
}
/** 输入电平：真实 RMS 驱动的水平电平条，叠加一次语音检测阈值刻度。 */
function LevelMeter({ level, active = false, threshold, className }: { level: number; active?: boolean; threshold?: number; className?: string }) {
  const { t } = useI18n();
  const safeLevel = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0, percent = Math.round(safeLevel * 100);
  const thresholdRatio = threshold !== undefined && Number.isFinite(threshold) ? Math.min(1, Math.max(0, threshold)) : null;
  const percentLabel = t("当前 {percent}%", { percent });
  const title = thresholdRatio !== null ? `${percentLabel} · ${t("阈值 {threshold}", { threshold: thresholdRatio })}` : percentLabel;
  return <div className={cn("flex min-w-0 flex-col gap-2", className)}><div className="flex items-center justify-between gap-2"><span className="flex items-center gap-1.5 text-[11px] font-medium text-ink-muted"><Activity className="h-3.5 w-3.5 text-ink-faint" aria-hidden="true" />{t("输入电平")}</span><span className="font-mono text-[11px] tabular-nums text-ink-faint">{percentLabel}</span></div><div role="meter" aria-label={t("音频电平")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={percentLabel} title={title} className="relative h-3 overflow-hidden rounded-full border border-line bg-[var(--surface-2)]"><div aria-hidden="true" className={cn("h-full rounded-full transition-[width] duration-100 ease-out", active ? "bg-primary/80" : "bg-[var(--border-strong)]")} style={{ width: `${percent}%` }} />{thresholdRatio !== null ? <span data-testid="vad-threshold-line" aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-10 w-px bg-warning" style={{ left: `${thresholdRatio * 100}%` }} /> : null}</div></div>;
}
interface SourceControlProps { audio?: AudioSettings; disabled: boolean; disabledHint?: string; settingsError?: boolean; onRetrySettings: () => void; onSourceChange: (source: AudioSourceKind) => void; onDeviceChange: (deviceId: string | null) => void; onMicDeviceChange: (deviceId: string | null) => void; onProcessChange: (processNames: string[]) => void; onExcludeProcessChange: (processNames: string[]) => void; className?: string; }
/** 音频来源分段开关 + 对应设备/应用选择 + 运行中提示。 */
function SourceControl({ audio, disabled, disabledHint, settingsError = false, onRetrySettings, onSourceChange, onDeviceChange, onMicDeviceChange, onProcessChange, onExcludeProcessChange, className }: SourceControlProps) {
  const { t } = useI18n();
  return <div className={cn("flex min-w-0 flex-wrap items-center gap-2", className)}><div role="group" aria-label={t("音频来源")} className="segmented max-w-full flex-wrap">{AUDIO_SOURCE_OPTIONS.map(({ value, label, icon: Icon }) => <button key={value} type="button" aria-pressed={audio?.source === value} disabled={disabled || !audio} onClick={() => onSourceChange(value)} className="segmented-item"><Icon className="h-3.5 w-3.5" aria-hidden="true" />{t(label)}</button>)}</div>{!audio ? (settingsError ? <div data-testid="settings-error" className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text"><span>{t("设置加载失败")}</span><Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={onRetrySettings}><RefreshCw className="h-3 w-3" aria-hidden="true" />{t("重试")}</Button></div> : <span className="text-[11.5px] text-ink-muted">{t("加载设置…")}</span>) : audio.source === "mix" ? <><AudioDeviceSelect inline id="live-audio-device" label={t("系统声音设备")} kind="loopback" value={audio.deviceId} disabled={disabled} onChange={onDeviceChange} /><AudioDeviceSelect inline id="live-audio-mic-device" label={t("麦克风设备")} kind="microphone" value={audio.micDeviceId} disabled={disabled} onChange={onMicDeviceChange} /></> : audio.source === "process" ? <AudioProcessMultiSelect id="live-audio-process" label={t("目标应用")} value={audio.processNames} exclude={audio.excludeProcesses} disabled={disabled} compact onChange={onProcessChange} onExcludeChange={onExcludeProcessChange} /> : <AudioDeviceSelect inline id="live-audio-device" label={t("输入设备")} kind={audio.source === "microphone" ? "microphone" : "loopback"} value={audio.deviceId} disabled={disabled} onChange={onDeviceChange} />}{disabledHint ? <span className="truncate text-[11px] text-ink-muted">{disabledHint}</span> : null}</div>;
}
const TipBadge = ({ testId, tone, icon, label, tip }: { testId: string; tone: "line" | "warning"; icon: ReactNode; label: string; tip: string }) => <Tooltip><TooltipTrigger asChild><span data-testid={testId} tabIndex={0} className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", tone === "warning" ? "border-warning/30 bg-warning/10 text-warning-text" : "border-line-strong bg-[var(--surface-2)] text-ink-muted")}>{icon}{label}</span></TooltipTrigger><TooltipContent side="bottom" className="max-w-[280px]">{tip}</TooltipContent></Tooltip>;
/** 识别完成、翻译返回前的临时字幕行：原文 + 脉动的「翻译中…」占位。 */
function InterimItem({ interim }: { interim: InterimSubtitle }) {
  const { t } = useI18n();
  return <li data-testid={`interim-line-${interim.interimId}`} className="grid grid-cols-[54px_minmax(0,1fr)] gap-4 px-5 py-4 transition-colors sm:grid-cols-[62px_minmax(0,1fr)]"><div className="flex flex-col gap-1 pt-0.5 font-mono text-[11px] leading-4 tabular-nums text-ink-faint"><span>{formatClock(interim.tsMs)}</span></div><div className="min-w-0 space-y-1.5"><div className="flex flex-wrap items-center gap-2">{interim.detectedLang ? <span className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] leading-4 text-ink-muted">{interim.detectedLang.toUpperCase()}</span> : null}{interim.translated ? <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[10.5px] leading-4 text-primary">{t("部分译文")}</span> : <span className="motion-safe:animate-pulse rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] leading-4 text-primary">{t("翻译中…")}</span>}</div><p className="text-[13px] leading-relaxed text-ink-muted">{interim.original}</p>{interim.translated ? <p data-testid={`interim-translation-${interim.interimId}`} className="text-[13px] leading-relaxed text-ink">{interim.translated}</p> : null}</div></li>;
}
function EmptyFeed({ running, transcriptionOnly }: { running: boolean; transcriptionOnly: boolean }) {
  const { t } = useI18n();
  return <div className="relative flex min-h-full flex-col items-center justify-center gap-2.5 px-6 text-center"><div aria-hidden="true" className="grid-noise pointer-events-none absolute inset-0 opacity-50" /><div className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-line-strong bg-[var(--surface-2)] shadow-panel">{running ? <span aria-hidden="true" className="absolute inset-0 rounded-2xl border border-primary/40 motion-safe:animate-tide-ring" /> : null}<AudioLines className={cn("h-6 w-6", running ? "text-primary" : "text-ink-faint")} aria-hidden="true" /></div><div className="relative"><p className="text-sm font-semibold text-ink">{t("等待音频")}</p>{running ? null : <p className="mx-auto mt-1.5 max-w-[360px] text-balance text-xs leading-relaxed text-ink-muted">{transcriptionOnly ? t("选择音频来源并点击「开始会话」，识别结果会实时出现在这里。") : t("选择音频来源并点击「开始会话」，识别与译文会实时出现在这里。")}</p>}</div></div>;
}
function SubtitleFeed({ subtitles, gaps, interims, running, transcriptionOnly = false, segmentCount, privacyMode = false, privateImports = false, status, onRetry, retryingIds, onCopy, onOpenHistory, mediaTasks = [], importingMedia = false, importDisabled = false, onImportMedia, onCancelImport, onExportMediaTask, onDeleteMediaTask, onDismissMediaTask, className }: { subtitles: SubtitleSegment[]; gaps: SubtitleGap[]; interims: InterimSubtitle[]; running: boolean; transcriptionOnly?: boolean; segmentCount: number; privacyMode?: boolean; privateImports?: boolean; status?: ReactNode; onRetry?: (segmentId: number) => void; retryingIds?: ReadonlySet<number>; onCopy?: (segment: SubtitleSegment) => void; onOpenHistory?: () => void; mediaTasks?: ReadonlyArray<MediaImportTaskState>; importingMedia?: boolean; importDisabled?: boolean; onImportMedia?: () => void; onCancelImport?: (taskId: string) => void; onExportMediaTask?: (sessionId: number) => void; onDeleteMediaTask?: (taskId: string, sessionId: number) => void; onDismissMediaTask?: (taskId: string) => void; className?: string }) {
  const { t } = useI18n(), actionButton = "h-6 px-2 text-[11px]";
  const scrollRef = useRef<HTMLDivElement>(null), searchInputRef = useRef<HTMLInputElement>(null), lastSearchNeedleRef = useRef("");
  const [stickToBottom, setStickToBottom] = useState(true), [searchOpen, setSearchOpen] = useState(false), [query, setQuery] = useState(""), [matchIndex, setMatchIndex] = useState(0);
  const rows = useMemo(() => {
    if (gaps.length === 0) return subtitles;
    const first = Math.max(0, segmentCount - subtitles.length), rows: (SubtitleSegment | SubtitleGap)[] = [];
    let index = 0;
    for (const gap of gaps) {
      if (gap.ordinal < first) continue;
      while (index < subtitles.length && first + index < gap.ordinal) rows.push(subtitles[index++]);
      rows.push(gap);
    }
    while (index < subtitles.length) rows.push(subtitles[index++]);
    return rows;
  }, [subtitles, gaps, segmentCount]);
  const isEmpty = rows.length === 0 && interims.length === 0;
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({ count: rows.length, getScrollElement: () => scrollRef.current, getItemKey: (index) => {
    const row = rows[index];
    return "kind" in row ? `${row.ordinal}-${row.kind}-${row.at}-${index}` : `${row.sessionId}-${row.id}`;
  }, estimateSize: (index) => "kind" in rows[index] ? 42 : 84, overscan: 6 });
  const virtualItems = virtualizer.getVirtualItems(), totalSize = virtualizer.getTotalSize(), needle = query.trim().toLowerCase(), searching = searchOpen && needle.length > 0;
  const matches = useMemo(() => { if (!needle) return []; const indices: number[] = []; rows.forEach((segment, index) => { if (!("kind" in segment) && [segment.original, segment.translated ?? "", segment.translatedSecondary ?? "", ...segment.translatedExtra].some((text) => text.toLowerCase().includes(needle))) indices.push(index); }); return indices; }, [rows, needle]);
  const closeSearch = () => { setSearchOpen(false); setQuery(""); setMatchIndex(0); };
  const jumpToMatch = (index: number) => { if (matches.length === 0) return; const next = ((index % matches.length) + matches.length) % matches.length; setMatchIndex(next); virtualizer.scrollToIndex(matches[next], { align: "center" }); };
  const currentMatchIndex = matches.length > 0 ? Math.min(matchIndex, matches.length - 1) : 0;
  useEffect(() => { if (!searchOpen) return; searchInputRef.current?.focus(); const handleEscape = (event: KeyboardEvent) => { if (event.key !== "Escape") return; event.preventDefault(); setSearchOpen(false); setQuery(""); setMatchIndex(0); }; window.addEventListener("keydown", handleEscape); return () => window.removeEventListener("keydown", handleEscape); }, [searchOpen]);
  useEffect(() => { const handleKeyDown = (event: KeyboardEvent) => { if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "f") return; const target = event.target as HTMLElement | null; if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return; event.preventDefault(); setSearchOpen(true); searchInputRef.current?.focus(); }; window.addEventListener("keydown", handleKeyDown); return () => window.removeEventListener("keydown", handleKeyDown); }, []);
  useEffect(() => { if (!searchOpen || needle === lastSearchNeedleRef.current) return; lastSearchNeedleRef.current = needle; setMatchIndex(0); if (needle && matches.length > 0) virtualizer.scrollToIndex(matches[0], { align: "center" }); }, [needle, matches, searchOpen, virtualizer]);
  useEffect(() => { if (isEmpty) setStickToBottom(true); }, [isEmpty]);
  useEffect(() => { const el = scrollRef.current; if (!el) return; if (isEmpty) { el.scrollTop = 0; return; } if (!stickToBottom || searching) return; el.scrollTop = el.scrollHeight; }, [isEmpty, rows, interims, stickToBottom, searching, totalSize]);
  const handleScroll = (event: UIEvent<HTMLDivElement>) => setStickToBottom(event.currentTarget.scrollHeight - event.currentTarget.scrollTop - event.currentTarget.clientHeight < 24);
  const handleJumpToLatest = () => { setStickToBottom(true); const el = scrollRef.current; if (el) el.scrollTop = el.scrollHeight; if (rows.length > 0) virtualizer.scrollToIndex(rows.length - 1, { align: "end" }); };
  return (
    <section className={cn("panel flex min-h-40 min-w-0 flex-1 flex-col overflow-hidden", className)}>
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line px-4"><div className="flex items-center gap-2.5"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent-soft text-primary"><Captions className="h-3.5 w-3.5" aria-hidden="true" /></span><h2 className="text-[13px] font-semibold text-ink">{t("实时字幕")}</h2><span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-faint">{t("{count} 条", { count: subtitles.length })}</span></div><div className="flex items-center gap-1.5">{onImportMedia ? <Button variant="outline" size="sm" className="h-8 gap-1.5" data-testid="import-media-button" disabled={importDisabled || importingMedia} aria-busy={importingMedia} onClick={onImportMedia}>{importingMedia ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <FileAudio className="h-3.5 w-3.5" aria-hidden="true" />}{t("导入音视频")}</Button> : null}<Button variant="ghost" size="icon-sm" aria-label={t("搜索字幕")} title={t("搜索字幕")} aria-expanded={searchOpen} onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}><Search aria-hidden="true" /></Button></div></header>
      {status}
      {privateImports ? <p className="flex shrink-0 items-start gap-1.5 border-b border-line px-4 py-1.5 text-[11px] leading-relaxed text-ink-muted"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("隐私模式：导入为临时会话，不写入历史，完成后可导出后删除。")}</p> : null}
      {mediaTasks.length > 0 ? <ul data-testid="media-import-tasks" aria-label={t("媒体导入任务")} className="flex shrink-0 flex-col gap-1.5 border-b border-line bg-[var(--surface-2)] px-4 py-2">{mediaTasks.map(({ task, progress, error, ephemeral }) => {
        const total = progress?.total ?? 0, done = progress?.done ?? 0, percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : progress?.stage === "decode" ? 15 : 0;
        const stageLabel = error ?? (progress?.stage === "decode" ? t("正在解码…") : progress?.stage === "recognize" ? t("正在识别 {done}/{total}", { done, total }) : progress?.stage === "translate" ? t("正在翻译 {done}/{total}", { done, total }) : progress?.stage === "done" ? t("已完成") : t("等待开始…"));
        return <li key={task.taskId} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-[var(--surface-1)] px-3 py-2 text-[11.5px] text-ink-muted"><FileAudio className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden="true" /><span className="min-w-0 flex-1 truncate text-ink">{task.fileName}</span><span className={cn("tabular-nums", error && "text-destructive-text")}>{stageLabel}</span><span role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t("导入进度：{name}", { name: task.fileName })} className="h-1.5 w-24 overflow-hidden rounded-full bg-[var(--border-strong)]"><span className="block h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${percent}%` }} /></span>{error ? <Button variant="ghost" size="sm" className={actionButton} onClick={() => onDismissMediaTask?.(task.taskId)}>{t("删除")}</Button> : progress?.finished && progress.stage === "done" && ephemeral ? <><Button variant="outline" size="sm" className={actionButton} onClick={() => onExportMediaTask?.(task.sessionId)}>{t("导出字幕")}</Button><Button variant="ghost" size="sm" className={actionButton} onClick={() => onDeleteMediaTask?.(task.taskId, task.sessionId)}>{t("删除临时会话")}</Button></> : progress && !progress.finished ? <Button variant="ghost" size="sm" className={actionButton} onClick={() => onCancelImport?.(task.taskId)}>{t("取消")}</Button> : null}</li>;
      })}</ul> : null}
      {searchOpen ? <div data-testid="subtitle-search" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-[var(--surface-2)] px-4 py-2"><div className="relative min-w-[160px] flex-1"><Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" aria-hidden="true" /><input ref={searchInputRef} type="search" value={query} onChange={(event) => { setQuery(event.target.value); setMatchIndex(0); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); jumpToMatch(event.shiftKey ? currentMatchIndex - 1 : currentMatchIndex + 1); } else if (event.key === "Escape") { event.preventDefault(); closeSearch(); } }} aria-label={t("搜索关键字")} placeholder={t("输入关键字…")} className="h-8 w-full rounded-lg border border-line bg-[var(--surface-1)] pl-8 pr-3 text-[12.5px] text-ink placeholder:text-ink-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70" /></div><span data-testid="subtitle-search-count" className="min-w-[52px] text-center font-mono text-[11.5px] tabular-nums text-ink-muted">{needle ? (matches.length === 0 ? t("无匹配") : `${currentMatchIndex + 1}/${matches.length}`) : "—"}</span><Button variant="outline" size="icon-sm" aria-label={t("上一个匹配")} title={t("上一个匹配")} disabled={matches.length === 0} onClick={() => jumpToMatch(currentMatchIndex - 1)}><ChevronLeft aria-hidden="true" /></Button><Button variant="outline" size="icon-sm" aria-label={t("下一个匹配")} title={t("下一个匹配")} disabled={matches.length === 0} onClick={() => jumpToMatch(currentMatchIndex + 1)}><ChevronRight aria-hidden="true" /></Button><Button variant="ghost" size="icon-sm" aria-label={t("关闭搜索")} title={t("关闭搜索")} onClick={closeSearch}><X aria-hidden="true" /></Button></div> : null}
      {segmentCount !== undefined && segmentCount > subtitles.length ? <div data-testid="truncation-notice" className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-[var(--surface-2)] px-4 py-2 text-[11.5px] text-ink-muted"><span>{privacyMode ? t("仅显示最近 {count} 条字幕，超出部分不会保存在任何位置", { count: MAX_SUBTITLES }) : t("仅显示最近 {count} 条字幕，完整记录已保存到历史记录", { count: MAX_SUBTITLES })}</span>{!privacyMode && onOpenHistory ? <Button variant="outline" size="sm" className="shrink-0" onClick={onOpenHistory}>{t("查看历史记录")}</Button> : null}</div> : null}
      <div className="relative min-h-0 flex-1">
        <div ref={scrollRef} role="log" aria-label={t("字幕流")} aria-live="polite" aria-relevant="additions" onScroll={handleScroll} className="h-full overflow-y-auto">
          {isEmpty ? <EmptyFeed running={running} transcriptionOnly={transcriptionOnly} /> : <><div className="relative w-full divide-y divide-line" style={{ height: `${totalSize}px` }}>{virtualItems.map((item) => {
            const row = rows[item.index], previous = rows[item.index - 1], style = { position: "absolute", top: item.start, left: 0, width: "100%" } as const;
            if ("kind" in row) return <div key={item.key} ref={virtualizer.measureElement} data-index={item.index} style={style} className="flex items-center gap-2 border-y border-warning/25 px-4 py-2 text-xs text-warning-text"><TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><time>{formatClock(row.at)}</time>{row.kind === "reconnect" ? t("音源中断，此处可能缺少字幕") : t("处理过载，此处跳过 {count} 段", { count: row.count })}</div>;
            return <TranscriptItem key={item.key} segment={row} virtualized hideSkippedBadge={transcriptionOnly} showLang={!previous || "kind" in previous || row.detectedLang !== previous.detectedLang} measureRef={virtualizer.measureElement} virtualIndex={item.index} highlightQuery={searching ? query.trim() : undefined} style={style} onCopy={onCopy ? () => onCopy(row) : undefined} onRetry={onRetry ? () => onRetry(row.id) : undefined} retrying={retryingIds?.has(row.id) ?? false} />;
          })}</div>{interims.length > 0 ? <ul role="list" className="divide-y divide-line border-t border-line">{interims.map((interim) => <InterimItem key={`interim-${interim.sessionId}-${interim.interimId}`} interim={interim} />)}</ul> : null}</>}
        </div>
        {!stickToBottom && !isEmpty ? <button type="button" aria-label={t("回到最新")} onClick={handleJumpToLatest} className="absolute bottom-4 right-5 z-10 inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-[var(--surface-1)] px-3 py-1.5 text-[11.5px] font-medium text-ink shadow-panel transition-colors hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />{t("回到最新")}</button> : null}
      </div>
    </section>
  );
}
interface SessionDeckProps {
  state: PipelineState; hasError: boolean; running: boolean; level: number; segmentCount: number; averageLatency: number | null; elapsedSec: number; droppedSegments: number; settings?: Settings; audio?: AudioSettings; settingsError: boolean; onRetrySettings: () => void; disabledHint?: string; pending: PipelinePending; buttonLabel: string;
  onSourceChange: (source: AudioSourceKind) => void; onDeviceChange: (deviceId: string | null) => void; onMicDeviceChange: (deviceId: string | null) => void; onProcessChange: (processNames: string[]) => void; onExcludeProcessChange: (processNames: string[]) => void; onToggle: () => void; onPause: () => void; onResume: () => void;
  transcriptionOnly: boolean; onOpenSettings?: (section?: SettingsSectionId) => void; children?: ReactNode;
}
/** 实时页核心控制台：相位环、引擎链路、音频输入、主操作与会话统计。 */
function SessionDeck({ state, hasError, running, level, segmentCount, averageLatency, elapsedSec, droppedSegments, settings, audio, settingsError, onRetrySettings, disabledHint, pending, buttonLabel, onSourceChange, onDeviceChange, onMicDeviceChange, onProcessChange, onExcludeProcessChange, onToggle, onPause, onResume, transcriptionOnly, onOpenSettings, children }: SessionDeckProps) {
  const { t } = useI18n();
  const phase = sessionPhase(state.phase), meta = PHASE_META[phase], PhaseIcon = PHASE_ICONS[phase];
  const active = running && ACTIVE_PHASES[state.phase], paused = running && state.phase === "paused", controlsLocked = pending !== null || settings === undefined;
  const effective = running ? state.effective : null;
  const asr = effective?.asrProvider ?? settings?.asr.provider;
  const translator = effective?.translationProvider ?? settings?.translation.provider;
  const chain = asr ? `${t(ASR_LABELS[asr])}${!transcriptionOnly && translator ? ` → ${t(TRANSLATION_LABELS[translator])}` : ""}` : t("正在读取引擎配置…");
  const busy = pending === "pause" || pending === "resume";
  return (
    <section aria-label={t("会话控制")} className="panel relative shrink-0 overflow-hidden p-3.5 md:p-4">
      <div aria-hidden="true" className={cn("pointer-events-none absolute -left-20 -top-28 h-64 w-64 rounded-full bg-[var(--accent-soft-strong)] blur-3xl transition-opacity duration-500", running ? "opacity-60 dark:opacity-100" : "opacity-0")} />
      <div className="relative flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="relative flex h-11 w-11 shrink-0 items-center justify-center">{active ? <span aria-hidden="true" className="absolute inset-0 rounded-full border border-primary/50 motion-safe:animate-tide-ring" /> : null}<span className="relative flex h-11 w-11 items-center justify-center rounded-full border border-line-strong bg-[var(--surface-2)]"><PhaseIcon className={cn("h-5 w-5", running ? "text-primary" : "text-ink-faint", phase === "reconnecting" && "motion-safe:animate-spin")} aria-hidden="true" /></span><span aria-hidden="true" className={cn("absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-[var(--surface-1)]", meta.dot)} /></span>
            <div className="min-w-0"><span role="status" aria-live="polite" className="flex items-center gap-2 text-[15px] font-semibold leading-5 text-ink">{t(meta.label)}{hasError && state.phase !== "error" ? <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-destructive" /> : null}</span><div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-muted"><span className="truncate">{chain}</span>{transcriptionOnly ? <><span aria-hidden="true">·</span><Tooltip><TooltipTrigger asChild><span data-testid="transcription-only-badge" tabIndex={0} className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted"><Captions className="h-3 w-3" aria-hidden="true" />{t("仅识别")}</span></TooltipTrigger><TooltipContent side="bottom" className="max-w-[280px]">{t("原文不发送给翻译服务")}</TooltipContent></Tooltip>{onOpenSettings && !settings?.translation.enabled ? <button type="button" onClick={() => onOpenSettings("translation")} className="text-[11px] font-medium text-primary-text underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">{t("开启翻译")}</button> : null}</> : null}</div></div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {running ? <Button size="lg" className="min-w-[108px] rounded-full" variant="default" onClick={paused ? onResume : onPause} disabled={controlsLocked} aria-busy={busy}>{busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : paused ? <Play className="h-3 w-3 fill-current" aria-hidden="true" /> : <Pause className="h-3 w-3 fill-current" aria-hidden="true" />}{paused ? t("继续") : t("暂停")}</Button> : null}
            <Button size="lg" className={cn("min-w-[118px] shrink-0 rounded-full", running && "hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive-text")} variant={running ? "outline" : "default"} onClick={onToggle} disabled={controlsLocked} aria-busy={pending === "start" || pending === "stop"}>{pending === "start" || pending === "stop" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : running ? <Square className="h-3 w-3 fill-current" aria-hidden="true" /> : <Play className="h-3 w-3 fill-current" aria-hidden="true" />}{buttonLabel}</Button>
          </div>
        </div>
        {droppedSegments > 0 ? <div className="flex flex-wrap items-center gap-2"><TipBadge testId="dropped-segments-badge" tone="warning" icon={<TriangleAlert className="h-3 w-3" aria-hidden="true" />} label={t("已跳过 {count} 段", { count: droppedSegments })} tip={t("音频处理过载，部分片段因来不及识别而被跳过；可关闭占用资源的程序或更换更轻量的识别模型。")} /></div> : null}
        <div className="flex flex-wrap items-center gap-2"><span className="mr-1 text-[11px] font-medium text-ink-muted">{t("音频输入")}</span><SourceControl audio={audio} disabled={controlsLocked} disabledHint={disabledHint} settingsError={settingsError} onRetrySettings={onRetrySettings} onSourceChange={onSourceChange} onDeviceChange={onDeviceChange} onMicDeviceChange={onMicDeviceChange} onProcessChange={onProcessChange} onExcludeProcessChange={onExcludeProcessChange} /></div>
        <div className="flex flex-col gap-2.5 border-t border-line pt-3 sm:flex-row sm:items-end"><SessionStats segmentCount={segmentCount} averageLatency={averageLatency} elapsedSec={elapsedSec} className="min-w-0 flex-1" /><LevelMeter level={level} active={active} threshold={audio?.threshold} className="w-full sm:w-[240px] sm:shrink-0" /></div>
        {children}
      </div>
    </section>
  );
}
function sessionDefaults(settings: Settings, options?: LiveSessionOptions): LiveSessionConfig {
  const translation = options?.translationEnabled ?? settings.translation.enabled;
  const saveHistory = settings.history.enabled && options?.saveHistory !== false;
  return {
    asrProvider: settings.asr.provider,
    ...(translation ? { translationProvider: settings.translation.provider } : {}),
    fallbackProviders: translation ? settings.translation.fallbackProviders : [],
    targetLanguage: options?.targetLanguage ?? settings.translation.targetLanguage,
    saveHistory,
    keepAudio: saveHistory && settings.history.keepAudio,
  };
}

export function LivePage({ onOpenSettings, onOpenHistory }: LivePageProps = {}) {
  const { t } = useI18n();
  const { state, subtitles, interims, level, error, segmentCount, averageLatency, elapsedSec, summary, droppedSegments, openSession, mediaTasks, importingMedia, gaps, start, stop, pause, resume, resumeLastSession, dismissOpenSession, retrySegment, retryFailed, exportLast, clearError, dismissSummary, importMedia, cancelImport, exportMediaTask, deleteMediaTask, dismissMediaTask } = usePipeline();
  const patchSettings = usePatchSettings();
  const [pending, setPending] = useState<PipelinePending>(null), [saving, setSaving] = useState(false), [pendingSwitch, setPendingSwitch] = useState<Partial<AudioSettings> | null>(null);
  const [retryingIds, setRetryingIds] = useState<ReadonlySet<number>>(() => new Set()), [dismissing, setDismissing] = useState(false);
  const [options, setOptions] = useState<LiveSessionOptions | undefined>(), [retryingFailed, setRetryingFailed] = useState(false), [exporting, setExporting] = useState(false);
  const dropToastSessionRef = useRef<number | null | undefined>(undefined);
  const settingsQuery = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: getSettings });
  const settings = settingsQuery.data, running = state.running;
  const draft = settings ? sessionDefaults(settings, options) : undefined;
  const effective = state.effective;
  const liveConfig = running ? effective ?? draft : draft;
  const engineDraft = settings && draft && (options?.translationEnabled !== undefined || options?.targetLanguage !== undefined)
    ? { ...settings, translation: { ...settings.translation, enabled: draft.translationProvider !== undefined, targetLanguage: draft.targetLanguage } } : undefined;
  const readinessQuery = useQuery({ queryKey: engineDraft ? ["engine-readiness", engineDraft.translation.enabled, engineDraft.translation.targetLanguage] : ["engine-readiness"], queryFn: () => engineReadiness(engineDraft), enabled: settings !== undefined && !running });
  const readinessIssues = !running && draft ? (readinessQuery.data?.issues ?? []).filter((issue) => draft.translationProvider !== undefined || issue.section !== "translation") : [];
  const activeError: PipelineErrorPayload | null = error ?? (state.error ? { phase: "", message: state.error } : null);
  const hasError = activeError !== null, controlsDisabled = saving || pending !== null || !settings;
  const disabledHint = saving ? t("正在保存设置…") : pending !== null ? t("正在切换会话状态…") : undefined;
  const displayedRun = running || summary ? effective ?? draft : draft;
  const transcriptionOnly = displayedRun !== undefined && displayedRun.translationProvider === undefined;
  const privacyMode = !(effective?.saveHistory ?? draft?.saveHistory ?? true);
  const hasFailedRows = useMemo(() => subtitles.some((row) => row.translated === null && !row.translationSkipped && !row.edited), [subtitles]);
  const historyCta = onOpenHistory && !privacyMode ? onOpenHistory : undefined;
  const fail = (prefix: string, err: unknown) => toast.error(t("{prefix}：{error}", { prefix: t(prefix), error: toErrorMessage(err) }));
  // 每个会话首次出现丢段时提示一次，避免连续丢段时刷屏。
  useEffect(() => { if (droppedSegments <= 0) { dropToastSessionRef.current = undefined; return; } if (dropToastSessionRef.current === state.sessionId) return; dropToastSessionRef.current = state.sessionId; toast.warning(t("音频处理过载，已跳过 {count} 段字幕", { count: droppedSegments })); }, [droppedSegments, state.sessionId, t]);
  const applyAudioPatch = (patch: Partial<AudioSettings>, unchanged: boolean) => { if (!settings || unchanged || saving || pending !== null) return; if (running) return setPendingSwitch(patch); setSaving(true); void patchSettings({ audio: patch }).finally(() => setSaving(false)); };
  const handleSourceChange = (nextSource: AudioSourceKind) => applyAudioPatch({ source: nextSource }, settings?.audio.source === nextSource);
  const handleDeviceChange = (deviceId: string | null) => applyAudioPatch({ deviceId }, settings?.audio.deviceId === deviceId);
  const handleMicDeviceChange = (micDeviceId: string | null) => applyAudioPatch({ micDeviceId }, settings?.audio.micDeviceId === micDeviceId);
  const handleProcessChange = (processNames: string[]) => applyAudioPatch({ processNames }, settings?.audio.processNames.join("\u0000") === processNames.join("\u0000"));
  const handleExcludeProcessChange = (excludeProcesses: string[]) => applyAudioPatch({ excludeProcesses }, settings?.audio.excludeProcesses.join("\u0000") === excludeProcesses.join("\u0000"));
  const handleDismissOpenSession = async () => { if (dismissing) return; setDismissing(true); try { await dismissOpenSession(); } catch (err) { fail("结束会话失败", err); } finally { setDismissing(false); } };
  const startConfigured = async () => {
    await start(false, options);
    setOptions(undefined);
  };
  const handleConfirmSwitch = async () => {
    if (!pendingSwitch || !settings || pending !== null || saving) return;
    const patch = pendingSwitch; let stage: "stop" | "start" = "stop";
    try {
      setPending("stop"); await stop();
      const saved = await patchSettings({ audio: patch });
      if (!saved) { setPendingSwitch(null); return; }
      stage = "start"; setPending("start");
      await start(false, effective ? { translationEnabled: effective.translationProvider !== undefined, targetLanguage: effective.targetLanguage, saveHistory: effective.saveHistory } : undefined);
      setPendingSwitch(null);
    } catch (err) { fail(stage === "stop" ? "停止当前会话失败" : "启动新会话失败", err); } finally { setPending(null); }
  };
  const run = async (kind: Exclude<PipelinePending, null>, action: () => Promise<void>, failLabel: string) => { if (pending) return; setPending(kind); try { await action(); } catch (err) { fail(failLabel, err); } finally { setPending(null); } };
  const handleRetry = async (segmentId: number) => { if (retryingFailed || retryingIds.size > 0) return; setRetryingIds(new Set([segmentId])); try { await retrySegment(segmentId); } catch (err) { toast.error(t("重试翻译失败：{error}", { error: toErrorMessage(err) })); } finally { setRetryingIds(new Set()); } };
  const handleRetryFailed = async () => {
    if (retryingFailed || retryingIds.size > 0) return;
    setRetryingFailed(true);
    try {
      const count = await retryFailed();
      if (count > 0) toast.success(t("已补译 {count} 段", { count }));
      else toast.message(t("没有补译成功，请检查翻译服务后重试。"));
    } catch (err) { fail("批量补译失败", err); }
    finally { setRetryingFailed(false); }
  };
  const handleExport = async (format: "srt" | "txt") => {
    if (exporting) return;
    setExporting(true);
    try {
      const path = await exportLast(format);
      if (path !== null) toast.success(t("已导出到 {path}", { path }));
    } catch (err) { fail("导出字幕失败", err); }
    finally { setExporting(false); }
  };
  const failed = !transcriptionOnly && (hasFailedRows || !privacyMode && (summary?.failedCount ?? 0) > 0);
  const checkAudio = onOpenSettings ? <Button size="sm" variant="outline" onClick={() => onOpenSettings("audio")}>{t("检查音源")}</Button> : null;
  const feedMessage = state.phase === "reconnecting" ? t("音源中断，正在自动重新连接。")
    : activeError?.phase === "翻译" ? t("翻译失败，仍可接收原文字幕。")
      : activeError?.phase === "识别" ? t("声音已收到，但识别失败。")
        : null;
  const feedAction = state.phase === "reconnecting" ? checkAudio
    : failed ? <Button size="sm" variant="outline" aria-busy={retryingFailed} disabled={retryingFailed || retryingIds.size > 0} onClick={() => void handleRetryFailed()}>{t("补译失败段")}</Button>
      : activeError?.phase === "识别" && onOpenSettings ? <Button size="sm" variant="outline" onClick={() => onOpenSettings("asr")}>{t("检查识别设置")}</Button>
        : null;
  const feedStatus = running && state.phase !== "paused" && (feedMessage !== null || feedAction !== null) ? (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2 text-xs text-ink-muted">
      {feedMessage ? <span role="status">{feedMessage}</span> : null}
      {feedAction}
    </div>
  ) : null;
  const errorIsAudio = activeError?.phase === "音频";
  const errorTitle = activeError ? ({ 音频: t("音频采集出错"), 识别: t("语音识别出错"), 翻译: t("翻译出错"), 存储: t("保存记录失败") }[activeError.phase] ?? t("处理出错")) : "";
  const readinessSection = readinessSettingsSection(readinessQuery.data);
  const buttonLabel = pending === "start" ? t("正在启动…") : pending === "stop" ? t("正在停止…") : running ? t("停止会话") : t("开始会话");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-5 pt-4 sm:px-6">
        <SessionDeck state={state} hasError={hasError} running={running} level={level} segmentCount={segmentCount} averageLatency={averageLatency} elapsedSec={elapsedSec} droppedSegments={droppedSegments} settings={settings} audio={settings?.audio} settingsError={settingsQuery.isError} onRetrySettings={() => void settingsQuery.refetch()} disabledHint={disabledHint} pending={pending} buttonLabel={buttonLabel} onSourceChange={handleSourceChange} onDeviceChange={handleDeviceChange} onMicDeviceChange={handleMicDeviceChange} onProcessChange={handleProcessChange} onExcludeProcessChange={handleExcludeProcessChange} onToggle={() => void run(running ? "stop" : "start", running ? stop : startConfigured, running ? "停止会话失败" : "启动会话失败")} onPause={() => void run("pause", pause, "暂停会话失败")} onResume={() => void run("resume", resume, "继续会话失败")} transcriptionOnly={transcriptionOnly} onOpenSettings={onOpenSettings}>
          {settings && liveConfig ? <LiveSessionControls settings={settings} config={liveConfig} running={running} disabled={controlsDisabled} onChange={(patch) => setOptions((current) => ({ ...current, ...patch }))} /> : null}
          {running && (state.pendingAudio || state.pendingAsr) ? <p className="flex gap-1.5 text-xs text-ink-muted"><Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{effective && draft && effective.asrProvider !== draft.asrProvider ? t("本场使用 {current}；下次使用 {next}。", { current: t(ASR_LABELS[effective.asrProvider]), next: t(ASR_LABELS[draft.asrProvider]) }) : t("更改已保存，将在下次会话生效。")}</p> : null}
        </SessionDeck>
        {!running && openSession ? <Banner kind="open" testId="open-session-banner"><BannerIcon tone="primary"><History className="h-4 w-4" aria-hidden="true" /></BannerIcon><div className="min-w-0 flex-1"><p className="truncate text-[13px] font-medium text-ink">{openSession.title?.trim() || t("未命名会话")}</p>{openSession.preview ? <p className="mt-0.5 line-clamp-1 break-words text-xs leading-relaxed text-ink-muted">{openSession.preview}</p> : null}<p className="mt-0.5 text-[11px] text-ink-faint">{t("上次会话尚未结束 · {count} 段字幕", { count: openSession.segmentCount })}</p></div><div className="flex shrink-0 items-center gap-2"><Button variant="outline" size="sm" disabled={pending !== null || saving || dismissing} aria-busy={pending === "start"} onClick={() => void run("start", resumeLastSession, "启动会话失败")}>{pending === "start" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Play className="h-3 w-3 fill-current" aria-hidden="true" />}{t("继续上次会话")}</Button><Button variant="ghost" size="sm" disabled={dismissing || pending !== null} aria-busy={dismissing} onClick={() => void handleDismissOpenSession()}>{dismissing ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("结束该会话")}</Button></div></Banner> : null}
        {readinessIssues.length > 0 ? <Banner kind="warning" testId="readiness-issues"><BannerIcon tone="warning"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></BannerIcon><div className="min-w-0 flex-1"><p className="text-[13px] font-medium text-warning-text">{t("开始前请先修复以下配置")}</p><ul className="mt-1 space-y-0.5 text-xs leading-relaxed text-ink-muted">{readinessIssues.map((issue, index) => <li key={`${index}-${issue.code}`} className="break-words">{localizeReadiness(issue, t)}</li>)}</ul></div>{onOpenSettings ? <Button variant="outline" size="sm" className="shrink-0" onClick={() => onOpenSettings(readinessSection)}>{t("去检查设置")}</Button> : null}</Banner> : null}
        {!running && settings !== undefined && readinessQuery.isError ? <div data-testid="readiness-error" className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-4 py-2.5 text-xs text-destructive-text"><span className="min-w-0 flex-1 break-words">{t("读取就绪状态失败：{error}", { error: toErrorMessage(readinessQuery.error) })}</span><Button variant="outline" size="sm" className="h-6 shrink-0 px-2 text-[11px]" onClick={() => void readinessQuery.refetch()}><RefreshCw className="h-3 w-3" aria-hidden="true" />{t("重试")}</Button></div> : null}
        {activeError ? <Banner kind="error" role="alert"><BannerIcon tone="error"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></BannerIcon><div className="min-w-0 flex-1"><p className="text-[13px] font-medium text-destructive-text">{errorTitle}</p><p className="mt-0.5 break-words text-xs leading-relaxed text-ink-muted">{activeError.message}</p></div>{errorIsAudio ? (running ? checkAudio : <Button variant="outline" size="sm" className="shrink-0" disabled={controlsDisabled} onClick={() => void run("start", startConfigured, "启动会话失败")}>{t("重新开始")}</Button>) : onOpenSettings ? <Button variant="outline" size="sm" className="shrink-0" onClick={() => onOpenSettings(errorSettingsSection(activeError.phase))}>{t("检查设置")}</Button> : null}<Button variant="ghost" size="icon-sm" className="-mr-1 -mt-1 shrink-0" aria-label={t("关闭错误提示")} title={t("关闭错误提示")} onClick={clearError}><X aria-hidden="true" /></Button></Banner> : null}
        {summary ? <Banner kind="summary" testId="session-summary"><BannerIcon tone="primary"><History className="h-4 w-4" aria-hidden="true" /></BannerIcon><div className="min-w-0 flex-1"><p className="text-[13px] font-medium text-ink">{t("会话已结束")}</p>{summary.failedCount > 0 || summary.droppedCount > 0 ? <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs leading-relaxed text-ink-muted">{summary.failedCount > 0 ? <span data-testid="summary-failed">{t("失败 {count} 段", { count: summary.failedCount })}</span> : null}{summary.droppedCount > 0 ? <span data-testid="summary-dropped" className="text-warning-text">{t("已跳过 {count} 段音频", { count: summary.droppedCount })}</span> : null}</p> : null}
          {privacyMode ? <p className="mt-1 text-xs text-ink-muted">{subtitles.length < summary.segmentCount ? t("仅可导出内存中的最近 {count} 段，共收到 {total} 段。", { count: subtitles.length, total: summary.segmentCount }) : t("字幕只在内存中保留，可手动导出 {count} 段。", { count: subtitles.length })}</p> : null}</div>
          <div className="flex flex-wrap items-center gap-2">{failed ? <Button variant="outline" size="sm" disabled={retryingFailed || retryingIds.size > 0 || exporting} aria-busy={retryingFailed} onClick={() => void handleRetryFailed()}>{t("补译失败段")}</Button> : null}
          <Button variant="outline" size="sm" aria-busy={exporting} disabled={exporting || retryingFailed} onClick={() => void handleExport("srt")}>{t("导出本场 SRT")}</Button><Button variant="outline" size="sm" aria-busy={exporting} disabled={exporting || retryingFailed} onClick={() => void handleExport("txt")}>{t("导出本场 TXT")}</Button>
          {historyCta ? <Button variant="outline" size="sm" onClick={historyCta}>{t("查看历史记录")}</Button> : null}<Button variant="ghost" size="sm" onClick={dismissSummary}>{t("关闭")}</Button></div></Banner> : null}
        <SubtitleFeed subtitles={subtitles} gaps={gaps} interims={interims} running={running} transcriptionOnly={transcriptionOnly} segmentCount={segmentCount} privacyMode={privacyMode} privateImports={settings?.history.enabled === false} status={feedStatus} onRetry={transcriptionOnly ? undefined : (segmentId) => void handleRetry(segmentId)} retryingIds={retryingIds} onCopy={(segment) => void copyToClipboard(formatSegmentForCopy(segment), t)} onOpenHistory={summary ? undefined : historyCta} mediaTasks={mediaTasks} importingMedia={importingMedia} importDisabled={controlsDisabled} onImportMedia={() => void importMedia()} onCancelImport={(taskId) => void cancelImport(taskId)} onExportMediaTask={(sessionId) => void exportMediaTask(sessionId)} onDeleteMediaTask={(taskId, sessionId) => void deleteMediaTask(taskId, sessionId)} onDismissMediaTask={dismissMediaTask} />
      </div>
      <Dialog open={pendingSwitch !== null} onOpenChange={(open) => { if (!open && pending === null) setPendingSwitch(null); }}><DialogContent><DialogHeader><DialogTitle>{t("切换音频来源")}</DialogTitle><DialogDescription>{t("切换音频来源会结束当前的翻译会话，并使用新的音频设置立即开始一个新的会话。")}</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setPendingSwitch(null)} disabled={pending !== null}>{t("取消")}</Button><Button onClick={() => void handleConfirmSwitch()} disabled={pending !== null} aria-busy={pending !== null}>{pending !== null ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("确认切换")}</Button></DialogFooter></DialogContent></Dialog>
    </div>
  );
}
