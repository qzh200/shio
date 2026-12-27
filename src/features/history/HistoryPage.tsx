import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query"; import { useVirtualizer } from "@tanstack/react-virtual";
import { convertFileSrc } from "@tauri-apps/api/core"; import { toast } from "sonner";
import { CheckSquare, Copy, Download, FileText, History, LoaderCircle, Mic2, MoreHorizontal, Pencil, RefreshCw, RotateCcw, Search, Star, Trash2, TriangleAlert, Users, X } from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors"; import * as historyApi from "@/lib/api/history"; import { exportSessionAudio } from "@/lib/api/session"; import { formatClock, formatDateTime } from "@/lib/format";
import { useI18n, type Translate } from "@/lib/i18n"; import { languageLabel } from "@/lib/languages"; import { cn } from "@/lib/utils"; import type { SessionSearchResult, SessionSummary, SubtitleSegment } from "@/types";
import { usePipeline } from "@/features/live/usePipeline"; import { TranscriptItem } from "@/components/transcript/TranscriptItem";
import { Badge } from "@/components/ui/badge"; import { Button } from "@/components/ui/button"; import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input"; import { Skeleton } from "@/components/ui/skeleton"; import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"; import { SegmentedField } from "@/components/settings/SegmentedField";
import { copyToClipboard, formatSegmentForCopy, formatSegmentsForCopy } from "@/lib/clipboard";
import { formatSessionTimeLabel, groupSessionsByDay, type SessionGroupKey } from "./sessionGroups"; import { useDebouncedValue } from "./useDebouncedValue"; import { useHistory, type UseHistoryResult } from "./useHistory";
import { EditSegmentDialog, ExportDialogEx, type ExportScope } from "./HistoryTools";
import { DEFAULT_EXPORT_CONFIG, invalidateQueries, toastError, toastSavedPath, toggleSet, type ExportConfig } from "./historyToolOptions";
const SEARCH_DEBOUNCE_MS = 250, EMPTY_MATCHES: SubtitleSegment[] = [];
const CONFIRM_DIALOGS = {
  clear: { title: "清空历史记录", confirmLabel: "确认清空" },
  session: { title: "删除会话", description: "将删除该会话及其全部字幕记录，此操作不可撤销。", confirmLabel: "确认删除" },
  segment: { title: "删除字幕", description: "将删除该条字幕记录，此操作不可撤销。", confirmLabel: "确认删除" },
};
const DANGER_ICON = "text-ink-faint hover:bg-destructive/10 hover:text-destructive-text disabled:text-ink-faint/40", HOVER_REVEAL = "md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:group-focus-within:opacity-100";
const PANEL = "panel flex min-h-0 flex-col overflow-hidden", ACTIVE_MSG = "会话进行中，请先停止后再删除", CLEAR_MSG = "会话进行中，请先停止后再清空", CLEAR_TOOLTIP = "会话进行中，请先停止后再清空历史";
type DialogState =
  | { kind: "session"; session: SessionSummary } | { kind: "clear" } | { kind: "segment"; segment: SubtitleSegment; error: string | null } | { kind: "export"; scope: ExportScope; config: ExportConfig }
  | { kind: "retranslate"; session: SessionSummary; onlyFailed: boolean }
  | { kind: "deleteSessions"; sessionIds: number[] } | { kind: "deleteSegments"; sessionId: number; segmentIds: number[] };
