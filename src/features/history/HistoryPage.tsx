import { useEffect, useRef, useState, type CSSProperties, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { convertFileSrc } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { BookmarkPlus, BookPlus, CheckSquare, Copy, Download, FileText, History, ListFilter, LoaderCircle, Mic2, MoreHorizontal, Pencil, RefreshCw, RotateCcw, Scissors, Search, Sparkles, Star, Trash2, TriangleAlert, Upload, Users, X } from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import * as historyApi from "@/lib/api/history";
import { exportSessionAudio } from "@/lib/api/session";
import { formatClock, formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { languageLabel } from "@/lib/languages";
import { cn } from "@/lib/utils";
import type { HistoryFilter, SessionSearchResult, SessionSummary, SubtitleSegment } from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { TranscriptItem } from "@/components/transcript/TranscriptItem";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { copyToClipboard, formatSegmentForCopy, formatSegmentsForCopy } from "@/lib/clipboard";
import { groupSessionsByDay } from "./sessionGroups";
import { useDebouncedValue } from "./useDebouncedValue";
import { useHistory, type UseHistoryResult } from "./useHistory";
import {
  EditSegmentDialog, ExportDialogEx, FindReplaceDialog, GlossaryCandidatesDialog, HistoryFilterPanel, MergeDialog,
  SessionBookmarks, SessionTagsDialog, SpeakerRenameDialog, SummaryPanel, TagEditor, VoiceprintsDialog,
  type ExportScope,
} from "./HistoryTools";
import { DEFAULT_EXPORT_CONFIG, EMPTY_FILTER, countActiveFilters, isFilterActive, useAppendGlossary, type ExportConfig, type HistoryFilterValue } from "./historyToolOptions";
const SEARCH_DEBOUNCE_MS = 250;
const EMPTY_MATCHES: SubtitleSegment[] = [];
const CONFIRM_DIALOGS = {
  clear: { title: "清空历史记录", description: "将删除全部历史会话与字幕记录，此操作不可撤销。", confirmLabel: "确认清空" },
  session: { title: "删除会话", description: "将删除该会话及其全部字幕记录，此操作不可撤销。", confirmLabel: "确认删除" },
  segment: { title: "删除字幕", description: "将删除该条字幕记录，此操作不可撤销。", confirmLabel: "确认删除" },
};
const DANGER_ICON = "text-ink-faint hover:bg-destructive/10 hover:text-destructive-text disabled:text-ink-faint/40";
const HOVER_REVEAL = "md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:group-focus-within:opacity-100";
const PANEL = "panel flex min-h-0 flex-col overflow-hidden";
const ACTIVE_MSG = "会话进行中，请先停止后再删除";
const CLEAR_MSG = "会话进行中，请先停止后再清空";
const CLEAR_TOOLTIP = "会话进行中，请先停止后再清空历史";
type DialogState =
  | { kind: "session"; session: SessionSummary }
  | { kind: "clear" }
  | { kind: "segment"; segment: SubtitleSegment; error: string | null }
  | { kind: "export"; scope: ExportScope; config: ExportConfig }
  | { kind: "retranslate"; session: SessionSummary; onlyFailed: boolean }
  | { kind: "split"; session: SessionSummary; segment: SubtitleSegment }
  | { kind: "merge"; sessionIds: number[] }
  | { kind: "tagSessions"; sessionIds: number[] }
  | { kind: "deleteSessions"; sessionIds: number[] }
  | { kind: "deleteSegments"; sessionId: number; segmentIds: number[] };
interface ErrorProps { error?: unknown; pending: boolean; onRetry: () => void }
interface MenuItemDef {
  key: string; label: string; icon?: ReactNode; onSelect: () => void;
  disabled?: boolean; danger?: boolean; pressed?: boolean; title?: string;
}
function Hint({ content, children }: { content: ReactNode; children: ReactNode }) {
  return <Tooltip><TooltipTrigger asChild>{children}</TooltipTrigger><TooltipContent>{content}</TooltipContent></Tooltip>;
}
function DropdownMenu({ label, triggerContent, triggerAriaLabel, triggerVariant = "outline", triggerSize = "sm", triggerClassName, triggerPressed, triggerDisabled, triggerBusy, align = "left", items }: {
  label: string; triggerContent: ReactNode; triggerAriaLabel?: string; triggerVariant?: "outline" | "ghost"; triggerSize?: "sm" | "icon-sm";
  triggerClassName?: string; triggerPressed?: boolean; triggerDisabled?: boolean; triggerBusy?: boolean; align?: "left" | "right"; items: MenuItemDef[];
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const focusEnabled = (direction: 1 | -1 | "first" | "last") => {
    const enabled = items.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0);
    if (enabled.length === 0) return;
    const active = itemRefs.current.findIndex((element) => element === document.activeElement);
    let position = enabled.indexOf(active);
    if (direction === "first") position = 0;
    else if (direction === "last") position = enabled.length - 1;
    else if (position === -1) position = direction === 1 ? 0 : enabled.length - 1;
    else position = (position + direction + enabled.length) % enabled.length;
    itemRefs.current[enabled[position]]?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const firstEnabled = itemsRef.current.findIndex((item) => !item.disabled);
    itemRefs.current[firstEnabled >= 0 ? firstEnabled : 0]?.focus();
    const handlePointer = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handlePointer);
    return () => document.removeEventListener("mousedown", handlePointer);
  }, [open]);
  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  };
  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); focusEnabled(1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); focusEnabled(-1); }
    else if (event.key === "Home") { event.preventDefault(); focusEnabled("first"); }
    else if (event.key === "End") { event.preventDefault(); focusEnabled("last"); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (event.key === "Tab") setOpen(false);
  };
  return (
    <div ref={containerRef} className="relative">
      <Button ref={triggerRef} variant={triggerVariant} size={triggerSize} className={triggerClassName} aria-label={triggerAriaLabel} aria-haspopup="menu" aria-expanded={open} aria-pressed={triggerPressed} disabled={triggerDisabled} aria-busy={triggerBusy || undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); } }}>
        {triggerContent}
      </Button>
      {open ? (
        <div role="menu" aria-label={label} onKeyDown={handleMenuKeyDown} className={cn("absolute top-full z-30 mt-1 flex min-w-[168px] flex-col gap-0.5 rounded-xl border border-line bg-[var(--surface-2)] p-1 shadow-panel", align === "right" ? "right-0" : "left-0")}>
          {items.map((item, index) => (
            <Button key={item.key} ref={(element) => { itemRefs.current[index] = element; }} variant="ghost" size="sm" role="menuitem" tabIndex={-1} disabled={item.disabled} title={item.title} aria-pressed={item.pressed}
              onClick={() => { close(true); item.onSelect(); }}
              className={cn("justify-start", item.danger && "text-destructive-text hover:bg-destructive/10 hover:text-destructive-text", item.pressed && "bg-accent-soft text-primary")}>
              {item.icon}{item.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
function RetryButton({ pending, onRetry, className }: ErrorProps & { className?: string }) {
  const { t } = useI18n();
  return <Button className={className} variant="outline" size="sm" onClick={onRetry} disabled={pending} aria-busy={pending}><RefreshCw className={pending ? "animate-spin" : undefined} aria-hidden="true" />{t("重试")}</Button>;
}
function HistoryLoading() {
  const { t } = useI18n();
  return (
    <div role="status" aria-busy="true" className="grid min-h-0 flex-1 gap-4 px-6 pb-5 md:grid-cols-[286px_minmax(0,1fr)]">
      <div className="panel flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在加载历史记录…")}</div>
        <Skeleton className="h-9 w-full" /><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" />
      </div>
      <div className="panel flex flex-col gap-4 p-5">
        <Skeleton className="h-5 w-40" /><Skeleton className="h-3 w-56" />
        {[0, 1, 2].map((index) => <Skeleton key={index} className={cn("h-16 w-full", index === 0 && "mt-2")} />)}
      </div>
    </div>
  );
}
function ErrorPanel({ title, error, pending, onRetry }: ErrorProps & { title: string }) {
  return (
    <div role="alert" className="panel w-full max-w-lg p-5">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span>
        <div className="min-w-0 space-y-1"><p className="text-[13px] font-semibold text-ink">{title}</p><p className="break-words text-xs leading-relaxed text-ink-muted">{toErrorMessage(error)}</p></div>
      </div>
      <RetryButton className="mt-4" pending={pending} onRetry={onRetry} />
    </div>
  );
}
function InlineError({ label, error, pending, onRetry }: ErrorProps & { label: string }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-2.5 text-xs">
      <div className="flex min-w-0 items-start gap-2"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive-text" aria-hidden="true" /><p className="break-words text-ink-muted">{t("{prefix}：{error}", { prefix: label, error: toErrorMessage(error) })}</p></div>
      <RetryButton pending={pending} onRetry={onRetry} />
    </div>
  );
}
function EmptyHistory({ onOpenLive }: { onOpenLive?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="relative flex h-full min-h-[320px] flex-col items-center justify-center gap-4 px-6 text-center">
      <div aria-hidden="true" className="grid-noise pointer-events-none absolute inset-0 opacity-50" />
      <span data-testid="history-empty-icon" className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-line-strong bg-[var(--surface-2)] text-ink-muted shadow-panel"><History className="h-6 w-6" aria-hidden="true" /></span>
      <div className="relative"><p className="text-sm font-semibold text-ink">{t("还没有历史记录")}</p><p className="mx-auto mt-1.5 max-w-sm text-xs leading-relaxed text-ink-muted">{t("完成一次翻译会话后，会话摘要与逐行字幕会显示在这里。")}</p></div>
      {onOpenLive ? <Button size="sm" className="relative" onClick={onOpenLive}><Mic2 aria-hidden="true" />{t("开始翻译会话")}</Button> : null}
    </div>
  );
}
function matchSnippet(match: SubtitleSegment, query: string): string {
  const needle = query.trim().toLowerCase();
  const translated = match.translated?.trim();
  return translated && needle.length > 0 && translated.toLowerCase().includes(needle) ? translated : match.original;
}
function SessionListItem({ session, selected, active, searching, matchCount, snippet, selectable = false, checked = false, onSelect, onRequestDelete }: {
  session: SessionSummary; selected: boolean; active: boolean; searching: boolean; matchCount: number; snippet: string | null;
  selectable?: boolean; checked?: boolean; onSelect: (sessionId: number) => void; onRequestDelete: (session: SessionSummary) => void;
}) {
  const { t, locale } = useI18n();
  const dateLabel = formatDateTime(session.startedAt, locale);
  const title = session.title?.trim() || null;
  const preview = session.preview?.trim();
  return (
    <li className="group relative">
      {selectable ? (
        <input type="checkbox" checked={checked} onChange={() => onSelect(session.id)} aria-label={t("选择会话 {title}", { title: title ?? dateLabel })} className="absolute left-3 top-1/2 z-10 h-3.5 w-3.5 -translate-y-1/2 accent-[var(--primary)]" />
      ) : null}
      <button type="button" onClick={() => onSelect(session.id)} aria-current={!selectable && selected ? "true" : undefined} className={cn("flex w-full flex-col gap-1.5 rounded-xl border py-2.5 pr-11 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60", selectable ? "pl-9" : "pl-3", selectable ? (checked ? "border-primary/40 bg-accent-soft" : "border-transparent hover:bg-[var(--surface-2)]") : selected ? "border-primary/25 bg-accent-soft shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]" : "border-transparent hover:bg-[var(--surface-2)]")}>
        <span className="flex items-start justify-between gap-2">
          <span className={cn("min-w-0 truncate text-[12.5px] font-medium leading-5", selected ? "text-ink" : "text-ink/90")}>{title ?? dateLabel}</span>
          <span className="flex shrink-0 items-center gap-1.5">
            {active ? <Badge variant="success"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success motion-safe:animate-pulse" />{t("进行中")}</Badge> : null}
            {searching ? <Badge variant="outline">{t("{count} 处匹配", { count: matchCount })}</Badge> : null}
            <span className="font-mono text-[10.5px] tabular-nums text-ink-faint">{t("{count} 段", { count: session.segmentCount })}</span>
          </span>
        </span>
        {title ? <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">{dateLabel}</span> : null}
        {snippet !== null ? <span className={cn("line-clamp-2 text-[12px] leading-relaxed", selected ? "text-ink" : "text-ink/80")}>{snippet}</span> : <span className={cn("line-clamp-2 text-[12.5px] leading-relaxed", preview ? (selected ? "text-ink" : "text-ink/85") : "text-ink-faint")}>{preview ? preview : t("（无识别内容）")}</span>}
        {session.tags.length > 0 ? <span className="flex flex-wrap gap-1">{session.tags.map((tag) => <span key={tag} className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] leading-4 text-ink-faint">#{tag}</span>)}</span> : null}
      </button>
      <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
        <Hint content={active ? t(ACTIVE_MSG) : t("删除会话")}>
          <span tabIndex={active ? 0 : -1} aria-label={active ? t(ACTIVE_MSG) : undefined} className={cn("rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/70", !active && HOVER_REVEAL)}>
            <Button variant="ghost" size="icon-sm" aria-label={t("删除会话 {date}", { date: dateLabel })} disabled={active} onClick={() => onRequestDelete(session)} className={DANGER_ICON}><Trash2 aria-hidden="true" /></Button>
          </span>
        </Hint>
      </div>
    </li>
  );
}
function SessionList({ history, resultsById, search, onSearchChange, favoritesOnly, onFavoritesOnlyChange, activeSessionId, sessionRunning, onRequestDelete, onRequestClear, tags, tagsLoading, tagsError, onRetryTags, filterValue, onFilterChange, onClearSearch, onClearFilters, selectMode, selectedSessionIds, onToggleSelectMode, onToggleSelectSession, onRequestMerge, onRequestExportSelected, onRequestTagSelected, onRequestDeleteSelected, onRequestImport, importing }: {
  history: UseHistoryResult; resultsById: Map<number, SessionSearchResult>; search: string; onSearchChange: (value: string) => void;
  favoritesOnly: boolean; onFavoritesOnlyChange: (favoritesOnly: boolean) => void; activeSessionId: number | null; sessionRunning: boolean;
  onRequestDelete: (session: SessionSummary) => void; onRequestClear: () => void;
  tags: string[]; tagsLoading: boolean; tagsError: unknown; onRetryTags: () => void;
  filterValue: HistoryFilterValue; onFilterChange: (value: HistoryFilterValue) => void; onClearSearch: () => void; onClearFilters: () => void;
  selectMode: boolean; selectedSessionIds: ReadonlySet<number>; onToggleSelectMode: (next: boolean) => void; onToggleSelectSession: (sessionId: number) => void;
  onRequestMerge: () => void; onRequestExportSelected: () => void; onRequestTagSelected: () => void; onRequestDeleteSelected: () => void;
  onRequestImport: () => void; importing: boolean;
}) {
  const { t } = useI18n();
  const [filterOpen, setFilterOpen] = useState(false);
  const { sessions, searching, selectedId, isLoadingSearch, isFetchingSearch, searchError, retrySearch, selectSession, totalSessions } = history;
  const clearDisabled = sessionRunning || history.isClearing || history.deletingId !== null;
  const groups = searching ? [] : groupSessionsByDay(sessions);
  const filterActive = isFilterActive(filterValue);
  const activeFilterCount = countActiveFilters(filterValue);
  const hasActiveQuery = searching || search.trim() !== "" || favoritesOnly || filterActive;
  const renderItem = (session: SessionSummary) => {
    const result = resultsById.get(session.id);
    const firstMatch = result?.matches[0];
    return <SessionListItem key={session.id} session={session} selected={session.id === selectedId} active={session.id === activeSessionId} searching={searching} matchCount={result?.matchCount ?? 0} snippet={firstMatch ? matchSnippet(firstMatch, search) : null} selectable={selectMode} checked={selectedSessionIds.has(session.id)} onSelect={selectMode ? onToggleSelectSession : selectSession} onRequestDelete={onRequestDelete} />;
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2"><h2 className="truncate text-[13px] font-semibold text-ink">{t("会话列表")}</h2><span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-faint">{t("{count} 条", { count: totalSessions })}</span></div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Hint content={t("导入字幕文件")}>
            <Button variant="ghost" size="icon-sm" aria-label={t("导入字幕文件")} onClick={onRequestImport} disabled={importing} aria-busy={importing}>{importing ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Upload aria-hidden="true" />}</Button>
          </Hint>
          <Hint content={selectMode ? t("退出多选") : t("多选会话")}>
            <Button variant="ghost" size="sm" aria-label={selectMode ? t("退出多选") : t("多选会话")} aria-pressed={selectMode} onClick={() => onToggleSelectMode(!selectMode)} disabled={totalSessions < 1} className={cn("h-7 px-2 text-[11px]", selectMode && "bg-accent-soft text-primary")}><Users aria-hidden="true" />{t("多选")}</Button>
          </Hint>
          <Hint content={t("筛选")}>
            <Button variant="ghost" size="sm" aria-label={t("筛选")} aria-expanded={filterOpen} aria-controls="history-filter-panel" onClick={() => setFilterOpen((value) => !value)} className={cn("h-7 px-2 text-[11px]", (filterOpen || filterActive) && "bg-accent-soft text-primary")}>
              <ListFilter aria-hidden="true" /><span>{t("筛选")}</span>{activeFilterCount > 0 ? <Badge variant="outline" className="h-4 px-1 text-[10px]" aria-hidden="true">{activeFilterCount}</Badge> : null}
            </Button>
          </Hint>
          {totalSessions > 0 ? (
            <Hint content={sessionRunning ? t(CLEAR_TOOLTIP) : t("清空全部历史会话")}>
              <span tabIndex={sessionRunning ? 0 : -1} aria-label={sessionRunning ? t(CLEAR_TOOLTIP) : undefined} className="shrink-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
                <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-ink-muted hover:bg-destructive/10 hover:text-destructive-text" onClick={onRequestClear} disabled={clearDisabled}>{history.isClearing ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}{t("清空历史")}</Button>
              </span>
            </Hint>
          ) : null}
        </div>
      </header>
      {filterOpen ? <HistoryFilterPanel value={filterValue} onChange={onFilterChange} tags={tags} tagsLoading={tagsLoading} tagsError={tagsError} onRetryTags={onRetryTags} /> : null}
      <div className="shrink-0 px-3 pb-3 pt-1">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
          <Input type="search" value={search} onChange={(event) => onSearchChange(event.target.value)} aria-label={t("搜索会话")} placeholder={t("搜索标题、字幕、日期或语言…")} className="h-8 pl-8 pr-8 text-xs" />
          {searching && isFetchingSearch && !isLoadingSearch ? <LoaderCircle className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-ink-faint" aria-hidden="true" /> : null}
        </div>
      </div>
      <div className="shrink-0 px-3 pb-3">
        <SegmentedField label={t("会话筛选")} value={favoritesOnly ? "favorites" : "all"} options={[{ value: "all", label: t("全部") }, { value: "favorites", label: t("已收藏") }]} onChange={(value) => onFavoritesOnlyChange(value === "favorites")} />
      </div>
      {selectMode ? (
        <div data-testid="session-select-bar" className="flex shrink-0 flex-col gap-2 px-3 pb-3">
          <span className="text-[11px] text-ink-muted">{t("已选 {count} 个会话", { count: selectedSessionIds.size })}</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" disabled={selectedSessionIds.size < 1} onClick={onRequestTagSelected}>{t("设置标签")}</Button>
            <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" disabled={selectedSessionIds.size < 1} onClick={onRequestExportSelected}>{t("导出")}</Button>
            <Button size="sm" className="h-7 px-2 text-[11px]" disabled={selectedSessionIds.size < 2} onClick={onRequestMerge}>{t("合并所选 ({count})", { count: selectedSessionIds.size })}</Button>
            <Button variant="outline" size="sm" className="h-7 px-2 text-[11px] text-destructive-text hover:bg-destructive/10 hover:text-destructive-text" disabled={selectedSessionIds.size < 1} onClick={onRequestDeleteSelected}>{t("删除")}</Button>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={() => onToggleSelectMode(false)}>{t("取消")}</Button>
          </div>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {searching && searchError ? <InlineError label={t("搜索会话失败")} error={searchError} pending={isFetchingSearch} onRetry={retrySearch} />
          : searching && isLoadingSearch ? <div role="status" className="flex items-center justify-center gap-2 py-8 text-xs text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在搜索…")}</div>
            : sessions.length === 0 ? (
              hasActiveQuery ? (
                <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
                  <p className="text-xs text-ink-muted">{t("没有符合条件的会话")}</p>
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    {search.trim() !== "" ? <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={onClearSearch}>{t("清除搜索")}</Button> : null}
                    {favoritesOnly || filterActive ? <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={onClearFilters}>{t("清除筛选")}</Button> : null}
                  </div>
                </div>
              ) : <p className="px-3 py-8 text-center text-xs text-ink-muted">{t("暂无会话")}</p>
            )
              : (
                <ul aria-label={t("历史会话")} className="flex flex-col gap-1">
                  {searching ? sessions.map(renderItem) : groups.flatMap((group) => [
                    <li key={group.key} className="px-3 pb-0.5 pt-2 text-[10.5px] font-medium tracking-wide text-ink-faint first:pt-1">{t(group.label)}</li>,
                    ...group.sessions.map(renderItem),
                  ])}
                </ul>
              )}
        {!searching && history.hasMoreSessions ? (
          <div className="flex justify-center px-2 py-3">
            <Button variant="outline" size="sm" onClick={() => void history.loadMoreSessions()} disabled={history.isLoadingMoreSessions} aria-busy={history.isLoadingMoreSessions}>
              {history.isLoadingMoreSessions ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("加载更多会话")}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
function SessionTitleEditor({ session, onRename }: { session: SessionSummary; onRename: (sessionId: number, title: string | null) => Promise<boolean> }) {
  const { t, locale } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(session.title ?? "");
  const [saving, setSaving] = useState(false);
  const skipBlurRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const displayTitle = session.title?.trim() || formatDateTime(session.startedAt, locale);
  useEffect(() => {
    if (editing && !saving) inputRef.current?.focus();
  }, [editing, saving]);
  const commit = async () => {
    const normalized = draft.trim() || null;
    if (normalized === (session.title ?? null)) {
      setEditing(false);
      return;
    }
    setSaving(true);
    const ok = await onRename(session.id, normalized);
    setSaving(false);
    if (ok) setEditing(false);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur();
    else if (event.key === "Escape") {
      skipBlurRef.current = true;
      setEditing(false);
    } else return;
    event.preventDefault();
  };
  if (editing) {
    return (
      <div className="flex min-w-0 items-center gap-1.5">
        <Input ref={inputRef} autoFocus aria-label={t("会话标题")} value={draft} maxLength={80} disabled={saving} placeholder={t("输入会话标题")} onChange={(event) => setDraft(event.target.value)} onFocus={(event) => event.currentTarget.select()} onKeyDown={handleKeyDown}
          onBlur={() => {
            if (skipBlurRef.current) skipBlurRef.current = false;
            else void commit();
          }} className="h-8 w-64 max-w-full text-[13px] font-semibold" />
        {saving ? <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-ink-faint" aria-hidden="true" /> : null}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1">
      <h2 className="min-w-0 truncate text-[13px] font-semibold text-ink" title={displayTitle}>{displayTitle}</h2>
      <Button variant="ghost" size="icon-sm" aria-label={t("重命名会话")} onClick={() => {
        setDraft(session.title ?? "");
        skipBlurRef.current = false;
        setEditing(true);
      }} className="shrink-0 text-ink-faint hover:text-ink"><Pencil aria-hidden="true" /></Button>
    </div>
  );
}
function ActionDialog({ open, onClose, title, description, pending, error, confirmLabel, confirmIcon, destructive = false, onConfirm, children }: {
  open: boolean; onClose: () => void; title: string; description: string; pending: boolean; error?: string | null; confirmLabel: string; confirmIcon: ReactNode; destructive?: boolean; onConfirm: () => void; children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        {children}
        {error ? <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs leading-relaxed text-destructive-text">{error}</div> : null}
        <DialogFooter><Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t("取消")}</Button>
          <Button variant={destructive ? "destructive" : "default"} size="sm" onClick={onConfirm} disabled={pending} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : confirmIcon}{confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
function SegmentRow({ segment, showLang, highlighted, onRetry, retrying, deleteDisabled, active, selectable, selected, onToggleSelect, onDelete, onEdit, onAddGlossary, onAddBookmark, onSplit, seekable, current, onSeek, measureRef, style, dataIndex }: {
  segment: SubtitleSegment; showLang: boolean; highlighted: boolean; onRetry?: () => void; retrying: boolean; deleteDisabled: boolean; active: boolean;
  selectable: boolean; selected: boolean; onToggleSelect: () => void;
  onDelete: () => void; onEdit: () => void; onAddGlossary: () => void; onAddBookmark: () => void; onSplit: () => void;
  seekable: boolean; current: boolean; onSeek: () => void;
  measureRef: (element: HTMLLIElement | null) => void; style: CSSProperties; dataIndex: number;
}) {
  const { t } = useI18n();
  const canGlossary = segment.translated !== null && segment.translated.trim().length > 0 && segment.original.trim().length > 0;
  const items: MenuItemDef[] = [
    { key: "edit", label: t("编辑字幕"), icon: <Pencil aria-hidden="true" />, onSelect: onEdit },
    { key: "glossary", label: t("加入术语表"), icon: <BookPlus aria-hidden="true" />, disabled: !canGlossary, title: canGlossary ? undefined : t("该段没有可用译文"), onSelect: onAddGlossary },
    { key: "bookmark", label: t("添加书签"), icon: <BookmarkPlus aria-hidden="true" />, onSelect: onAddBookmark },
    { key: "split", label: t("从此处拆分会话"), icon: <Scissors aria-hidden="true" />, disabled: deleteDisabled, title: deleteDisabled && active ? t(ACTIVE_MSG) : undefined, onSelect: onSplit },
    { key: "delete", label: t("删除字幕"), icon: <Trash2 aria-hidden="true" />, disabled: deleteDisabled, danger: true, title: deleteDisabled && active ? t(ACTIVE_MSG) : undefined, onSelect: onDelete },
  ];
  return (
    <li
      ref={measureRef}
      data-index={dataIndex}
      style={style}
      tabIndex={seekable ? 0 : undefined}
      role={seekable ? "button" : undefined}
      aria-label={seekable ? t("播放该字幕 {time}", { time: formatClock(segment.tsMs) }) : undefined}
      aria-current={current ? "true" : undefined}
      onClick={seekable ? (event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest("button, a, input, audio, select, textarea")) return;
        onSeek();
      } : undefined}
      onKeyDown={seekable ? (event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSeek();
        }
      } : undefined}
      className={cn("group absolute left-0 top-0 flex w-full items-start outline-none", seekable && "cursor-pointer focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60", current && "bg-accent-soft/50")}
    >
      {selectable ? (
        <span className="flex shrink-0 items-center pl-3 pt-5">
          <input type="checkbox" checked={selected} onChange={onToggleSelect} onClick={(event) => event.stopPropagation()} aria-label={t("选择字幕 {time}", { time: formatClock(segment.tsMs) })} className="h-3.5 w-3.5 accent-[var(--primary)]" />
        </span>
      ) : null}
      <div className="relative min-w-0 flex-1 pr-10">
        <TranscriptItem segment={segment} showLang={showLang} highlight={highlighted} retrying={retrying} onRetry={onRetry} onCopy={() => void copyToClipboard(formatSegmentForCopy(segment), t)} />
        <DropdownMenu label={t("字幕操作")} triggerContent={<MoreHorizontal aria-hidden="true" />} triggerAriaLabel={t("更多字幕操作")} triggerVariant="ghost" triggerSize="icon-sm" triggerClassName={cn("absolute right-2 top-3 text-ink-faint hover:text-ink", HOVER_REVEAL)} align="right" items={items} />
      </div>
    </li>
  );
}
export function HistoryPage({ onOpenLive }: { onOpenLive?: () => void } = {}) {
  const { t, locale } = useI18n();
  const { state: pipelineState } = usePipeline();
  const sessionRunning = pipelineState.running;
  const activeSessionId = sessionRunning ? pipelineState.sessionId : null;
  const queryClient = useQueryClient();
  const appendGlossary = useAppendGlossary();
  const [search, setSearch] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [filterValue, setFilterValue] = useState<HistoryFilterValue>(EMPTY_FILTER);
  const filterActive = isFilterActive(filterValue);
  const historyFilter: HistoryFilter | undefined = filterActive
    ? { tags: filterValue.tag ? [filterValue.tag] : [], from: filterValue.from || null, to: filterValue.to || null, language: filterValue.language || null, speaker: filterValue.speaker.trim() || null }
    : undefined;
  const debouncedSearch = useDebouncedValue(search, SEARCH_DEBOUNCE_MS);
  const history = useHistory({ live: sessionRunning, search: debouncedSearch, favoritesOnly, filter: historyFilter });
  const tagsQuery = useQuery({ queryKey: ["tags"], queryFn: historyApi.listTags });
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [failedFilterId, setFailedFilterId] = useState<number | null>(null);
  const [editSegment, setEditSegment] = useState<SubtitleSegment | null>(null);
  const [editPending, setEditPending] = useState(false);
  const [showGlossary, setShowGlossary] = useState(false);
  const [showVoiceprints, setShowVoiceprints] = useState(false);
  const [showSpeakers, setShowSpeakers] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedSessionIds, setSelectedSessionIds] = useState<ReadonlySet<number>>(() => new Set());
  const [segmentSelectMode, setSegmentSelectMode] = useState(false);
  const [segmentSelected, setSegmentSelected] = useState<ReadonlySet<number>>(() => new Set());
  const [seekedSegmentId, setSeekedSegmentId] = useState<number | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [batchPending, setBatchPending] = useState(false);
  const [audioExportPending, setAudioExportPending] = useState(false);
  const [importing, setImporting] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const {
    searching, totalSessions, searchResults, isLoadingSessions, isFetchingSessions, sessionsError, retrySessions,
    selectedId, selectedSession, segments, isLoadingSegments, isFetchingSegments, segmentsError, retrySegments, hasMore, isLoadingMore, loadMore,
    deletingId, isClearing, exportingId, removeSession, clearAll, exportSession, exportLibrary, isExportingLibrary, renameSession, retryingIds, retrySegment,
    favoritePendingId, toggleFavorite, deletingSegmentId, deleteSegment, deleteSegments, retranslatingId, retranslateSession, retranslateSegments, cancelRetranslate, updateSegment,
    audioPath, isLoadingAudioPath, audioPathError, retryAudioPath,
  } = history;
  const resultsById = new Map(searchResults.map((result) => [result.session.id, result]));
  const matchedSegments = searching && selectedId !== null ? (resultsById.get(selectedId)?.matches ?? EMPTY_MATCHES) : EMPTY_MATCHES;
  const matchedIds = new Set(matchedSegments.map((segment) => segment.id));
  const firstMatchId = matchedSegments[0]?.id ?? null;
  const failedCount = segments.filter((segment) => segment.translated === null && !segment.translationSkipped).length;
  const failedFilterActive = !searching && selectedId !== null && failedFilterId === selectedId;
  const showFailedFilter = !searching && (failedCount > 0 || failedFilterActive);
  const segmentFilter = showFailedFilter && failedFilterActive ? "failed" : "all";
  const visibleSegments = segmentFilter === "failed" ? segments.filter((segment) => segment.translated === null) : segments;
  const visibleSegmentsRef = useRef(visibleSegments);
  visibleSegmentsRef.current = visibleSegments;
  const rowVirtualizer = useVirtualizer({
    count: visibleSegments.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 96,
    overscan: 6,
    getItemKey: (index) => visibleSegments[index]?.id ?? index,
  });
  useEffect(() => {
    rowVirtualizer.scrollToOffset(0);
  }, [selectedId, segmentFilter, rowVirtualizer]);
  useEffect(() => {
    setSegmentSelected(new Set());
  }, [selectedId, segmentFilter]);
  useEffect(() => {
    setSelectedSessionIds(new Set());
  }, [search, favoritesOnly, filterValue]);
  const visibleSessionKey = history.sessions.map((session) => session.id).join(",");
  useEffect(() => {
    if (!selectMode) return;
    const visible = new Set(visibleSessionKey === "" ? [] : visibleSessionKey.split(",").map(Number));
    setSelectedSessionIds((previous) => {
      if (previous.size === 0) return previous;
      const next = new Set<number>();
      let changed = false;
      for (const id of previous) {
        if (visible.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : previous;
    });
  }, [selectMode, visibleSessionKey]);
  useEffect(() => {
    setSeekedSegmentId(null);
  }, [selectedId]);
  useEffect(() => {
    if (firstMatchId === null || isLoadingSegments) return;
    const index = visibleSegmentsRef.current.findIndex((segment) => segment.id === firstMatchId);
    if (index >= 0) rowVirtualizer.scrollToIndex(index, { align: "center" });
  }, [firstMatchId, selectedId, isLoadingSegments, rowVirtualizer]);
  const reject = (active: boolean, message: string) => {
    if (active) toast.error(t(message));
    return active;
  };
  const requestSessionDelete = (session: SessionSummary) => { if (!reject(session.id === activeSessionId, ACTIVE_MSG)) setDialog({ kind: "session", session }); };
  const requestClear = () => { if (!reject(sessionRunning, CLEAR_MSG)) setDialog({ kind: "clear" }); };
  const requestSegmentDelete = (segment: SubtitleSegment) => { if (!reject(segment.sessionId === activeSessionId, ACTIVE_MSG)) setDialog({ kind: "segment", segment, error: null }); };
  const requestExport = () => {
    if (!selectedSession) return;
    setDialog({ kind: "export", scope: selectMode && selectedSessionIds.size > 0 ? "selected" : "session", config: { ...DEFAULT_EXPORT_CONFIG } });
  };
  const requestExportSelected = () => { if (selectedSessionIds.size >= 1) setDialog({ kind: "export", scope: "selected", config: { ...DEFAULT_EXPORT_CONFIG } }); };
  const requestTagSelected = () => { if (selectedSessionIds.size >= 1) setDialog({ kind: "tagSessions", sessionIds: [...selectedSessionIds] }); };
  const requestDeleteSelected = () => { if (selectedSessionIds.size >= 1) setDialog({ kind: "deleteSessions", sessionIds: [...selectedSessionIds] }); };
  const handleExportAudio = async () => {
    if (!selectedSession || audioExportPending) return;
    setAudioExportPending(true);
    try {
      const savedPath = await exportSessionAudio(selectedSession.id);
      if (savedPath === null) toast.message(t("已取消"));
      else toast.success(t("已导出到 {path}", { path: savedPath }));
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("导出录音失败"), error: toErrorMessage(error) }));
    } finally { setAudioExportPending(false); }
  };
  const handleExportSessions = async (sessionIds: number[], config: ExportConfig) => {
    if (batchPending) return;
    setBatchPending(true);
    try {
      const savedPath = await historyApi.exportSessions(sessionIds, config.format, config.variant);
      if (savedPath === null) toast.message(t("已取消"));
      else toast.success(t("已导出到 {path}", { path: savedPath }));
      setDialog(null);
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("导出所选失败"), error: toErrorMessage(error) }));
    } finally { setBatchPending(false); }
  };
  const handleSetTags = async (sessionIds: number[], tags: string[]) => {
    if (batchPending) return;
    setBatchPending(true);
    try {
      const count = await historyApi.setSessionsTags(sessionIds, tags);
      toast.success(t("已为 {count} 个会话设置标签", { count }));
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["history-search"] });
      void queryClient.invalidateQueries({ queryKey: ["tags"] });
      setDialog(null);
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("设置标签失败"), error: toErrorMessage(error) }));
    } finally { setBatchPending(false); }
  };
  const handleDeleteSessions = async (sessionIds: number[]) => {
    if (batchPending) return;
    if (sessionIds.some((id) => id === activeSessionId)) { toast.error(t(ACTIVE_MSG)); setDialog(null); return; }
    setBatchPending(true);
    try {
      const count = await historyApi.deleteSessions(sessionIds);
      toast.success(t("已删除 {count} 个会话", { count }));
      setSelectMode(false);
      setSelectedSessionIds(new Set());
      for (const id of sessionIds) {
        queryClient.removeQueries({ queryKey: ["session-segments", id] });
        queryClient.removeQueries({ queryKey: ["session-audio", id] });
      }
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["history-search"] });
      void queryClient.invalidateQueries({ queryKey: ["session-segments"] });
      setDialog(null);
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("删除所选会话失败"), error: toErrorMessage(error) }));
    } finally { setBatchPending(false); }
  };
  const handleRetranslateSelected = async () => {
    if (selectedId === null || segmentSelected.size === 0 || retranslating) return;
    const ids = [...segmentSelected];
    const count = await retranslateSegments(selectedId, ids, false);
    if (count !== null) setSegmentSelected(new Set());
  };
  const toggleSegmentSelect = (segmentId: number) => {
    setSegmentSelected((previous) => {
      const next = new Set(previous);
      if (next.has(segmentId)) next.delete(segmentId);
      else next.add(segmentId);
      return next;
    });
  };
  const exitSegmentSelectMode = () => {
    setSegmentSelectMode(false);
    setSegmentSelected(new Set());
  };
  const requestDeleteSelectedSegments = () => {
    if (selectedId === null || segmentSelected.size === 0) return;
    if (reject(selectedId === activeSessionId, ACTIVE_MSG)) return;
    setDialog({ kind: "deleteSegments", sessionId: selectedId, segmentIds: [...segmentSelected] });
  };
  const handleSplit = async (session: SessionSummary, segment: SubtitleSegment) => {
    if (actionPending) return;
    setActionPending(true);
    try {
      const newId = await historyApi.splitSession(session.id, segment.id);
      toast.success(t("已从所选字幕处拆分出新会话"));
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["session-segments"] });
      void queryClient.invalidateQueries({ queryKey: ["history-search"] });
      history.selectSession(newId);
      setDialog(null);
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("拆分会话失败"), error: toErrorMessage(error) }));
    } finally { setActionPending(false); }
  };
  const handleMerge = async (sessionIds: number[], title: string | null) => {
    if (actionPending) return;
    setActionPending(true);
    try {
      const mergedId = await historyApi.mergeSessions(sessionIds, title);
      toast.success(t("已合并 {count} 个会话", { count: sessionIds.length }));
      setSelectMode(false);
      setSelectedSessionIds(new Set());
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["history-search"] });
      history.selectSession(mergedId);
      setDialog(null);
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("合并会话失败"), error: toErrorMessage(error) }));
    } finally { setActionPending(false); }
  };
  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    const format = ext === "vtt" ? "vtt" : ext === "json" ? "json" : "srt";
    setImporting(true);
    try {
      const content = await file.text();
      const importedId = await historyApi.importSubtitles(format, content);
      toast.success(t("已导入字幕为新会话"));
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["history-search"] });
      history.selectSession(importedId);
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("导入字幕失败"), error: toErrorMessage(error) }));
    } finally { setImporting(false); }
  };
  const handleSaveEdit = async (patch: historyApi.SegmentEditPatch) => {
    if (!editSegment) return;
    setEditPending(true);
    const updated = await updateSegment(editSegment.id, patch);
    setEditPending(false);
    if (updated) setEditSegment(null);
  };
  const handleAddGlossary = (segment: SubtitleSegment) => {
    if (!segment.translated) return;
    void appendGlossary([`${segment.original.trim()} => ${segment.translated.trim()}`]);
  };
  const handleAddBookmark = async (segment: SubtitleSegment) => {
    try {
      await historyApi.addBookmark(segment.sessionId, segment.tsMs, segment.original.trim().slice(0, 40) || t("书签"));
      toast.success(t("已添加书签"));
      void queryClient.invalidateQueries({ queryKey: ["bookmarks", segment.sessionId] });
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("添加书签失败"), error: toErrorMessage(error) }));
    }
  };
  const toggleSessionSelect = (sessionId: number) => {
    setSelectedSessionIds((previous) => {
      const next = new Set(previous);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  };
  const toggleSelectMode = (next: boolean) => {
    setSelectMode(next);
    if (!next) setSelectedSessionIds(new Set());
  };
  const requestMerge = () => {
    if (selectedSessionIds.size >= 2) setDialog({ kind: "merge", sessionIds: [...selectedSessionIds] });
  };
  const confirmDialog = async () => {
    if (!dialog) return;
    if (dialog.kind === "export") {
      if (dialog.scope === "session") {
        if (!selectedSession) return;
        const startedAt = Date.parse(selectedSession.startedAt);
        const options: historyApi.ExportOptions = { variant: dialog.config.variant };
        if (dialog.config.startSec.trim() !== "" && Number.isFinite(startedAt)) options.startMs = startedAt + Math.round(Number(dialog.config.startSec) * 1000);
        if (dialog.config.endSec.trim() !== "" && Number.isFinite(startedAt)) options.endMs = startedAt + Math.round(Number(dialog.config.endSec) * 1000);
        if ((await exportSession(selectedSession.id, dialog.config.format, options)) !== "error") setDialog(null);
      } else if (dialog.scope === "selected") {
        if (selectedSessionIds.size >= 1) await handleExportSessions([...selectedSessionIds], dialog.config);
      } else if ((await exportLibrary(dialog.config.format, dialog.config.variant)) !== "error") setDialog(null);
    } else if (dialog.kind === "clear") {
      if (reject(sessionRunning, CLEAR_MSG) || (await clearAll())) setDialog(null);
    } else if (dialog.kind === "session") {
      if (reject(dialog.session.id === activeSessionId, ACTIVE_MSG) || (await removeSession(dialog.session.id))) setDialog(null);
    } else if (dialog.kind === "retranslate") {
      const count = await retranslateSession(dialog.session.id, dialog.onlyFailed);
      if (count !== null) setDialog(null);
    } else if (dialog.kind === "split") {
      await handleSplit(dialog.session, dialog.segment);
    } else if (dialog.kind === "merge") {
      await handleMerge(dialog.sessionIds, null);
    } else if (dialog.kind === "deleteSessions") {
      await handleDeleteSessions(dialog.sessionIds);
    } else if (dialog.kind === "deleteSegments") {
      if (reject(dialog.sessionId === activeSessionId, ACTIVE_MSG)) { setDialog(null); return; }
      if (batchPending) return;
      setBatchPending(true);
      const count = await deleteSegments(dialog.sessionId, dialog.segmentIds);
      setBatchPending(false);
      if (count !== null) {
        setSegmentSelected((previous) => {
          const next = new Set(previous);
          for (const id of dialog.segmentIds) next.delete(id);
          return next;
        });
        setDialog(null);
      }
    } else if (dialog.kind === "segment") {
      if (reject(dialog.segment.sessionId === activeSessionId, ACTIVE_MSG)) setDialog(null);
      else {
        const result = await deleteSegment(dialog.segment.sessionId, dialog.segment.id);
        if (result.ok) setDialog(null);
        else setDialog({ ...dialog, error: toErrorMessage(result.error) });
      }
    }
  };
  const seekToTs = (tsMs: number) => {
    const audio = audioRef.current;
    if (!audio || !selectedSession) return;
    const startedAt = Date.parse(selectedSession.startedAt);
    const offsetSeconds = Number.isFinite(startedAt) ? (tsMs - startedAt) / 1000 : 0;
    try {
      audio.currentTime = Math.max(0, offsetSeconds);
      void audio.play().catch(() => undefined);
    } catch { /* 音频尚未加载完成时忽略本次跳转 */ }
  };
  const seekToSegment = (segment: SubtitleSegment) => {
    setSeekedSegmentId(segment.id);
    seekToTs(segment.tsMs);
  };
  const handleCopyAll = async () => { if (segments.length > 0) await copyToClipboard(formatSegmentsForCopy(segments), t); };
  const handleToggleSelectedFavorite = () => { if (selectedSession) void toggleFavorite(selectedSession.id, !selectedSession.favorite); };
  const exportingCurrent = selectedSession !== null && exportingId === selectedSession.id;
  const exportPending = dialog?.kind === "export" ? (dialog.scope === "session" ? exportingCurrent : dialog.scope === "selected" ? batchPending : isExportingLibrary) : false;
  const hasSessions = totalSessions > 0;
  const hasActiveQuery = searching || search.trim() !== "" || favoritesOnly || filterActive;
  const selectedSessionActive = selectedSession !== null && selectedSession.id === activeSessionId;
  const segmentDeleteDisabled = selectedSessionActive || deletingSegmentId !== null;
  const retranslating = selectedSession !== null && retranslatingId === selectedSession.id;
  const confirmDialogCopy = dialog === null ? null
    : dialog.kind === "retranslate"
      ? { title: dialog.onlyFailed ? "仅重试失败段" : "重新翻译全部", description: dialog.onlyFailed ? "将重新翻译该会话中所有失败的字幕段，可能需要一些时间。" : "将重新翻译该会话的全部字幕段，可能需要一些时间。", confirmLabel: "确认重新翻译" }
      : dialog.kind === "split"
        ? { title: "拆分会话", description: "将从所选字幕段开始，把该字幕段及其后的字幕移动到新会话；原会话保留前面的字幕，录音不会拆分。", confirmLabel: "确认拆分" }
        : dialog.kind === "deleteSessions"
          ? { title: t("删除所选会话"), description: t("将删除所选的 {count} 个会话及其全部字幕记录，此操作不可撤销。", { count: dialog.sessionIds.length }), confirmLabel: "确认删除" }
          : dialog.kind === "deleteSegments"
            ? { title: t("删除所选字幕"), description: t("将删除所选的 {count} 段字幕，此操作不可撤销。", { count: dialog.segmentIds.length }), confirmLabel: "确认删除" }
            : dialog.kind === "export" || dialog.kind === "merge" || dialog.kind === "tagSessions" ? null : CONFIRM_DIALOGS[dialog.kind];
  return (
    <div className="flex h-full min-h-0 flex-col pt-4">
      {isLoadingSessions ? <HistoryLoading /> : sessionsError && !hasSessions && !hasActiveQuery ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5"><ErrorPanel title={t("无法加载历史记录")} error={sessionsError} pending={isFetchingSessions} onRetry={() => void retrySessions()} /></div>
      ) : !hasSessions && !hasActiveQuery ? (
        <div className="panel mx-6 mb-5 min-h-0 flex-1 overflow-hidden"><EmptyHistory onOpenLive={onOpenLive} /></div>
      ) : (
        <div className="grid min-h-0 flex-1 gap-4 px-6 pb-5 md:grid-cols-[286px_minmax(0,1fr)]">
          <aside className="panel flex min-h-0 flex-col overflow-hidden">
            <SessionList history={history} resultsById={resultsById} search={search} onSearchChange={setSearch} favoritesOnly={favoritesOnly} onFavoritesOnlyChange={setFavoritesOnly} activeSessionId={activeSessionId} sessionRunning={sessionRunning} onRequestDelete={requestSessionDelete} onRequestClear={requestClear} tags={tagsQuery.data ?? []} tagsLoading={tagsQuery.isLoading} tagsError={tagsQuery.error} onRetryTags={() => void tagsQuery.refetch()} filterValue={filterValue} onFilterChange={setFilterValue} onClearSearch={() => setSearch("")} onClearFilters={() => { setFavoritesOnly(false); setFilterValue(EMPTY_FILTER); }} selectMode={selectMode} selectedSessionIds={selectedSessionIds} onToggleSelectMode={toggleSelectMode} onToggleSelectSession={toggleSessionSelect} onRequestMerge={requestMerge} onRequestExportSelected={requestExportSelected} onRequestTagSelected={requestTagSelected} onRequestDeleteSelected={requestDeleteSelected} onRequestImport={() => importInputRef.current?.click()} importing={importing} />
            {sessionsError && !searching ? <div className="pb-3"><InlineError label={t("刷新历史记录失败")} error={sessionsError} pending={isFetchingSessions} onRetry={() => void retrySessions()} /></div> : null}
          </aside>
          <section className={PANEL}>
            {selectedSession ? (
              <>
                <header className="flex shrink-0 flex-col gap-3 border-b border-line px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-primary"><FileText className="h-4 w-4" aria-hidden="true" /></span>
                      <div className="min-w-0"><SessionTitleEditor key={selectedSession.id} session={selectedSession} onRename={renameSession} />
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-muted">
                          {selectedSession.title?.trim() ? <span className="font-mono tabular-nums text-ink-faint">{formatDateTime(selectedSession.startedAt, locale)}</span> : null}
                          <span className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5">{`${t(languageLabel(selectedSession.sourceLang))} → ${t(languageLabel(selectedSession.targetLang))}`}</span>
                          <span className="tabular-nums">{t("{count} 条字幕", { count: selectedSession.segmentCount })}</span>
                        </div>
                        <div className="mt-1.5"><TagEditor key={`tags-${selectedSession.id}`} sessionId={selectedSession.id} tags={selectedSession.tags} /></div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="outline" size="sm" aria-label={selectedSession.favorite ? t("取消收藏会话") : t("收藏会话")} aria-pressed={selectedSession.favorite} disabled={favoritePendingId === selectedSession.id} onClick={handleToggleSelectedFavorite} className={cn(selectedSession.favorite && "text-warning-text hover:text-warning-text")}><Star aria-hidden="true" fill={selectedSession.favorite ? "currentColor" : "none"} />{selectedSession.favorite ? t("已收藏") : t("收藏")}</Button>
                      <Button variant="outline" size="sm" onClick={() => void handleCopyAll()} disabled={segments.length === 0}><Copy aria-hidden="true" />{t("复制全部")}</Button>
                      <Button variant="outline" size="sm" onClick={requestExport} disabled={exportingCurrent} aria-busy={exportingCurrent}>{exportingCurrent ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}{t("导出")}</Button>
                      <DropdownMenu
                        label={t("重新翻译")}
                        triggerContent={<>{retranslating ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}{t("重新翻译")}</>}
                        triggerVariant="outline" triggerSize="sm"
                        triggerDisabled={retranslating || segments.length === 0}
                        triggerBusy={retranslating}
                        items={[
                          { key: "failed", label: t("仅重试失败段"), icon: <RotateCcw aria-hidden="true" />, disabled: retranslating || failedCount === 0, onSelect: () => setDialog({ kind: "retranslate", session: selectedSession, onlyFailed: true }) },
                          { key: "all", label: t("重新翻译全部"), icon: <RefreshCw aria-hidden="true" />, disabled: retranslating || segments.length === 0, onSelect: () => setDialog({ kind: "retranslate", session: selectedSession, onlyFailed: false }) },
                        ]}
                      />
                      {retranslating ? <Button variant="outline" size="sm" onClick={() => void cancelRetranslate(selectedSession.id)}><X aria-hidden="true" />{t("取消重译")}</Button> : null}
                      <Button variant="outline" size="sm" aria-pressed={segmentSelectMode} disabled={selectedSessionActive} onClick={() => { if (segmentSelectMode) exitSegmentSelectMode(); else setSegmentSelectMode(true); }}><CheckSquare aria-hidden="true" />{t("选择字幕")}</Button>
                      <DropdownMenu
                        label={t("会话操作")}
                        triggerContent={<><MoreHorizontal aria-hidden="true" />{t("更多")}</>}
                        triggerVariant="outline" triggerSize="sm"
                        items={[
                          { key: "summary", label: t("摘要"), icon: <Sparkles aria-hidden="true" />, pressed: showSummary, onSelect: () => setShowSummary((value) => !value) },
                          { key: "glossary", label: t("术语候选"), icon: <BookPlus aria-hidden="true" />, disabled: segments.length === 0, onSelect: () => setShowGlossary(true) },
                          { key: "voiceprints", label: t("声纹库"), icon: <Mic2 aria-hidden="true" />, onSelect: () => setShowVoiceprints(true) },
                          { key: "speakers", label: t("重命名说话人"), icon: <Users aria-hidden="true" />, disabled: selectedSession.segmentCount === 0, onSelect: () => setShowSpeakers(true) },
                          { key: "replace", label: t("查找替换"), icon: <Search aria-hidden="true" />, onSelect: () => setShowReplace(true) },
                        ]}
                      />
                    </div>
                  </div>
                  {segmentSelectMode ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-[var(--surface-2)] px-3 py-2">
                      <span className="text-[11px] text-ink-muted">{t("已选 {count} 段", { count: segmentSelected.size })}</span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={() => setSegmentSelected(new Set(visibleSegments.map((segment) => segment.id)))}>{t("全选已加载")}</Button>
                        <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" disabled={segmentSelected.size === 0 || retranslating} aria-busy={retranslating} onClick={() => void handleRetranslateSelected()}>{retranslating ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("重译所选")}</Button>
                        <Button variant="outline" size="sm" className="h-7 px-2 text-[11px] text-destructive-text hover:bg-destructive/10 hover:text-destructive-text" disabled={segmentSelected.size === 0} onClick={requestDeleteSelectedSegments}>{t("删除所选")}</Button>
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={exitSegmentSelectMode}>{t("取消")}</Button>
                      </div>
                    </div>
                  ) : null}
                  {showSummary ? <SummaryPanel key={`summary-${selectedSession.id}`} session={selectedSession} onClose={() => setShowSummary(false)} /> : null}
                  {isLoadingAudioPath || audioPathError || audioPath ? (
                    <div className="flex flex-col gap-2 border-t border-line pt-3">
                      {isLoadingAudioPath ? (
                        <p role="status" className="flex items-center gap-2 text-[11.5px] text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在加载录音…")}</p>
                      ) : audioPathError ? (
                        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive-text">
                          <span>{t("{prefix}：{error}", { prefix: t("加载录音失败"), error: toErrorMessage(audioPathError) })}</span>
                          <Button variant="outline" size="sm" onClick={retryAudioPath}><RefreshCw aria-hidden="true" />{t("重试")}</Button>
                        </div>
                      ) : audioPath ? (
                        <>
                          <div className="flex flex-wrap items-center gap-3">
                            <audio ref={audioRef} controls src={convertFileSrc(audioPath)} aria-label={t("会话音频回放")} className="h-8 w-full max-w-[280px]" />
                            <Button variant="outline" size="sm" onClick={() => void handleExportAudio()} disabled={audioExportPending} aria-busy={audioExportPending}>{audioExportPending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}{t("导出录音")}</Button>
                            <span className="text-[11px] text-ink-faint">{t("点击字幕可跳转到对应音频")}</span>
                          </div>
                          <SessionBookmarks sessionId={selectedSession.id} onJump={seekToTs} />
                        </>
                      ) : null}
                    </div>
                  ) : null}
                  {segments.length > 0 && showFailedFilter ? (
                    <SegmentedField label={t("字幕筛选")} value={segmentFilter} options={[{ value: "all" as const, label: t("全部") }, { value: "failed" as const, label: t("仅看失败 ({count})", { count: failedCount }) }]} onChange={(value) => setFailedFilterId(value === "failed" ? selectedId : null)} className="w-fit" />
                  ) : null}
                </header>
                <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
                  {isLoadingSegments ? (
                    <div role="status" className="flex items-center justify-center gap-2 py-12 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在加载字幕…")}</div>
                  ) : segmentsError && segments.length === 0 ? (
                    <div className="p-5"><ErrorPanel title={t("无法加载字幕记录")} error={segmentsError} pending={isFetchingSegments} onRetry={() => void retrySegments()} /></div>
                  ) : segments.length === 0 ? (
                    <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 px-6 text-center">
                      <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-[var(--surface-2)] text-ink-faint"><FileText className="h-5 w-5" aria-hidden="true" /></span>
                      <div><p className="text-[13px] font-medium text-ink">{t("该会话没有字幕记录")}</p><p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-ink-muted">{t("识别与翻译结果会逐条保存在这里。")}</p></div></div>
                  ) : (
                    <div className="flex flex-col">
                      {segmentsError ? <InlineError label={t("刷新字幕记录失败")} error={segmentsError} pending={isFetchingSegments} onRetry={() => void retrySegments()} /> : null}
                      {visibleSegments.length === 0 ? <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 px-6 text-center"><p className="text-[13px] font-medium text-ink">{t("该会话没有翻译失败的字幕")}</p></div> : (
                        <ol aria-label={t("字幕记录")} className="relative w-full" style={{ height: `${rowVirtualizer.getTotalSize()}px` }}>
                          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                            const segment = visibleSegments[virtualRow.index];
                            if (!segment) return null;
                            const showLang = virtualRow.index === 0 || segment.detectedLang !== visibleSegments[virtualRow.index - 1]?.detectedLang;
                            return (
                              <SegmentRow
                                key={segment.id}
                                measureRef={rowVirtualizer.measureElement}
                                dataIndex={virtualRow.index}
                                style={{ transform: `translateY(${virtualRow.start}px)` }}
                                segment={segment}
                                showLang={showLang}
                                highlighted={matchedIds.has(segment.id)}
                                retrying={segment.translated === null && (retryingIds.has(segment.id) || retranslating)}
                                onRetry={segment.translated === null && !segment.translationSkipped ? () => void retrySegment(segment.id) : undefined}
                                deleteDisabled={segmentDeleteDisabled}
                                active={selectedSessionActive}
                                selectable={segmentSelectMode}
                                selected={segmentSelected.has(segment.id)}
                                onToggleSelect={() => toggleSegmentSelect(segment.id)}
                                onDelete={() => requestSegmentDelete(segment)}
                                onEdit={() => setEditSegment(segment)}
                                onAddGlossary={() => handleAddGlossary(segment)}
                                onAddBookmark={() => void handleAddBookmark(segment)}
                                onSplit={() => { if (!reject(selectedSessionActive, ACTIVE_MSG)) setDialog({ kind: "split", session: selectedSession, segment }); }}
                                seekable={audioPath !== null}
                                current={seekedSegmentId === segment.id}
                                onSeek={() => seekToSegment(segment)}
                              />
                            );
                          })}
                        </ol>
                      )}
                      {hasMore ? (
                        <div className="flex justify-center border-t border-line px-5 py-4"><Button variant="outline" size="sm" onClick={() => void loadMore()} disabled={isLoadingMore} aria-busy={isLoadingMore}>{isLoadingMore ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("加载更多")}</Button></div>
                      ) : null}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 p-6 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-[var(--surface-2)] text-ink-faint"><Search className="h-5 w-5" aria-hidden="true" /></span>
                <p className="text-[13px] font-medium text-ink">{t("没有符合条件的会话")}</p>
                <p className="max-w-xs text-xs leading-relaxed text-ink-muted">{t("请调整搜索关键词或筛选条件。")}</p>
              </div>
            )}
          </section>
        </div>
      )}
      <input ref={importInputRef} type="file" accept=".srt,.vtt,.json" className="hidden" aria-label={t("导入字幕文件")} onChange={(event) => void handleImportFile(event)} />
      {dialog?.kind === "export" ? (
        <ExportDialogEx open scope={dialog.scope} onScopeChange={(scope) => setDialog({ ...dialog, scope })} canExportSelected={selectedSessionIds.size > 0} selectedCount={selectedSessionIds.size} config={dialog.config} onChange={(config) => setDialog({ ...dialog, config })} pending={exportPending} onClose={() => setDialog(null)} onConfirm={() => void confirmDialog()} />
      ) : dialog?.kind === "merge" ? (
        <MergeDialog count={dialog.sessionIds.length} pending={actionPending} onClose={() => setDialog(null)} onConfirm={(title) => void handleMerge(dialog.sessionIds, title)} />
      ) : dialog?.kind === "tagSessions" ? (
        <SessionTagsDialog count={dialog.sessionIds.length} pending={batchPending} onClose={() => setDialog(null)} onConfirm={(tags) => void handleSetTags(dialog.sessionIds, tags)} />
      ) : dialog && confirmDialogCopy ? (
        <ActionDialog open onClose={() => setDialog(null)} title={t(confirmDialogCopy.title)} description={t(confirmDialogCopy.description)} confirmLabel={t(confirmDialogCopy.confirmLabel)} confirmIcon={dialog.kind === "retranslate" ? <RefreshCw aria-hidden="true" /> : dialog.kind === "split" ? <Scissors aria-hidden="true" /> : <Trash2 aria-hidden="true" />} destructive={dialog.kind !== "retranslate" && dialog.kind !== "split"} pending={dialog.kind === "clear" ? isClearing : dialog.kind === "session" ? deletingId !== null : dialog.kind === "segment" ? deletingSegmentId !== null : dialog.kind === "split" ? actionPending : dialog.kind === "deleteSessions" || dialog.kind === "deleteSegments" ? batchPending : retranslatingId !== null} error={dialog.kind === "segment" ? dialog.error : null} onConfirm={() => void confirmDialog()} />
      ) : null}
      {editSegment ? <EditSegmentDialog segment={editSegment} pending={editPending} onClose={() => setEditSegment(null)} onSave={(patch) => void handleSaveEdit(patch)} /> : null}
      {showGlossary && selectedSession ? <GlossaryCandidatesDialog sessionId={selectedSession.id} onClose={() => setShowGlossary(false)} /> : null}
      {showVoiceprints ? <VoiceprintsDialog segments={segments} onClose={() => setShowVoiceprints(false)} /> : null}
      {showSpeakers && selectedSession ? <SpeakerRenameDialog sessionId={selectedSession.id} onClose={() => setShowSpeakers(false)} /> : null}
      {showReplace && selectedSession ? <FindReplaceDialog sessionId={selectedSession.id} onClose={() => setShowReplace(false)} /> : null}
    </div>
  );
}
