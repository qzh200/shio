import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Download,
  FileText,
  History,
  Languages,
  LoaderCircle,
  RefreshCw,
  Search,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { formatDateTime } from "@/lib/format";
import { languageLabel } from "@/lib/languages";
import { cn } from "@/lib/utils";
import type { SessionSummary } from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { PageHeader } from "@/components/layout/PageHeader";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHistory } from "./useHistory";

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
          完成一次翻译会话后，会话摘要、逐行字幕和 Markdown 导出会显示在这里。
        </p>
      </div>
    </div>
  );
}

function SessionList({
  sessions,
  selectedId,
  activeSessionId,
  search,
  onSearchChange,
  onSelect,
  onRequestDelete,
}: {
  sessions: SessionSummary[];
  selectedId: number | null;
  activeSessionId: number | null;
  search: string;
  onSearchChange: (value: string) => void;
  onSelect: (sessionId: number) => void;
  onRequestDelete: (session: SessionSummary) => void;
}) {
  const query = search.trim().toLowerCase();
  const visible = useMemo(
    () =>
      query.length === 0
        ? sessions
        : sessions.filter((session) => {
            const haystack = `${session.preview ?? ""} ${formatDateTime(session.startedAt)} ${session.sourceLang} ${session.targetLang}`;
            return haystack.toLowerCase().includes(query);
          }),
    [query, sessions],
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 px-4">
        <div className="flex items-center gap-2">
          <h2 className="text-[13px] font-semibold text-ink">会话列表</h2>
          <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-faint">
            {sessions.length} 条
          </span>
        </div>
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
            placeholder="搜索摘要、日期或语言…"
            className="h-8 w-full rounded-lg border border-line bg-[var(--surface-2)] pl-8 pr-3 text-xs text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-faint focus:border-primary/60 focus:ring-[3px] focus:ring-primary/15"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {visible.length === 0 ? (
          <p className="px-3 py-8 text-center text-xs text-ink-muted">没有匹配的会话</p>
        ) : (
          <ul aria-label="历史会话" className="flex flex-col gap-1">
            {visible.map((session) => {
              const selected = session.id === selectedId;
              const preview = session.preview?.trim();
              const label = formatDateTime(session.startedAt);
              const active = session.id === activeSessionId;
              return (
                <li key={session.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => onSelect(session.id)}
                    aria-current={selected ? "true" : undefined}
                    className={cn(
                      "flex w-full flex-col gap-1.5 rounded-xl border px-3 py-2.5 pr-9 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60",
                      selected
                        ? "border-primary/25 bg-accent-soft shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                        : "border-transparent hover:bg-[var(--surface-2)]",
                    )}
                  >
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[11px] tabular-nums text-ink-muted">
                        {label}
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
                        <span className="font-mono text-[10.5px] tabular-nums text-ink-faint">
                          {session.segmentCount} 段
                        </span>
                      </span>
                    </span>
                    <span
                      className={cn(
                        "line-clamp-2 text-[12.5px] leading-relaxed",
                        selected ? "text-ink" : "text-ink/85",
                      )}
                    >
                      {preview ? session.preview : "（无识别内容）"}
                    </span>
                  </button>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        tabIndex={active ? 0 : -1}
                        aria-label={active ? "会话进行中，请先停止后再删除" : undefined}
                        className={cn(
                          "absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
                          !active &&
                            "md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:group-focus-within:opacity-100",
                        )}
                      >
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`删除会话 ${label}`}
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
                </li>
              );
            })}
          </ul>
        )}
      </div>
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
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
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
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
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

export function HistoryPage() {
  const history = useHistory();
  const { state: pipelineState } = usePipeline();
  const sessionRunning = pipelineState.running;
  const activeSessionId = sessionRunning ? pipelineState.sessionId : null;
  const [deleteTarget, setDeleteTarget] = useState<SessionSummary | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [search, setSearch] = useState("");

  const {
    sessions,
    isLoadingSessions,
    isFetchingSessions,
    sessionsError,
    retrySessions,
    selectedId,
    selectedSession,
    selectSession,
    segments,
    isLoadingSegments,
    isFetchingSegments,
    segmentsError,
    retrySegments,
    deletingId,
    isClearing,
    exportingId,
    removeSession,
    clearAll,
    exportSession,
  } = history;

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

  const exporting = selectedSession !== null && exportingId === selectedSession.id;
  const hasSessions = sessions.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="历史记录"
        description="回看已保存的会话与逐行字幕，或将会话导出为 Markdown。"
        actions={
          hasSessions ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  tabIndex={sessionRunning ? 0 : -1}
                  aria-label={sessionRunning ? "会话进行中，请先停止后再清空历史" : undefined}
                  className="w-fit rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
                    onClick={handleClearRequest}
                    disabled={sessionRunning || isClearing || deletingId !== null}
                  >
                    {isClearing ? (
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
          ) : undefined
        }
      />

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
      ) : !hasSessions ? (
        <div className="panel mx-6 mb-5 min-h-0 flex-1 overflow-hidden">
          <EmptyHistory />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 gap-4 px-6 pb-5 md:grid-cols-[286px_minmax(0,1fr)]">
          <aside className="panel flex min-h-0 flex-col overflow-hidden">
            <SessionList
              sessions={sessions}
              selectedId={selectedId}
              activeSessionId={activeSessionId}
              search={search}
              onSearchChange={setSearch}
              onSelect={selectSession}
              onRequestDelete={handleDeleteRequest}
            />
            {sessionsError ? (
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
                <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-primary">
                      <FileText className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <h2 className="text-[13px] font-semibold text-ink">会话详情</h2>
                        <span className="font-mono text-[11px] tabular-nums text-ink-faint">
                          {formatDateTime(selectedSession.startedAt)}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-muted">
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

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void exportSession(selectedSession.id)}
                    disabled={exporting}
                    aria-busy={exporting}
                  >
                    {exporting ? (
                      <LoaderCircle className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Download aria-hidden="true" />
                    )}
                    导出 Markdown
                  </Button>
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
                      <ol aria-label="字幕记录" className="divide-y divide-line">
                        {segments.map((segment) => (
                          <TranscriptItem key={segment.id} segment={segment} />
                        ))}
                      </ol>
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
    </div>
  );
}