interface ErrorProps { error?: unknown; pending: boolean; onRetry: () => void }
interface MenuActionDef { key: string; label: string; icon?: ReactNode; onSelect: () => void; disabled?: boolean; danger?: boolean; pressed?: boolean; title?: string; separator?: false }
interface MenuSeparatorDef { key: string; separator: true }
type MenuItemDef = MenuActionDef | MenuSeparatorDef;
function confirmCopy(dialog: DialogState, t: Translate, sessionCount: number) {
  switch (dialog.kind) {
    case "clear": return { ...CONFIRM_DIALOGS.clear, description: t("将删除全部 {count} 个会话及其字幕记录，此操作不可撤销。", { count: sessionCount }) };
    case "session": case "segment": return CONFIRM_DIALOGS[dialog.kind];
    case "retranslate": return dialog.onlyFailed ? { title: "仅重试失败段", description: "将重新翻译该会话中所有失败的字幕段，可能需要一些时间。", confirmLabel: "确认重新翻译" } : { title: "重新翻译全部", description: "将重新翻译该会话的全部字幕段，可能需要一些时间。", confirmLabel: "确认重新翻译" };
    case "deleteSessions": return { title: t("删除所选会话"), description: t("将删除所选的 {count} 个会话及其全部字幕记录，此操作不可撤销。", { count: dialog.sessionIds.length }), confirmLabel: "确认删除" };
    case "deleteSegments": return { title: t("删除所选字幕"), description: t("将删除所选的 {count} 段字幕，此操作不可撤销。", { count: dialog.segmentIds.length }), confirmLabel: "确认删除" };
    default: return null;
  }
}
async function withBusy(pending: boolean, setPending: (value: boolean) => void, run: () => Promise<void>): Promise<void> { if (pending) return; setPending(true); try { await run(); } finally { setPending(false); } }
function Hint({ content, children }: { content: ReactNode; children: ReactNode }) {
  return <Tooltip><TooltipTrigger asChild>{children}</TooltipTrigger><TooltipContent>{content}</TooltipContent></Tooltip>;
}
function DropdownMenu({ label, triggerContent, triggerAriaLabel, triggerVariant = "outline", triggerSize = "sm", triggerClassName, triggerPressed, triggerDisabled, triggerBusy, align = "left", items }: {
  label: string; triggerContent: ReactNode; triggerAriaLabel?: string; triggerVariant?: "outline" | "ghost"; triggerSize?: "sm" | "icon-sm";
  triggerClassName?: string; triggerPressed?: boolean; triggerDisabled?: boolean; triggerBusy?: boolean; align?: "left" | "right"; items: MenuItemDef[];
}) {
  const [open, setOpen] = useState(false), containerRef = useRef<HTMLDivElement>(null), triggerRef = useRef<HTMLButtonElement>(null), itemRefs = useRef<Array<HTMLButtonElement | null>>([]), itemsRef = useRef(items);
  itemsRef.current = items;
  const focusEnabled = (direction: 1 | -1 | "first" | "last") => {
    const enabled = items.map((item, index) => (item.separator || item.disabled ? -1 : index)).filter((index) => index >= 0);
    if (enabled.length === 0) return;
    let position = enabled.indexOf(itemRefs.current.findIndex((element) => element === document.activeElement));
    if (direction === "first") position = 0; else if (direction === "last") position = enabled.length - 1; else if (position === -1) position = direction === 1 ? 0 : enabled.length - 1; else position = (position + direction + enabled.length) % enabled.length;
    itemRefs.current[enabled[position]]?.focus();
  };
  useEffect(() => { if (!open) return; const first = itemsRef.current.findIndex((item) => !item.separator && !item.disabled); if (first >= 0) itemRefs.current[first]?.focus(); const handlePointer = (event: MouseEvent) => { if (!containerRef.current?.contains(event.target as Node)) setOpen(false); }; document.addEventListener("mousedown", handlePointer); return () => document.removeEventListener("mousedown", handlePointer); }, [open]);
  const close = (returnFocus: boolean) => { setOpen(false); if (returnFocus) triggerRef.current?.focus(); };
  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => { if (event.key === "ArrowDown") { event.preventDefault(); focusEnabled(1); } else if (event.key === "ArrowUp") { event.preventDefault(); focusEnabled(-1); } else if (event.key === "Home") { event.preventDefault(); focusEnabled("first"); } else if (event.key === "End") { event.preventDefault(); focusEnabled("last"); } else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); } else if (event.key === "Tab") setOpen(false); };
  return (
    <div ref={containerRef} className="relative"><Button ref={triggerRef} variant={triggerVariant} size={triggerSize} className={triggerClassName} aria-label={triggerAriaLabel} aria-haspopup="menu" aria-expanded={open} aria-pressed={triggerPressed} disabled={triggerDisabled} aria-busy={triggerBusy || undefined} onClick={() => setOpen((value) => !value)} onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); } }}>{triggerContent}</Button>{open ? <div role="menu" aria-label={label} onKeyDown={handleMenuKeyDown} className={cn("absolute top-full z-30 mt-1 flex min-w-[168px] flex-col gap-0.5 rounded-xl border border-line bg-[var(--surface-2)] p-1 shadow-panel", align === "right" ? "right-0" : "left-0")}>{items.map((item, index) => item.separator ? <div key={item.key} role="separator" className="my-0.5 h-px bg-line" /> : <Button key={item.key} ref={(element) => { itemRefs.current[index] = element; }} variant="ghost" size="sm" role="menuitem" tabIndex={-1} disabled={item.disabled} title={item.title} aria-pressed={item.pressed} onClick={() => { close(true); item.onSelect(); }} className={cn("justify-start", item.danger && "text-destructive-text hover:bg-destructive/10 hover:text-destructive-text", item.pressed && "bg-accent-soft text-primary")}>{item.icon}{item.label}</Button>)}</div> : null}</div>
  );
}
function RetryButton({ pending, onRetry, className }: ErrorProps & { className?: string }) {
  const { t } = useI18n();
  return <Button className={className} variant="outline" size="sm" onClick={onRetry} disabled={pending} aria-busy={pending}><RefreshCw className={pending ? "animate-spin" : undefined} aria-hidden="true" />{t("重试")}</Button>;
}
function HistoryLoading() {
  const { t } = useI18n();
  return <div role="status" aria-busy="true" className="grid min-h-0 flex-1 gap-4 px-6 pb-5 md:grid-cols-[286px_minmax(0,1fr)]"><div className="panel flex flex-col gap-3 p-4"><div className="flex items-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在加载历史记录…")}</div><Skeleton className="h-9 w-full" /><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div><div className="panel flex flex-col gap-4 p-5"><Skeleton className="h-5 w-40" /><Skeleton className="h-3 w-56" />{[0, 1, 2].map((index) => <Skeleton key={index} className={cn("h-16 w-full", index === 0 && "mt-2")} />)}</div></div>;
}
function ErrorPanel({ title, error, pending, onRetry }: ErrorProps & { title: string }) {
  return <div role="alert" className="panel w-full max-w-lg p-5"><div className="flex items-start gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span><div className="min-w-0 space-y-1"><p className="text-[13px] font-semibold text-ink">{title}</p><p className="break-words text-xs leading-relaxed text-ink-muted">{toErrorMessage(error)}</p></div></div><RetryButton className="mt-4" pending={pending} onRetry={onRetry} /></div>;
}
function InlineError({ label, error, pending, onRetry }: ErrorProps & { label: string }) {
  const { t } = useI18n();
  return <div role="alert" className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-2.5 text-xs"><div className="flex min-w-0 items-start gap-2"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive-text" aria-hidden="true" /><p className="break-words text-ink-muted">{t("{prefix}：{error}", { prefix: label, error: toErrorMessage(error) })}</p></div><RetryButton pending={pending} onRetry={onRetry} /></div>;
}
function EmptyHistory({ onOpenLive }: { onOpenLive?: () => void }) {
  const { t } = useI18n();
  return <div className="relative flex h-full min-h-[320px] flex-col items-center justify-center gap-4 px-6 text-center"><div aria-hidden="true" className="grid-noise pointer-events-none absolute inset-0 opacity-50" /><span data-testid="history-empty-icon" className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-line-strong bg-[var(--surface-2)] text-ink-muted shadow-panel"><History className="h-6 w-6" aria-hidden="true" /></span><div className="relative"><p className="text-sm font-semibold text-ink">{t("还没有历史记录")}</p><p className="mx-auto mt-1.5 max-w-sm text-xs leading-relaxed text-ink-muted">{t("完成一次翻译会话后，会话与逐行字幕会显示在这里。")}</p></div>{onOpenLive ? <Button size="sm" className="relative" onClick={onOpenLive}><Mic2 aria-hidden="true" />{t("开始翻译会话")}</Button> : null}</div>;
}
function matchSnippet(match: SubtitleSegment, query: string): string {
  const needle = query.trim().toLowerCase(), translated = match.translated?.trim();
  return translated && needle.length > 0 && translated.toLowerCase().includes(needle) ? translated : match.original;
}
function SessionListItem({ session, groupKey, selected, active, searching, matchCount, snippet, selectable = false, checked = false, onSelect, onRequestDelete }: {
  session: SessionSummary; groupKey: SessionGroupKey | null; selected: boolean; active: boolean; searching: boolean; matchCount: number; snippet: string | null;
  selectable?: boolean; checked?: boolean; onSelect: (sessionId: number) => void; onRequestDelete: (session: SessionSummary) => void;
}) {
  const { t, locale } = useI18n(), dateLabel = formatDateTime(session.startedAt, locale), timeLabel = formatSessionTimeLabel(session.startedAt, groupKey) ?? dateLabel;
  const customTitle = session.titleAuto === false ? session.title?.trim() || null : null, preview = session.preview?.trim() || null;
  return (
    <li className="group relative">
      {selectable ? <input type="checkbox" checked={checked} onChange={() => onSelect(session.id)} aria-label={t("选择会话 {title}", { title: customTitle ?? timeLabel })} className="absolute left-3 top-1/2 z-10 h-3.5 w-3.5 -translate-y-1/2 accent-[var(--primary)]" /> : null}
      <button type="button" onClick={() => onSelect(session.id)} aria-current={!selectable && selected ? "true" : undefined} className={cn("flex w-full flex-col gap-1.5 rounded-xl border py-2.5 pr-11 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60", selectable ? "pl-9" : "pl-3", selectable ? (checked ? "border-primary/40 bg-accent-soft" : "border-transparent hover:bg-[var(--surface-2)]") : selected ? "border-primary/25 bg-accent-soft shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]" : "border-transparent hover:bg-[var(--surface-2)]")}>
        <span className="flex items-start justify-between gap-2"><span className={cn("min-w-0 truncate text-[12.5px] font-medium leading-5", selected ? "text-ink" : "text-ink/90")}>{customTitle ?? timeLabel}</span><span className="flex shrink-0 items-center gap-1.5">{active ? <Badge variant="success"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success motion-safe:animate-pulse" />{t("进行中")}</Badge> : null}{searching ? <Badge variant="outline">{t("{count} 处匹配", { count: matchCount })}</Badge> : null}<span className="font-mono text-[11.5px] tabular-nums text-ink-muted">{t("{count} 段", { count: session.segmentCount })}</span></span></span>
        {customTitle ? <span className="font-mono text-[11.5px] tabular-nums text-ink-muted">{timeLabel}</span> : null}
        {snippet !== null ? <span className={cn("line-clamp-2 text-[12px] leading-relaxed", selected ? "text-ink" : "text-ink/80")}>{snippet}</span> : preview ? (preview !== customTitle ? <span className={cn("line-clamp-1 text-[12.5px] leading-relaxed", selected ? "text-ink" : "text-ink/85")}>{preview}</span> : null) : <span className="line-clamp-1 text-[12.5px] leading-relaxed text-ink-faint">{t("（无识别内容）")}</span>}
      </button>
      <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5"><Hint content={active ? t(ACTIVE_MSG) : t("删除会话")}><span tabIndex={active ? 0 : -1} aria-label={active ? t(ACTIVE_MSG) : undefined} className={cn("rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/70", !active && HOVER_REVEAL)}><Button variant="ghost" size="icon-sm" aria-label={t("删除会话 {date}", { date: dateLabel })} disabled={active} onClick={() => onRequestDelete(session)} className={DANGER_ICON}><Trash2 aria-hidden="true" /></Button></span></Hint></div>
    </li>
  );
}
function SessionList({ history, resultsById, search, onSearchChange, favoritesOnly, onFavoritesOnlyChange, activeSessionId, sessionRunning, onRequestDelete, onRequestClear, onClearSearch, onClearFilters, selectMode, selectedSessionIds, onToggleSelectMode, onToggleSelectSession, onRequestExportSelected, onRequestDeleteSelected }: {
  history: UseHistoryResult; resultsById: Map<number, SessionSearchResult>; search: string; onSearchChange: (value: string) => void;
  favoritesOnly: boolean; onFavoritesOnlyChange: (favoritesOnly: boolean) => void; activeSessionId: number | null; sessionRunning: boolean;
  onRequestDelete: (session: SessionSummary) => void; onRequestClear: () => void;
  onClearSearch: () => void; onClearFilters: () => void;
  selectMode: boolean; selectedSessionIds: ReadonlySet<number>; onToggleSelectMode: (next: boolean) => void; onToggleSelectSession: (sessionId: number) => void;
  onRequestExportSelected: () => void; onRequestDeleteSelected: () => void;
}) {
  const { t } = useI18n();
  const { sessions, searching, selectedId, isLoadingSearch, isFetchingSearch, searchError, retrySearch, selectSession, totalSessions } = history;
  const clearDisabled = sessionRunning || history.isClearing || history.deletingId !== null, groups = searching ? [] : groupSessionsByDay(sessions);
  const hasActiveQuery = searching || search.trim() !== "" || favoritesOnly;
  const renderItem = (session: SessionSummary, groupKey: SessionGroupKey | null) => {
    const result = resultsById.get(session.id), firstMatch = result?.matches[0];
    return <SessionListItem key={session.id} session={session} groupKey={groupKey} selected={session.id === selectedId} active={session.id === activeSessionId} searching={searching} matchCount={result?.matchCount ?? 0} snippet={firstMatch ? matchSnippet(firstMatch, search) : null} selectable={selectMode} checked={selectedSessionIds.has(session.id)} onSelect={selectMode ? onToggleSelectSession : selectSession} onRequestDelete={onRequestDelete} />;
  };
  const selectActions: Array<{ key: string; label: string; variant?: "outline" | "ghost"; className?: string; disabled?: boolean; onClick: () => void }> = [
    { key: "export", label: t("导出"), variant: "outline", disabled: selectedSessionIds.size < 1, onClick: onRequestExportSelected },
    { key: "delete", label: t("删除"), variant: "outline", className: "text-destructive-text hover:bg-destructive/10 hover:text-destructive-text", disabled: selectedSessionIds.size < 1, onClick: onRequestDeleteSelected },
    { key: "cancel", label: t("取消"), variant: "ghost", onClick: () => onToggleSelectMode(false) },
  ];
  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2"><h2 className="truncate text-[13px] font-semibold text-ink">{t("会话列表")}</h2><span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[11.5px] tabular-nums text-ink-muted">{t("{count} 条", { count: totalSessions })}</span></div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Hint content={t("仅已收藏")}><Button variant="ghost" size="sm" aria-label={t("仅已收藏")} aria-pressed={favoritesOnly} onClick={() => onFavoritesOnlyChange(!favoritesOnly)} className={cn("h-7 px-2 text-[11px]", favoritesOnly && "bg-accent-soft text-primary")}><Star aria-hidden="true" fill={favoritesOnly ? "currentColor" : "none"} /><span>{t("仅已收藏")}</span></Button></Hint>
          <Hint content={selectMode ? t("退出批量管理") : t("批量管理会话")}><Button variant="ghost" size="sm" aria-label={selectMode ? t("退出批量管理") : t("批量管理会话")} aria-pressed={selectMode} onClick={() => onToggleSelectMode(!selectMode)} disabled={totalSessions < 1} className={cn("h-7 px-2 text-[11px]", selectMode && "bg-accent-soft text-primary")}><Users aria-hidden="true" />{t("批量管理")}</Button></Hint>
          {totalSessions > 0 ? <DropdownMenu label={t("会话列表操作")} triggerContent={<MoreHorizontal aria-hidden="true" />} triggerAriaLabel={t("会话列表操作")} triggerVariant="ghost" triggerSize="icon-sm" align="right" items={[{ key: "clear", label: t("清空历史"), icon: history.isClearing ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />, danger: true, disabled: clearDisabled, title: sessionRunning ? t(CLEAR_TOOLTIP) : undefined, onSelect: onRequestClear }]} /> : null}
        </div>
      </header>
      <div className="shrink-0 px-3 pb-3 pt-1"><div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" aria-hidden="true" /><Input type="search" value={search} onChange={(event) => onSearchChange(event.target.value)} aria-label={t("搜索会话")} placeholder={t("搜索历史会话：标题、字幕、日期或语言…")} className="h-8 pl-8 pr-8 text-xs" />{searching && isFetchingSearch && !isLoadingSearch ? <LoaderCircle className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-ink-faint" aria-hidden="true" /> : null}</div></div>
      {selectMode ? <div data-testid="session-select-bar" className="flex shrink-0 flex-col gap-2 px-3 pb-3"><span className="text-[11px] text-ink-muted">{t("已选 {count} 个会话", { count: selectedSessionIds.size })}</span><div className="flex flex-wrap items-center gap-1.5">{selectActions.map((action) => <Button key={action.key} variant={action.variant} size="sm" className={cn("h-7 px-2 text-[11px]", action.className)} disabled={action.disabled} onClick={action.onClick}>{action.label}</Button>)}</div></div> : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {searching && searchError ? <InlineError label={t("搜索会话失败")} error={searchError} pending={isFetchingSearch} onRetry={retrySearch} />
          : searching && isLoadingSearch ? <div role="status" className="flex items-center justify-center gap-2 py-8 text-xs text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在搜索…")}</div>
            : sessions.length === 0 ? (hasActiveQuery ? <div className="flex flex-col items-center gap-3 px-4 py-8 text-center"><p className="text-xs text-ink-muted">{t("没有符合条件的会话")}</p><div className="flex flex-wrap items-center justify-center gap-1.5">{search.trim() !== "" ? <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={onClearSearch}>{t("清除搜索")}</Button> : null}{favoritesOnly ? <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={onClearFilters}>{t("清除筛选")}</Button> : null}</div></div> : <p className="px-3 py-8 text-center text-xs text-ink-muted">{t("暂无会话")}</p>)
              : <ul aria-label={t("历史会话")} className="flex flex-col gap-1">{searching ? sessions.map((session) => renderItem(session, null)) : groups.flatMap((group) => [<li key={group.key} className="px-3 pb-0.5 pt-2 text-[11px] font-medium tracking-wide text-ink-muted first:pt-1">{t(group.label)}</li>, ...group.sessions.map((session) => renderItem(session, group.key))])}</ul>}
        {!searching && history.hasMoreSessions ? <div className="flex justify-center px-2 py-3"><Button variant="outline" size="sm" onClick={() => void history.loadMoreSessions()} disabled={history.isLoadingMoreSessions} aria-busy={history.isLoadingMoreSessions}>{history.isLoadingMoreSessions ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("加载更多会话")}</Button></div> : null}
      </div>
    </div>
  );
}
function SessionTitleEditor({ session, onRename }: { session: SessionSummary; onRename: (sessionId: number, title: string | null) => Promise<boolean> }) {
  const { t, locale } = useI18n(), [editing, setEditing] = useState(false), [draft, setDraft] = useState(session.title ?? ""), [saving, setSaving] = useState(false);
  const skipBlurRef = useRef(false), inputRef = useRef<HTMLInputElement>(null), displayTitle = session.title?.trim() || formatDateTime(session.startedAt, locale);
  useEffect(() => { if (editing && !saving) inputRef.current?.focus(); }, [editing, saving]);
  const commit = async () => {
    const normalized = draft.trim() || null;
    if (normalized === (session.title ?? null)) { setEditing(false); return; }
    setSaving(true); const ok = await onRename(session.id, normalized); setSaving(false); if (ok) setEditing(false);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur(); else if (event.key === "Escape") { skipBlurRef.current = true; setEditing(false); } else return;
    event.preventDefault();
  };
  if (editing) return <div className="flex min-w-0 items-center gap-1.5"><Input ref={inputRef} autoFocus aria-label={t("会话标题")} value={draft} maxLength={80} disabled={saving} placeholder={t("输入会话标题")} onChange={(event) => setDraft(event.target.value)} onFocus={(event) => event.currentTarget.select()} onKeyDown={handleKeyDown} onBlur={() => { if (skipBlurRef.current) skipBlurRef.current = false; else void commit(); }} className="h-8 w-64 max-w-full text-[13px] font-semibold" />{saving ? <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-ink-faint" aria-hidden="true" /> : null}</div>;
  return <div className="flex min-w-0 items-center gap-1"><h2 className="min-w-0 truncate text-[13px] font-semibold text-ink" title={displayTitle}>{displayTitle}</h2><Button variant="ghost" size="icon-sm" aria-label={t("重命名会话")} onClick={() => { setDraft(session.title ?? ""); skipBlurRef.current = false; setEditing(true); }} className="shrink-0 text-ink-faint hover:text-ink"><Pencil aria-hidden="true" /></Button></div>;
}
function ActionDialog({ open, onClose, title, description, pending, error, confirmLabel, confirmIcon, destructive = false, onConfirm, children }: {
  open: boolean; onClose: () => void; title: string; description: string; pending: boolean; error?: string | null; confirmLabel: string; confirmIcon: ReactNode; destructive?: boolean; onConfirm: () => void; children?: ReactNode;
}) {
  const { t } = useI18n();
  return <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) onClose(); }}><DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>{children}{error ? <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs leading-relaxed text-destructive-text">{error}</div> : null}<DialogFooter><Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t("取消")}</Button><Button variant={destructive ? "destructive" : "default"} size="sm" onClick={onConfirm} disabled={pending} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : confirmIcon}{confirmLabel}</Button></DialogFooter></DialogContent></Dialog>;
}
function SegmentRow({ segment, showLang, hideSkippedBadge, highlighted, onRetry, retrying, deleteDisabled, active, selectable, selected, onToggleSelect, onDelete, onEdit, seekable, current, onSeek, measureRef, style, dataIndex }: {
  segment: SubtitleSegment; showLang: boolean; hideSkippedBadge: boolean; highlighted: boolean; onRetry?: () => void; retrying: boolean; deleteDisabled: boolean; active: boolean;
  selectable: boolean; selected: boolean; onToggleSelect: () => void; onDelete: () => void; onEdit: () => void;
  seekable: boolean; current: boolean; onSeek: () => void; measureRef: (element: HTMLLIElement | null) => void; style: CSSProperties; dataIndex: number;
}) {
  const { t } = useI18n();
  const items: MenuItemDef[] = [
    { key: "edit", label: t("编辑字幕"), icon: <Pencil aria-hidden="true" />, onSelect: onEdit },
    { key: "delete", label: t("删除字幕"), icon: <Trash2 aria-hidden="true" />, disabled: deleteDisabled, danger: true, title: deleteDisabled && active ? t(ACTIVE_MSG) : undefined, onSelect: onDelete },
  ];
  return (
    <li ref={measureRef} data-index={dataIndex} style={style} tabIndex={seekable ? 0 : undefined} role={seekable ? "button" : undefined} aria-label={seekable ? t("播放该字幕 {time}", { time: formatClock(segment.tsMs) }) : undefined} aria-current={current ? "true" : undefined} onClick={seekable ? (event) => { const target = event.target as HTMLElement | null; if (target?.closest("button, a, input, audio, select, textarea")) return; onSeek(); } : undefined} onKeyDown={seekable ? (event) => { if (event.target !== event.currentTarget) return; if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSeek(); } } : undefined} className={cn("group absolute left-0 top-0 flex w-full items-start outline-none", seekable && "cursor-pointer focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60", current && "bg-accent-soft/50")}>
      {selectable ? <span className="flex shrink-0 items-center pl-3 pt-5"><input type="checkbox" checked={selected} onChange={onToggleSelect} onClick={(event) => event.stopPropagation()} aria-label={t("选择字幕 {time}", { time: formatClock(segment.tsMs) })} className="h-3.5 w-3.5 accent-[var(--primary)]" /></span> : null}
      <div className="relative min-w-0 flex-1 pr-10"><TranscriptItem segment={segment} showLang={showLang} hideSkippedBadge={hideSkippedBadge} highlight={highlighted} retrying={retrying} onRetry={onRetry} onCopy={() => void copyToClipboard(formatSegmentForCopy(segment), t)} /><DropdownMenu label={t("字幕操作")} triggerContent={<MoreHorizontal aria-hidden="true" />} triggerAriaLabel={t("更多字幕操作")} triggerVariant="ghost" triggerSize="icon-sm" triggerClassName={cn("absolute right-2 top-3 text-ink-faint hover:text-ink", HOVER_REVEAL)} align="right" items={items} /></div>
    </li>
  );
}
export function HistoryPage({ onOpenLive }: { onOpenLive?: () => void } = {}) {
  const { t, locale } = useI18n(), { state: pipelineState } = usePipeline(), sessionRunning = pipelineState.running, activeSessionId = sessionRunning ? pipelineState.sessionId : null;
  const queryClient = useQueryClient();
  const [search, setSearch] = useState(""), [favoritesOnly, setFavoritesOnly] = useState(false);
  const debouncedSearch = useDebouncedValue(search, SEARCH_DEBOUNCE_MS), history = useHistory({ live: sessionRunning, search: debouncedSearch, favoritesOnly });
  const [dialog, setDialog] = useState<DialogState | null>(null), [failedFilterId, setFailedFilterId] = useState<number | null>(null), [editSegment, setEditSegment] = useState<SubtitleSegment | null>(null), [editPending, setEditPending] = useState(false);
  const [selectMode, setSelectMode] = useState(false), [selectedSessionIds, setSelectedSessionIds] = useState<ReadonlySet<number>>(() => new Set()), [segmentSelectMode, setSegmentSelectMode] = useState(false), [segmentSelected, setSegmentSelected] = useState<ReadonlySet<number>>(() => new Set()), [seekedSegmentId, setSeekedSegmentId] = useState<number | null>(null);
  const [batchPending, setBatchPending] = useState(false), [audioExportPending, setAudioExportPending] = useState(false), scrollRef = useRef<HTMLDivElement>(null), audioRef = useRef<HTMLAudioElement>(null);
  const {
    searching, totalSessions, searchResults, isLoadingSessions, isFetchingSessions, sessionsError, retrySessions, selectedId, selectedSession, segments, isLoadingSegments, isFetchingSegments, segmentsError, retrySegments, hasMore, isLoadingMore, loadMore,
    deletingId, isClearing, exportingId, removeSession, clearAll, exportSession, renameSession, retryingIds, retrySegment, favoritePendingId, toggleFavorite, deletingSegmentId, deleteSegment, deleteSegments, retranslatingId, retranslateSession, retranslateSegments, cancelRetranslate, updateSegment, audioPath, isLoadingAudioPath, audioPathError, retryAudioPath,
  } = history;
  const resultsById = new Map(searchResults.map((result) => [result.session.id, result])), matchedSegments = searching && selectedId !== null ? (resultsById.get(selectedId)?.matches ?? EMPTY_MATCHES) : EMPTY_MATCHES;
  const matchedIds = new Set(matchedSegments.map((segment) => segment.id)), firstMatchId = matchedSegments[0]?.id ?? null, failedCount = segments.filter((segment) => segment.translated === null && !segment.translationSkipped).length;
  const failedFilterActive = !searching && selectedId !== null && failedFilterId === selectedId, showFailedFilter = !searching && (failedCount > 0 || failedFilterActive), segmentFilter = showFailedFilter && failedFilterActive ? "failed" : "all";
  const visibleSegments = segmentFilter === "failed" ? segments.filter((segment) => segment.translated === null) : segments, visibleSegmentsRef = useRef(visibleSegments);
  visibleSegmentsRef.current = visibleSegments;
  const rowVirtualizer = useVirtualizer({ count: visibleSegments.length, getScrollElement: () => scrollRef.current, estimateSize: () => 96, overscan: 6, getItemKey: (index) => visibleSegments[index]?.id ?? index });
  useEffect(() => { rowVirtualizer.scrollToOffset(0); }, [selectedId, segmentFilter, rowVirtualizer]);
  useEffect(() => { setSegmentSelected(new Set()); }, [selectedId, segmentFilter]);
  useEffect(() => { setSelectedSessionIds(new Set()); }, [search, favoritesOnly]);
  const visibleSessionKey = history.sessions.map((session) => session.id).join(",");
  useEffect(() => {
    if (!selectMode) return;
    const visible = new Set(visibleSessionKey === "" ? [] : visibleSessionKey.split(",").map(Number));
    setSelectedSessionIds((previous) => { if (previous.size === 0) return previous; const next = new Set<number>(); let changed = false; for (const id of previous) { if (visible.has(id)) next.add(id); else changed = true; } return changed ? next : previous; });
  }, [selectMode, visibleSessionKey]);
  useEffect(() => { setSeekedSegmentId(null); }, [selectedId]);
  useEffect(() => { if (firstMatchId === null || isLoadingSegments) return; const index = visibleSegmentsRef.current.findIndex((segment) => segment.id === firstMatchId); if (index >= 0) rowVirtualizer.scrollToIndex(index, { align: "center" }); }, [firstMatchId, selectedId, isLoadingSegments, rowVirtualizer]);
  const reject = (active: boolean, message: string) => { if (active) toast.error(t(message)); return active; };
  const requestSessionDelete = (session: SessionSummary) => { if (!reject(session.id === activeSessionId, ACTIVE_MSG)) setDialog({ kind: "session", session }); };
  const requestClear = () => { if (!reject(sessionRunning, CLEAR_MSG)) setDialog({ kind: "clear" }); };
  const requestSegmentDelete = (segment: SubtitleSegment) => { if (!reject(segment.sessionId === activeSessionId, ACTIVE_MSG)) setDialog({ kind: "segment", segment, error: null }); };
  const requestExport = () => { if (selectedSession) setDialog({ kind: "export", scope: "session", config: { ...DEFAULT_EXPORT_CONFIG } }); };
  const requestExportSelected = () => { if (selectedSessionIds.size >= 1) setDialog({ kind: "export", scope: "selected", config: { ...DEFAULT_EXPORT_CONFIG } }); };
  const requestDeleteSelected = () => { if (selectedSessionIds.size >= 1) setDialog({ kind: "deleteSessions", sessionIds: [...selectedSessionIds] }); };
  const handleExportAudio = () => withBusy(audioExportPending, setAudioExportPending, async () => { if (!selectedSession) return; try { toastSavedPath(t, await exportSessionAudio(selectedSession.id)); } catch (error) { toastError(t, "导出录音失败", error); } });
  const handleExportSessions = (sessionIds: number[], config: ExportConfig) => withBusy(batchPending, setBatchPending, async () => { try { toastSavedPath(t, await historyApi.exportSessions(sessionIds, config.format, config.variant)); setDialog(null); } catch (error) { toastError(t, "导出所选失败", error); } });
  const handleDeleteSessions = (sessionIds: number[]) => withBusy(batchPending, setBatchPending, async () => {
    if (sessionIds.some((id) => id === activeSessionId)) { toast.error(t(ACTIVE_MSG)); setDialog(null); return; }
    try { const count = await historyApi.deleteSessions(sessionIds); toast.success(t("已删除 {count} 个会话", { count })); setSelectMode(false); setSelectedSessionIds(new Set()); for (const id of sessionIds) { queryClient.removeQueries({ queryKey: ["session-segments", id] }); queryClient.removeQueries({ queryKey: ["session-audio", id] }); } invalidateQueries(queryClient, ["sessions"], ["history-search"], ["session-segments"]); setDialog(null); } catch (error) { toastError(t, "删除所选会话失败", error); }
  });
  const handleRetranslateSelected = async () => { if (selectedId !== null && segmentSelected.size > 0 && !retranslating && (await retranslateSegments(selectedId, [...segmentSelected], false)) !== null) setSegmentSelected(new Set()); };
  const toggleSegmentSelect = (segmentId: number) => setSegmentSelected((previous) => toggleSet(previous, segmentId)), exitSegmentSelectMode = () => { setSegmentSelectMode(false); setSegmentSelected(new Set()); };
  const requestDeleteSelectedSegments = () => { if (selectedId !== null && segmentSelected.size > 0 && !reject(selectedId === activeSessionId, ACTIVE_MSG)) setDialog({ kind: "deleteSegments", sessionId: selectedId, segmentIds: [...segmentSelected] }); };
  const handleSaveEdit = async (patch: historyApi.SegmentEditPatch) => { if (!editSegment) return; setEditPending(true); const updated = await updateSegment(editSegment.id, patch); setEditPending(false); if (updated) setEditSegment(null); };
  const toggleSelectMode = (next: boolean) => { setSelectMode(next); if (!next) setSelectedSessionIds(new Set()); };
  const confirmDialog = async () => {
    if (!dialog) return;
    if (dialog.kind === "export") {
      if (dialog.scope === "session") {
        if (!selectedSession) return;
        if ((await exportSession(selectedSession.id, dialog.config.format, dialog.config.variant)) !== "error") setDialog(null);
      } else if (selectedSessionIds.size >= 1) await handleExportSessions([...selectedSessionIds], dialog.config);
    } else if (dialog.kind === "clear") { if (reject(sessionRunning, CLEAR_MSG) || (await clearAll())) setDialog(null); }
    else if (dialog.kind === "session") { if (reject(dialog.session.id === activeSessionId, ACTIVE_MSG) || (await removeSession(dialog.session.id))) setDialog(null); }
    else if (dialog.kind === "retranslate") { if ((await retranslateSession(dialog.session.id, dialog.onlyFailed)) !== null) setDialog(null); }
    else if (dialog.kind === "deleteSessions") await handleDeleteSessions(dialog.sessionIds);
    else if (dialog.kind === "deleteSegments") {
      if (reject(dialog.sessionId === activeSessionId, ACTIVE_MSG)) { setDialog(null); return; }
      if (batchPending) return;
      setBatchPending(true); const count = await deleteSegments(dialog.sessionId, dialog.segmentIds); setBatchPending(false);
      if (count !== null) { setSegmentSelected((previous) => { const next = new Set(previous); for (const id of dialog.segmentIds) next.delete(id); return next; }); setDialog(null); }
    } else if (dialog.kind === "segment") {
      if (reject(dialog.segment.sessionId === activeSessionId, ACTIVE_MSG)) setDialog(null); else { const result = await deleteSegment(dialog.segment.sessionId, dialog.segment.id); if (result.ok) setDialog(null); else setDialog({ ...dialog, error: toErrorMessage(result.error) }); }
    }
  };
  const seekToTs = (tsMs: number) => { const audio = audioRef.current; if (!audio || !selectedSession) return; const startedAt = Date.parse(selectedSession.startedAt), offsetSeconds = Number.isFinite(startedAt) ? (tsMs - startedAt) / 1000 : 0; try { audio.currentTime = Math.max(0, offsetSeconds); void audio.play().catch(() => undefined); } catch { /* 音频尚未加载完成时忽略本次跳转 */ } }, seekToSegment = (segment: SubtitleSegment) => { setSeekedSegmentId(segment.id); seekToTs(segment.tsMs); };
  const handleCopyAll = async () => { if (segments.length > 0) await copyToClipboard(formatSegmentsForCopy(segments), t); }, handleToggleSelectedFavorite = () => { if (selectedSession) void toggleFavorite(selectedSession.id, !selectedSession.favorite); };
  const exportingCurrent = selectedSession !== null && exportingId === selectedSession.id, exportPending = dialog?.kind === "export" ? (dialog.scope === "session" ? exportingCurrent : batchPending) : false;
  const hasSessions = totalSessions > 0, hasActiveQuery = searching || search.trim() !== "" || favoritesOnly, selectedSessionActive = selectedSession !== null && selectedSession.id === activeSessionId;
  const segmentDeleteDisabled = selectedSessionActive || deletingSegmentId !== null, retranslating = selectedSession !== null && retranslatingId === selectedSession.id, confirm = dialog ? confirmCopy(dialog, t, totalSessions) : null;
  const retranslateMenuItems: MenuItemDef[] = selectedSession ? [
    { key: "failed", label: t("仅重试失败段"), icon: <RotateCcw aria-hidden="true" />, disabled: retranslating || failedCount === 0, onSelect: () => setDialog({ kind: "retranslate", session: selectedSession, onlyFailed: true }) },
    { key: "all", label: t("重新翻译全部"), icon: <RefreshCw aria-hidden="true" />, disabled: retranslating || segments.length === 0, onSelect: () => setDialog({ kind: "retranslate", session: selectedSession, onlyFailed: false }) },
  ] : [];
  const confirmBusy = dialog?.kind === "clear" ? isClearing : dialog?.kind === "session" ? deletingId !== null : dialog?.kind === "segment" ? deletingSegmentId !== null : dialog?.kind === "deleteSessions" || dialog?.kind === "deleteSegments" ? batchPending : retranslatingId !== null;
  return (
    <div className="flex h-full min-h-0 flex-col pt-4">
      {isLoadingSessions ? <HistoryLoading /> : sessionsError && !hasSessions && !hasActiveQuery ? <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5"><ErrorPanel title={t("无法加载历史记录")} error={sessionsError} pending={isFetchingSessions} onRetry={() => void retrySessions()} /></div>
        : !hasSessions && !hasActiveQuery ? <div className="panel mx-6 mb-5 min-h-0 flex-1 overflow-hidden"><EmptyHistory onOpenLive={onOpenLive} /></div>
          : (
            <div className="grid min-h-0 flex-1 gap-4 px-6 pb-5 md:grid-cols-[286px_minmax(0,1fr)]">
              <aside className="panel flex min-h-0 flex-col overflow-hidden">
                <SessionList history={history} resultsById={resultsById} search={search} onSearchChange={setSearch} favoritesOnly={favoritesOnly} onFavoritesOnlyChange={setFavoritesOnly} activeSessionId={activeSessionId} sessionRunning={sessionRunning} onRequestDelete={requestSessionDelete} onRequestClear={requestClear} onClearSearch={() => setSearch("")} onClearFilters={() => setFavoritesOnly(false)} selectMode={selectMode} selectedSessionIds={selectedSessionIds} onToggleSelectMode={toggleSelectMode} onToggleSelectSession={(sessionId) => setSelectedSessionIds((previous) => toggleSet(previous, sessionId))} onRequestExportSelected={requestExportSelected} onRequestDeleteSelected={requestDeleteSelected} />
                {sessionsError && !searching ? <div className="pb-3"><InlineError label={t("刷新历史记录失败")} error={sessionsError} pending={isFetchingSessions} onRetry={() => void retrySessions()} /></div> : null}
              </aside>
              <section className={PANEL}>
                {selectedSession ? (
                  <>
                    <header className="flex shrink-0 flex-col gap-3 border-b border-line px-5 py-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-primary"><FileText className="h-4 w-4" aria-hidden="true" /></span><div className="min-w-0"><SessionTitleEditor key={selectedSession.id} session={selectedSession} onRename={renameSession} /><div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-ink-muted">{selectedSession.title?.trim() ? <span className="font-mono tabular-nums text-ink-muted">{formatDateTime(selectedSession.startedAt, locale)}</span> : null}<span className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5">{`${t(languageLabel(selectedSession.sourceLang))} → ${t(languageLabel(selectedSession.targetLang))}`}</span><span className="tabular-nums">{t("{count} 段", { count: selectedSession.segmentCount })}</span></div></div></div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Hint content={selectedSession.favorite ? t("取消收藏会话") : t("收藏会话")}><Button variant="outline" size="icon-sm" aria-label={selectedSession.favorite ? t("取消收藏会话") : t("收藏会话")} aria-pressed={selectedSession.favorite} title={selectedSession.favorite ? t("取消收藏会话") : t("收藏会话")} disabled={favoritePendingId === selectedSession.id} onClick={handleToggleSelectedFavorite} className={cn(selectedSession.favorite && "text-warning-text hover:text-warning-text")}><Star aria-hidden="true" fill={selectedSession.favorite ? "currentColor" : "none"} /></Button></Hint>
                          <Button variant="outline" size="sm" onClick={() => void handleCopyAll()} disabled={segments.length === 0}><Copy aria-hidden="true" />{t("复制全部")}</Button>
                          <Button variant="outline" size="sm" onClick={requestExport} disabled={exportingCurrent} aria-busy={exportingCurrent}>{exportingCurrent ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}{t("导出")}</Button>
                          <DropdownMenu label={t("重新翻译")} triggerContent={<>{retranslating ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}{t("重新翻译")}</>} triggerVariant="outline" triggerSize="sm" triggerDisabled={retranslating || segments.length === 0} triggerBusy={retranslating} items={retranslateMenuItems} />
                          {retranslating ? <Button variant="outline" size="sm" onClick={() => void cancelRetranslate(selectedSession.id)}><X aria-hidden="true" />{t("取消重译")}</Button> : null}
                          <Hint content={t("选择字幕")}><Button variant="outline" size="icon-sm" aria-label={t("选择字幕")} aria-pressed={segmentSelectMode} title={t("选择字幕")} disabled={selectedSessionActive} onClick={() => { if (segmentSelectMode) exitSegmentSelectMode(); else setSegmentSelectMode(true); }} className={cn(segmentSelectMode && "bg-accent-soft text-primary")}><CheckSquare aria-hidden="true" /></Button></Hint>
                        </div>
                      </div>
                      {segmentSelectMode ? <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-[var(--surface-2)] px-3 py-2"><span className="text-[11px] text-ink-muted">{t("已选 {count} 段", { count: segmentSelected.size })}</span><div className="flex flex-wrap items-center gap-1.5"><Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={() => setSegmentSelected(new Set(visibleSegments.map((segment) => segment.id)))}>{t("全选已加载")}</Button><Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" disabled={segmentSelected.size === 0 || retranslating} aria-busy={retranslating} onClick={() => void handleRetranslateSelected()}>{retranslating ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("重译所选")}</Button><Button variant="outline" size="sm" className="h-7 px-2 text-[11px] text-destructive-text hover:bg-destructive/10 hover:text-destructive-text" disabled={segmentSelected.size === 0} onClick={requestDeleteSelectedSegments}>{t("删除所选")}</Button><Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={exitSegmentSelectMode}>{t("取消")}</Button></div></div> : null}
                      {isLoadingAudioPath || audioPathError || audioPath ? (
                        <div className="flex flex-col gap-2 border-t border-line pt-3">
                          {isLoadingAudioPath ? <p role="status" className="flex items-center gap-2 text-[11.5px] text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在加载录音…")}</p>
                            : audioPathError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("加载录音失败"), error: toErrorMessage(audioPathError) })}</span><Button variant="outline" size="sm" onClick={retryAudioPath}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
                              : audioPath ? <div className="flex flex-wrap items-center gap-3"><audio ref={audioRef} controls src={convertFileSrc(audioPath)} aria-label={t("会话音频回放")} className="h-8 w-full max-w-[280px]" /><Button variant="outline" size="sm" onClick={() => void handleExportAudio()} disabled={audioExportPending} aria-busy={audioExportPending}>{audioExportPending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}{t("导出录音")}</Button><span className="text-[11px] text-ink-faint">{t("点击字幕可跳转到对应音频")}</span></div> : null}
                        </div>
                      ) : null}
                      {segments.length > 0 && showFailedFilter ? <SegmentedField label={t("字幕筛选")} value={segmentFilter} options={[{ value: "all" as const, label: t("全部") }, { value: "failed" as const, label: t("仅看失败 ({count})", { count: failedCount }) }]} onChange={(value) => setFailedFilterId(value === "failed" ? selectedId : null)} className="w-fit" /> : null}
                    </header>
                    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
                      {isLoadingSegments ? <div role="status" className="flex items-center justify-center gap-2 py-12 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在加载字幕…")}</div>
                        : segmentsError && segments.length === 0 ? <div className="p-5"><ErrorPanel title={t("无法加载字幕记录")} error={segmentsError} pending={isFetchingSegments} onRetry={() => void retrySegments()} /></div>
                          : segments.length === 0 ? <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 px-6 text-center"><span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-[var(--surface-2)] text-ink-faint"><FileText className="h-5 w-5" aria-hidden="true" /></span><div><p className="text-[13px] font-medium text-ink">{t("该会话没有字幕记录")}</p><p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-ink-muted">{t("识别与翻译结果会逐条保存在这里。")}</p></div></div>
                            : (
                              <div className="flex flex-col">
                                {segmentsError ? <InlineError label={t("刷新字幕记录失败")} error={segmentsError} pending={isFetchingSegments} onRetry={() => void retrySegments()} /> : null}
                                {visibleSegments.length === 0 ? <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 px-6 text-center"><p className="text-[13px] font-medium text-ink">{t("该会话没有翻译失败的字幕")}</p></div> : (
                                  <ol aria-label={t("字幕记录")} className="relative w-full" style={{ height: `${rowVirtualizer.getTotalSize()}px` }}>
                                    {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                                      const segment = visibleSegments[virtualRow.index];
                                      if (!segment) return null;
                                      const showLang = virtualRow.index === 0 || segment.detectedLang !== visibleSegments[virtualRow.index - 1]?.detectedLang;
                                      return <SegmentRow key={segment.id} measureRef={rowVirtualizer.measureElement} dataIndex={virtualRow.index} style={{ transform: `translateY(${virtualRow.start}px)` }} segment={segment} showLang={showLang} hideSkippedBadge={false} highlighted={matchedIds.has(segment.id)} retrying={segment.translated === null && (retryingIds.has(segment.id) || retranslating)} onRetry={segment.translated === null && !segment.translationSkipped ? () => void retrySegment(segment.id) : undefined} deleteDisabled={segmentDeleteDisabled} active={selectedSessionActive} selectable={segmentSelectMode} selected={segmentSelected.has(segment.id)} onToggleSelect={() => toggleSegmentSelect(segment.id)} onDelete={() => requestSegmentDelete(segment)} onEdit={() => setEditSegment(segment)} seekable={audioPath !== null} current={seekedSegmentId === segment.id} onSeek={() => seekToSegment(segment)} />;
                                    })}
                                  </ol>
                                )}
                                {hasMore ? <div className="flex justify-center border-t border-line px-5 py-4"><Button variant="outline" size="sm" onClick={() => void loadMore()} disabled={isLoadingMore} aria-busy={isLoadingMore}>{isLoadingMore ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("加载更多")}</Button></div> : null}
                              </div>
                            )}
                    </div>
                  </>
                ) : <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 p-6 text-center"><span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-[var(--surface-2)] text-ink-faint"><Search className="h-5 w-5" aria-hidden="true" /></span><p className="text-[13px] font-medium text-ink">{t("没有符合条件的会话")}</p><p className="max-w-xs text-xs leading-relaxed text-ink-muted">{t("请调整搜索关键词或筛选条件。")}</p></div>}
              </section>
            </div>
          )}
      {dialog?.kind === "export" ? <ExportDialogEx open scope={dialog.scope} onScopeChange={(scope) => setDialog({ ...dialog, scope })} canExportSelected={selectedSessionIds.size > 0} selectedCount={selectedSessionIds.size} config={dialog.config} onChange={(config) => setDialog({ ...dialog, config })} pending={exportPending} onClose={() => setDialog(null)} onConfirm={() => void confirmDialog()} />
        : dialog && confirm ? <ActionDialog open onClose={() => setDialog(null)} title={t(confirm.title)} description={t(confirm.description)} confirmLabel={t(confirm.confirmLabel)} confirmIcon={dialog.kind === "retranslate" ? <RefreshCw aria-hidden="true" /> : <Trash2 aria-hidden="true" />} destructive={dialog.kind !== "retranslate"} pending={confirmBusy} error={dialog.kind === "segment" ? dialog.error : null} onConfirm={() => void confirmDialog()} /> : null}
      {editSegment ? <EditSegmentDialog segment={editSegment} pending={editPending} onClose={() => setEditSegment(null)} onSave={(patch) => void handleSaveEdit(patch)} /> : null}
    </div>
  );
}
