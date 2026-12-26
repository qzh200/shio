import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Copy,
  Download,
  FileText,
  History,
  Languages,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Search,
  Star,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { formatDateTime } from "@/lib/format";
import { languageLabel } from "@/lib/languages";
import { cn } from "@/lib/utils";
import type {
  ExportFormat,
  SessionSearchResult,
  SessionSummary,
  SubtitleSegment,
} from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { TranscriptItem } from "@/components/transcript/TranscriptItem";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  copyToClipboard,
  formatSegmentForCopy,
  formatSegmentsForCopy,
} from "@/lib/clipboard";
import { groupSessionsByDay } from "./sessionGroups";
import { useDebouncedValue } from "./useDebouncedValue";
import { useHistory } from "./useHistory";

const SEARCH_DEBOUNCE_MS = 250;
const EMPTY_MATCHES: SubtitleSegment[] = [];

const EXPORT_FORMATS: { value: ExportFormat; label: string; hint: string }[] = [
  { value: "md", label: "Markdown (.md)", hint: "保留标题、语言与逐行双语字幕" },
  { value: "srt", label: "SRT 字幕 (.srt)", hint: "通用播放器字幕，时间相对会话开始" },
  { value: "vtt", label: "WebVTT (.vtt)", hint: "网页视频字幕格式" },
];

function HistoryLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      className="grid min-h-0 flex-1 gap-4 px-6 pb-5 md:grid-cols-[286px_minmax(0,1fr)]"
    >
      <div className="panel flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2 text-[13px] text-ink-muted">
          <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
          正在加载历史记录…
        </div>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
      <div className="panel flex flex-col gap-4 p-5">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-3 w-56" />
        <Skeleton className="mt-2 h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    </div>
  );
}

interface ErrorPanelProps {
  title: string;
  error: unknown;
  pending: boolean;
  onRetry: () => void;
}

function ErrorPanel({ title, error, pending, onRetry }: ErrorPanelProps) {
  return (
    <div role="alert" className="panel w-full max-w-lg p-5">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive-text">
          <TriangleAlert className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 space-y-1">
          <p className="text-[13px] font-semibold text-ink">{title}</p>
          <p className="break-words text-xs leading-relaxed text-ink-muted">
            {toErrorMessage(error)}
          </p>
        </div>
      </div>
      <Button
        className="mt-4"
        variant="outline"
        size="sm"
        onClick={onRetry}
        disabled={pending}
        aria-busy={pending}
      >
        <RefreshCw className={pending ? "animate-spin" : undefined} aria-hidden="true" />
        重试
      </Button>
    </div>
  );
}

function InlineError({
  label,
  error,
  pending,
  onRetry,
}: {
  label: string;
  error: unknown;
  pending: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-2.5 text-xs"
    >
      <div className="flex min-w-0 items-start gap-2">
        <TriangleAlert
          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive-text"
          aria-hidden="true"
        />
        <p className="break-words text-ink-muted">
          <span className="font-medium text-destructive-text">{label}</span>：{toErrorMessage(error)}
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry} disabled={pending} aria-busy={pending}>
        <RefreshCw className={pending ? "animate-spin" : undefined} aria-hidden="true" />
        重试
      </Button>
    </div>
  );
}

function EmptyHistory() {
  return (
    <div className="relative flex h-full min-h-[320px] flex-col items-center justify-center gap-4 px-6 text-center">
      <div aria-hidden="true" className="grid-noise pointer-events-none absolute inset-0 opacity-50" />
      <span
        data-testid="history-empty-icon"
        className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-line-strong bg-[var(--surface-2)] text-ink-muted shadow-panel"
      >
        <History className="h-6 w-6" aria-hidden="true" />
      </span>
      <div className="relative">
        <p className="text-sm font-semibold text-ink">还没有历史记录</p>
        <p className="mx-auto mt-1.5 max-w-sm text-xs leading-relaxed text-ink-muted">
          完成一次翻译会话后，会话摘要、逐行字幕与导出文件会显示在这里。
        </p>
      </div>
    </div>
  );
}

/** 搜索命中片段：优先展示包含关键字的字段，否则回退到原文。 */
function matchSnippet(match: SubtitleSegment, query: string): string {
  const needle = query.trim().toLowerCase();
  const translated = match.translated?.trim();
  if (translated && needle.length > 0 && translated.toLowerCase().includes(needle)) {
    return translated;
  }
  return match.original;
}

function SessionListItem({
  session,
  selected,
  active,
  searching,
  matchCount,
  snippet,
  favoritePending,
  onSelect,
  onRequestDelete,
  onToggleFavorite,
}: {
  session: SessionSummary;
  selected: boolean;
  active: boolean;
  searching: boolean;
  matchCount: number;
  snippet: string | null;
  favoritePending: boolean;
  onSelect: (sessionId: number) => void;
  onRequestDelete: (session: SessionSummary) => void;
  onToggleFavorite: (session: SessionSummary) => void;
}) {
  const dateLabel = formatDateTime(session.startedAt);
  const title = session.title?.trim() || null;
  const preview = session.preview?.trim();
  const favorited = session.favorite;

  return (
    <li className="group relative">
      <button
        type="button"
        onClick={() => onSelect(session.id)}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "flex w-full flex-col gap-1.5 rounded-xl border px-3 py-2.5 pr-[68px] text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60",
          selected
            ? "border-primary/25 bg-accent-soft shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
            : "border-transparent hover:bg-[var(--surface-2)]",
        )}
      >
        <span className="flex items-start justify-between gap-2">
          <span
            className={cn(
              "min-w-0 truncate text-[12.5px] font-medium leading-5",
              selected ? "text-ink" : "text-ink/90",
            )}
          >
            {title ?? dateLabel}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {active ? (
              <Badge variant="success">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-success motion-safe:animate-pulse"
                />
                进行中
              </Badge>
            ) : null}
            {searching ? <Badge variant="outline">{`${matchCount} 处匹配`}</Badge> : null}
            <span className="font-mono text-[10.5px] tabular-nums text-ink-faint">
              {session.segmentCount} 段
            </span>
          </span>
        </span>

        {title ? (
          <span className="font-mono text-[10.5px] tabular-nums text-ink-muted">{dateLabel}</span>
        ) : null}

        {snippet !== null ? (
          <span
            className={cn(
              "line-clamp-2 text-[12px] leading-relaxed",
              selected ? "text-ink" : "text-ink/80",
            )}
          >
            {snippet}
          </span>
        ) : (
          <span
            className={cn(
              "line-clamp-2 text-[12.5px] leading-relaxed",
              preview ? (selected ? "text-ink" : "text-ink/85") : "text-ink-faint",
            )}
          >
            {preview ? preview : "（无识别内容）"}
          </span>
        )}
      </button>

      <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={favorited ? "取消收藏会话" : "收藏会话"}
              aria-pressed={favorited}
              disabled={favoritePending}
              onClick={(event) => {
                event.stopPropagation();
                onToggleFavorite(session);
              }}
              className={cn(
                "shrink-0 hover:bg-[var(--surface-2)]",
                favorited
                  ? "text-warning-text hover:text-warning-text"
                  : "text-ink-faint hover:text-ink md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:group-focus-within:opacity-100 md:focus-visible:opacity-100",
              )}
            >
              <Star aria-hidden="true" fill={favorited ? "currentColor" : "none"} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{favorited ? "取消收藏" : "收藏会话"}</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <span
              tabIndex={active ? 0 : -1}
              aria-label={active ? "会话进行中，请先停止后再删除" : undefined}
              className={cn(
                "rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
                !active &&
                  "md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:group-focus-within:opacity-100",
              )}
            >
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`删除会话 ${dateLabel}`}
                disabled={active}
                onClick={() => onRequestDelete(session)}
                className="text-ink-faint hover:bg-destructive/10 hover:text-destructive-text disabled:text-ink-faint/40"
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {active ? "会话进行中，请先停止后再删除" : "删除会话"}
          </TooltipContent>
        </Tooltip>
      </div>
    </li>
  );
}

function SessionList({
  sessions,
  resultsById,
  searching,
  search,
  onSearchChange,
  favoritesOnly,
  onFavoritesOnlyChange,
  selectedId,
  activeSessionId,
  onSelect,
  onRequestDelete,
  onToggleFavorite,
  favoritePendingId,
  hasSessions,
  sessionRunning,
  clearingHistory,
  clearDisabled,
  onRequestClear,
  isLoadingSearch,
  isFetchingSearch,
  searchError,
  onRetrySearch,
}: {
  sessions: SessionSummary[];
  resultsById: Map<number, SessionSearchResult>;
  searching: boolean;
  search: string;
  onSearchChange: (value: string) => void;
  favoritesOnly: boolean;
  onFavoritesOnlyChange: (favoritesOnly: boolean) => void;
  selectedId: number | null;
  activeSessionId: number | null;
  onSelect: (sessionId: number) => void;
  onRequestDelete: (session: SessionSummary) => void;
  onToggleFavorite: (session: SessionSummary) => void;
  favoritePendingId: number | null;
  hasSessions: boolean;
  sessionRunning: boolean;
  clearingHistory: boolean;
  clearDisabled: boolean;
  onRequestClear: () => void;
  isLoadingSearch: boolean;
  isFetchingSearch: boolean;
  searchError: unknown;
  onRetrySearch: () => void;
}) {
  const groups = useMemo(
    () => (searching ? [] : groupSessionsByDay(sessions)),
    [searching, sessions],
  );

  const renderItem = (session: SessionSummary) => {
    const result = resultsById.get(session.id);
    const matches = result?.matches ?? EMPTY_MATCHES;
    const firstMatch = matches[0];
    return (
      <SessionListItem
        key={session.id}
        session={session}
        selected={session.id === selectedId}
        active={session.id === activeSessionId}
        searching={searching}
        matchCount={result?.matchCount ?? 0}
        snippet={firstMatch ? matchSnippet(firstMatch, search) : null}
        favoritePending={favoritePendingId === session.id}
        onSelect={onSelect}
        onRequestDelete={onRequestDelete}
        onToggleFavorite={onToggleFavorite}
      />
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-[13px] font-semibold text-ink">会话列表</h2>
          <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-faint">
            {sessions.length} 条
          </span>
        </div>
        {hasSessions ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={sessionRunning ? 0 : -1}
                aria-label={sessionRunning ? "会话进行中，请先停止后再清空历史" : undefined}
                className="shrink-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-ink-muted hover:bg-destructive/10 hover:text-destructive-text"
                  onClick={onRequestClear}
                  disabled={clearDisabled}
                >
                  {clearingHistory ? (
                    <LoaderCircle className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Trash2 aria-hidden="true" />
                  )}
                  清空历史
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {sessionRunning ? "会话进行中，请先停止后再清空历史" : "清空全部历史会话"}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </header>

      <div className="shrink-0 px-3 pb-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            aria-label="搜索会话"
            placeholder="搜索标题、字幕、日期或语言…"
            className="h-8 w-full rounded-lg border border-line bg-[var(--surface-2)] pl-8 pr-8 text-xs text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-faint focus:border-primary/60 focus:ring-[3px] focus:ring-primary/15"
          />
          {searching && isFetchingSearch && !isLoadingSearch ? (
            <LoaderCircle
              className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-ink-faint"
              aria-hidden="true"
            />
          ) : null}
        </div>
      </div>

      <div className="shrink-0 px-3 pb-3">
        <div role="group" aria-label="会话筛选" className="segmented flex w-full">
          <button
            type="button"
            aria-pressed={!favoritesOnly}
            onClick={() => onFavoritesOnlyChange(false)}
            className="segmented-item flex-1 justify-center"
          >
            全部
          </button>
          <button
            type="button"
            aria-pressed={favoritesOnly}
            onClick={() => onFavoritesOnlyChange(true)}
            className="segmented-item flex-1 justify-center"
          >
            收藏
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {searching && searchError ? (
          <InlineError
            label="搜索会话失败"
            error={searchError}
            pending={isFetchingSearch}
            onRetry={onRetrySearch}
          />
        ) : searching && isLoadingSearch ? (
          <div
            role="status"
            className="flex items-center justify-center gap-2 py-8 text-xs text-ink-muted"
          >
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            正在搜索…
          </div>
        ) : sessions.length === 0 ? (
          <p className="px-3 py-8 text-center text-xs text-ink-muted">
            {searching
              ? favoritesOnly
                ? "没有匹配的收藏会话"
                : "没有匹配的会话"
              : favoritesOnly
                ? "还没有收藏的会话"
                : "暂无会话"}
          </p>
        ) : (
          <ul aria-label="历史会话" className="flex flex-col gap-1">
            {searching
              ? sessions.map(renderItem)
              : groups.map((group) => (
                  <Fragment key={group.key}>
                    <li className="px-3 pb-0.5 pt-2 text-[10.5px] font-medium tracking-wide text-ink-faint first:pt-1">
                      {group.label}
                    </li>
                    {group.sessions.map(renderItem)}
                  </Fragment>
                ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function SessionTitleEditor({
  session,
  onRename,
}: {
  session: SessionSummary;
  onRename: (sessionId: number, title: string | null) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(session.title ?? "");
  const [saving, setSaving] = useState(false);
  const skipBlurRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const displayTitle = session.title?.trim() || formatDateTime(session.startedAt);

  useEffect(() => {
    if (!editing) return;
    const input = inputRef.current;
    input?.focus();
    input?.select();
  }, [editing]);

  // 保存失败后输入框解除 disabled，此effect负责把焦点还给输入框。
  useEffect(() => {
    if (!editing || saving) return;
    inputRef.current?.focus();
  }, [editing, saving]);

  const startEditing = () => {
    setDraft(session.title ?? "");
    skipBlurRef.current = false;
    setEditing(true);
  };

  const cancelEditing = () => {
    skipBlurRef.current = true;
    setEditing(false);
  };

  const commit = async () => {
    const normalized = draft.trim() === "" ? null : draft.trim();
    if (normalized === (session.title ?? null)) {
      setEditing(false);
      return;
    }
    setSaving(true);
    const ok = await onRename(session.id, normalized);
    setSaving(false);
    if (ok) {
      setEditing(false);
    }
  };

  if (editing) {
    return (
      <div className="flex min-w-0 items-center gap-1.5">
        <Input
          ref={inputRef}
          aria-label="会话标题"
          value={draft}
          maxLength={80}
          disabled={saving}
          placeholder="输入会话标题"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === "Escape") {
              event.preventDefault();
              cancelEditing();
            }
          }}
          onBlur={() => {
            if (skipBlurRef.current) {
              skipBlurRef.current = false;
              return;
            }
            void commit();
          }}
          className="h-8 w-64 max-w-full text-[13px] font-semibold"
        />
        {saving ? (
          <LoaderCircle
            className="h-3.5 w-3.5 shrink-0 animate-spin text-ink-faint"
            aria-hidden="true"
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-1">
      <h2 className="min-w-0 truncate text-[13px] font-semibold text-ink" title={displayTitle}>
        {displayTitle}
      </h2>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="重命名会话"
        onClick={startEditing}
        className="shrink-0 text-ink-faint hover:text-ink"
      >
        <Pencil aria-hidden="true" />
      </Button>
    </div>
  );
}

function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  pending,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  pending: boolean;
  error?: string | null;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onOpenChange(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs leading-relaxed text-destructive-text"
          >
            {error}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={onConfirm}
            disabled={pending}
            aria-busy={pending}
          >
            {pending ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 aria-hidden="true" />
            )}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ExportDialog({
  open,
  onOpenChange,
  format,
  onFormatChange,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  format: ExportFormat;
  onFormatChange: (format: ExportFormat) => void;
  pending: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onOpenChange(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>导出会话</DialogTitle>
          <DialogDescription>选择导出格式，确认后会打开系统保存对话框。</DialogDescription>
        </DialogHeader>
        <div role="group" aria-label="导出格式" className="flex flex-col gap-1.5">
          {EXPORT_FORMATS.map((option) => {
            const selected = option.value === format;
            return (
              <button
                key={option.value}
                type="button"
                aria-label={option.label}
                aria-pressed={selected}
                disabled={pending}
                onClick={() => onFormatChange(option.value)}
                className={cn(
                  "flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50",
                  selected
                    ? "border-primary/35 bg-accent-soft"
                    : "border-line hover:bg-[var(--surface-2)]",
                )}
              >
                <span className="text-[13px] font-medium text-ink">{option.label}</span>
                <span className="text-[11px] leading-relaxed text-ink-muted">{option.hint}</span>
              </button>
            );
          })}
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button size="sm" onClick={onConfirm} disabled={pending} aria-busy={pending}>
            {pending ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
            导出
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function HistoryPage() {
  const { state: pipelineState } = usePipeline();
  const sessionRunning = pipelineState.running;
  const activeSessionId = sessionRunning ? pipelineState.sessionId : null;

  const [search, setSearch] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const debouncedSearch = useDebouncedValue(search, SEARCH_DEBOUNCE_MS);
  const history = useHistory({
    live: sessionRunning,
    search: debouncedSearch,
    favoritesOnly,
  });
  const [deleteTarget, setDeleteTarget] = useState<SessionSummary | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [exportTargetId, setExportTargetId] = useState<number | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("md");
  const [deleteSegmentTarget, setDeleteSegmentTarget] = useState<SubtitleSegment | null>(null);
  const [segmentDeleteError, setSegmentDeleteError] = useState<string | null>(null);
  const [filterState, setFilterState] = useState<{
    sessionId: number | null;
    value: "all" | "failed";
  }>({ sessionId: null, value: "all" });

  const {
    searching,
    sessions,
    totalSessions,
    searchResults,
    isLoadingSessions,
    isFetchingSessions,
    sessionsError,
    retrySessions,
    isLoadingSearch,
    isFetchingSearch,
    searchError,
    retrySearch,
    selectedId,
    selectedSession,
    selectSession,
    segments,
    isLoadingSegments,
    isFetchingSegments,
    segmentsError,
    retrySegments,
    hasMore,
    isLoadingMore,
    loadMore,
    deletingId,
    isClearing,
    exportingId,
    removeSession,
    clearAll,
    exportSession,
    renameSession,
    retryingIds,
    retrySegment,
    favoritePendingId,
    toggleFavorite,
    deletingSegmentId,
    deleteSegment,
  } = history;

  const resultsById = useMemo(
    () => new Map(searchResults.map((result) => [result.session.id, result])),
    [searchResults],
  );
  const selectedResult = selectedId !== null ? resultsById.get(selectedId) : undefined;
  const matchedSegments = searching ? (selectedResult?.matches ?? EMPTY_MATCHES) : EMPTY_MATCHES;
  const matchedIds = useMemo(
    () => new Set(matchedSegments.map((segment) => segment.id)),
    [matchedSegments],
  );
  const firstMatchId = matchedSegments[0]?.id ?? null;

  const failedCount = useMemo(
    () => segments.filter((segment) => segment.translated === null).length,
    [segments],
  );

  // 搜索时不应用失败筛选；失败筛选激活后即使失败数归零也保留控件（仅看失败 (0)）以便切回全部。
  const failedFilterActive =
    !searching && filterState.sessionId === selectedId && filterState.value === "failed";
  const showFailedFilter = !searching && (failedCount > 0 || failedFilterActive);
  const segmentFilter: "all" | "failed" =
    showFailedFilter && failedFilterActive ? "failed" : "all";
  const setSegmentFilter = (value: "all" | "failed") =>
    setFilterState({ sessionId: selectedId, value });

  const visibleSegments = useMemo(
    () =>
      segmentFilter === "failed"
        ? segments.filter((segment) => segment.translated === null)
        : segments,
    [segmentFilter, segments],
  );

  // 搜索结果中首个命中的字幕滚动到可视区域（jsdom 未实现 scrollIntoView 时跳过）。
  useEffect(() => {
    if (firstMatchId === null || isLoadingSegments) return;
    const element = document.querySelector<HTMLElement>(`[data-segment-id="${firstMatchId}"]`);
    if (element && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [firstMatchId, selectedId, isLoadingSegments]);

  // 进行中的会话仍在写入数据库，删除会话行会让后续字幕落库外键失败，必须阻止。
  const handleDeleteRequest = (session: SessionSummary) => {
    if (session.id === activeSessionId) {
      toast.error("会话进行中，请先停止后再删除");
      return;
    }
    setDeleteTarget(session);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    if (deleteTarget.id === activeSessionId) {
      toast.error("会话进行中，请先停止后再删除");
      setDeleteTarget(null);
      return;
    }
    const removed = await removeSession(deleteTarget.id);
    if (removed) setDeleteTarget(null);
  };

  const handleClearRequest = () => {
    if (sessionRunning) {
      toast.error("会话进行中，请先停止后再清空");
      return;
    }
    setClearOpen(true);
  };

  const handleClearConfirm = async () => {
    if (sessionRunning) {
      toast.error("会话进行中，请先停止后再清空");
      setClearOpen(false);
      return;
    }
    const cleared = await clearAll();
    if (cleared) setClearOpen(false);
  };

  const handleExportRequest = () => {
    if (!selectedSession) return;
    setExportFormat("md");
    setExportTargetId(selectedSession.id);
  };

  const handleExportConfirm = async () => {
    if (exportTargetId === null) return;
    const outcome = await exportSession(exportTargetId, exportFormat);
    if (outcome !== "error") setExportTargetId(null);
  };

  const handleCopyAll = async () => {
    if (segments.length === 0) return;
    await copyToClipboard(formatSegmentsForCopy(segments));
  };

  const handleToggleFavorite = (session: SessionSummary) => {
    void toggleFavorite(session.id, !session.favorite);
  };

  const handleToggleSelectedFavorite = () => {
    if (!selectedSession) return;
    void toggleFavorite(selectedSession.id, !selectedSession.favorite);
  };

  const handleSegmentDeleteRequest = (segment: SubtitleSegment) => {
    if (segment.sessionId === activeSessionId) {
      toast.error("会话进行中，请先停止后再删除");
      return;
    }
    setSegmentDeleteError(null);
    setDeleteSegmentTarget(segment);
  };

  const handleSegmentDeleteConfirm = async () => {
    if (!deleteSegmentTarget) return;
    if (deleteSegmentTarget.sessionId === activeSessionId) {
      toast.error("会话进行中，请先停止后再删除");
      setDeleteSegmentTarget(null);
      setSegmentDeleteError(null);
      return;
    }
    const result = await deleteSegment(deleteSegmentTarget.sessionId, deleteSegmentTarget.id);
    if (result.ok) {
      setDeleteSegmentTarget(null);
      setSegmentDeleteError(null);
    } else {
      setSegmentDeleteError(toErrorMessage(result.error));
    }
  };

  const exporting = exportTargetId !== null && exportingId === exportTargetId;
  const hasSessions = totalSessions > 0;
  const selectedSessionActive =
    selectedSession !== null && selectedSession.id === activeSessionId;
  const segmentDeleteDisabled = selectedSessionActive || deletingSegmentId !== null;

  return (
    <div className="flex h-full min-h-0 flex-col pt-4">
      {isLoadingSessions ? (
        <HistoryLoading />
      ) : sessionsError && !hasSessions ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5">
          <ErrorPanel
            title="无法加载历史记录"
            error={sessionsError}
            pending={isFetchingSessions}
            onRetry={() => void retrySessions()}
          />
        </div>
      ) : !hasSessions && !searching ? (
        <div className="panel mx-6 mb-5 min-h-0 flex-1 overflow-hidden">
          <EmptyHistory />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 gap-4 px-6 pb-5 md:grid-cols-[286px_minmax(0,1fr)]">
          <aside className="panel flex min-h-0 flex-col overflow-hidden">
            <SessionList
              sessions={sessions}
              resultsById={resultsById}
              searching={searching}
              search={search}
              onSearchChange={setSearch}
              favoritesOnly={favoritesOnly}
              onFavoritesOnlyChange={setFavoritesOnly}
              selectedId={selectedId}
              activeSessionId={activeSessionId}
              onSelect={selectSession}
              onRequestDelete={handleDeleteRequest}
              onToggleFavorite={handleToggleFavorite}
              favoritePendingId={favoritePendingId}
              hasSessions={hasSessions}
              sessionRunning={sessionRunning}
              clearingHistory={isClearing}
              clearDisabled={sessionRunning || isClearing || deletingId !== null}
              onRequestClear={handleClearRequest}
              isLoadingSearch={isLoadingSearch}
              isFetchingSearch={isFetchingSearch}
              searchError={searchError}
              onRetrySearch={() => void retrySearch()}
            />
            {sessionsError && !searching ? (
              <div className="pb-3">
                <InlineError
                  label="刷新历史记录失败"
                  error={sessionsError}
                  pending={isFetchingSessions}
                  onRetry={() => void retrySessions()}
                />
              </div>
            ) : null}
          </aside>

          <section className="panel flex min-h-0 min-w-0 flex-col overflow-hidden">
            {selectedSession ? (
              <>
                <header className="flex shrink-0 flex-col gap-3 border-b border-line px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-primary">
                        <FileText className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <SessionTitleEditor
                          key={selectedSession.id}
                          session={selectedSession}
                          onRename={renameSession}
                        />
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-muted">
                          {selectedSession.title?.trim() ? (
                            <span className="font-mono tabular-nums text-ink-faint">
                              {formatDateTime(selectedSession.startedAt)}
                            </span>
                          ) : null}
                          <span className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5">
                            {`${languageLabel(selectedSession.sourceLang)} → ${languageLabel(
                              selectedSession.targetLang,
                            )}`}
                          </span>
                          <span className="tabular-nums">
                            {selectedSession.segmentCount} 条字幕
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={
                          selectedSession.favorite ? "取消收藏会话" : "收藏会话"
                        }
                        aria-pressed={selectedSession.favorite}
                        disabled={favoritePendingId === selectedSession.id}
                        onClick={handleToggleSelectedFavorite}
                        className={cn(
                          selectedSession.favorite && "text-warning-text hover:text-warning-text",
                        )}
                      >
                        <Star
                          aria-hidden="true"
                          fill={selectedSession.favorite ? "currentColor" : "none"}
                        />
                        {selectedSession.favorite ? "已收藏" : "收藏"}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleCopyAll()}
                        disabled={segments.length === 0}
                      >
                        <Copy aria-hidden="true" />
                        复制全部
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleExportRequest}
                        disabled={exporting}
                        aria-busy={exporting}
                      >
                        {exporting ? (
                          <LoaderCircle className="animate-spin" aria-hidden="true" />
                        ) : (
                          <Download aria-hidden="true" />
                        )}
                        导出
                      </Button>
                    </div>
                  </div>

                  {segments.length > 0 && showFailedFilter ? (
                    <div role="group" aria-label="字幕筛选" className="segmented w-fit">
                      <button
                        type="button"
                        aria-pressed={segmentFilter === "all"}
                        onClick={() => setSegmentFilter("all")}
                        className="segmented-item"
                      >
                        全部
                      </button>
                      <button
                        type="button"
                        aria-pressed={segmentFilter === "failed"}
                        onClick={() => setSegmentFilter("failed")}
                        className="segmented-item"
                      >
                        {`仅看失败 (${failedCount})`}
                      </button>
                    </div>
                  ) : null}
                </header>

                <div className="min-h-0 flex-1 overflow-y-auto">
                  {isLoadingSegments ? (
                    <div
                      role="status"
                      className="flex items-center justify-center gap-2 py-12 text-[13px] text-ink-muted"
                    >
                      <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                      正在加载字幕…
                    </div>
                  ) : segmentsError && segments.length === 0 ? (
                    <div className="p-5">
                      <ErrorPanel
                        title="无法加载字幕记录"
                        error={segmentsError}
                        pending={isFetchingSegments}
                        onRetry={() => void retrySegments()}
                      />
                    </div>
                  ) : segments.length === 0 ? (
                    <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 px-6 text-center">
                      <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-[var(--surface-2)] text-ink-faint">
                        <FileText className="h-5 w-5" aria-hidden="true" />
                      </span>
                      <div>
                        <p className="text-[13px] font-medium text-ink">该会话没有字幕记录</p>
                        <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-ink-muted">
                          识别与翻译结果会逐条保存在这里。
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col">
                      {segmentsError ? (
                        <InlineError
                          label="刷新字幕记录失败"
                          error={segmentsError}
                          pending={isFetchingSegments}
                          onRetry={() => void retrySegments()}
                        />
                      ) : null}
                      {visibleSegments.length === 0 ? (
                        <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 px-6 text-center">
                          <p className="text-[13px] font-medium text-ink">
                            该会话没有翻译失败的字幕
                          </p>
                        </div>
                      ) : (
                        <ol aria-label="字幕记录" className="divide-y divide-line">
                          {visibleSegments.map((segment, index) => (
                            <div key={segment.id} className="group relative">
                              <TranscriptItem
                                segment={segment}
                                showLang={
                                  index === 0 ||
                                  segment.detectedLang !== visibleSegments[index - 1]?.detectedLang
                                }
                                highlight={matchedIds.has(segment.id)}
                                onCopy={() => void copyToClipboard(formatSegmentForCopy(segment))}
                                onRetry={
                                  segment.translated === null
                                    ? () => void retrySegment(segment.id)
                                    : undefined
                                }
                                retrying={
                                  segment.translated === null && retryingIds.has(segment.id)
                                }
                              />
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span
                                    tabIndex={segmentDeleteDisabled ? 0 : -1}
                                    aria-label={
                                      selectedSessionActive ? "会话进行中，请先停止后再删除" : undefined
                                    }
                                    className={cn(
                                      "absolute bottom-3 right-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
                                      !segmentDeleteDisabled &&
                                        "md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:group-focus-within:opacity-100",
                                    )}
                                  >
                                    <Button
                                      variant="ghost"
                                      size="icon-sm"
                                      aria-label="删除字幕"
                                      disabled={segmentDeleteDisabled}
                                      onClick={() => handleSegmentDeleteRequest(segment)}
                                      className="text-ink-faint hover:bg-destructive/10 hover:text-destructive-text disabled:text-ink-faint/40"
                                    >
                                      <Trash2 aria-hidden="true" />
                                    </Button>
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent>
                                  {selectedSessionActive
                                    ? "会话进行中，请先停止后再删除"
                                    : "删除字幕"}
                                </TooltipContent>
                              </Tooltip>
                            </div>
                          ))}
                        </ol>
                      )}
                      {hasMore ? (
                        <div className="flex justify-center border-t border-line px-5 py-4">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void loadMore()}
                            disabled={isLoadingMore}
                            aria-busy={isLoadingMore}
                          >
                            {isLoadingMore ? (
                              <LoaderCircle className="animate-spin" aria-hidden="true" />
                            ) : null}
                            加载更多
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex h-full min-h-[200px] items-center justify-center gap-2 p-6 text-center text-xs text-ink-muted">
                <Languages className="h-4 w-4" aria-hidden="true" />
                从左侧选择一个会话查看字幕详情
              </div>
            )}
          </section>
        </div>
      )}

      <ConfirmDialog
        open={deleteSegmentTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteSegmentTarget(null);
            setSegmentDeleteError(null);
          }
        }}
        title="删除字幕"
        description="将删除该条字幕记录，此操作不可撤销。"
        confirmLabel="确认删除"
        pending={deletingSegmentId !== null}
        error={segmentDeleteError}
        onConfirm={() => void handleSegmentDeleteConfirm()}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="删除会话"
        description="将删除该会话及其全部字幕记录，此操作不可撤销。"
        confirmLabel="确认删除"
        pending={deletingId !== null}
        onConfirm={() => void handleDeleteConfirm()}
      />

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={(open) => {
          if (!open) setClearOpen(false);
        }}
        title="清空历史记录"
        description="将删除全部历史会话与字幕记录，此操作不可撤销。"
        confirmLabel="确认清空"
        pending={isClearing}
        onConfirm={() => void handleClearConfirm()}
      />

      <ExportDialog
        open={exportTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setExportTargetId(null);
        }}
        format={exportFormat}
        onFormatChange={setExportFormat}
        pending={exporting}
        onConfirm={() => void handleExportConfirm()}
      />
    </div>
  );
}
