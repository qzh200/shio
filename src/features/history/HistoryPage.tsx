import { useState } from "react";
import { toast } from "sonner";
import {
  Download,
  FileText,
  History,
  Languages,
  LoaderCircle,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { languageLabel } from "@/lib/languages";
import { cn } from "@/lib/utils";
import type { SessionSummary, SubtitleSegment } from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { PageHeader } from "@/components/layout/PageHeader";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHistory } from "./useHistory";

const PAGE_HEADER = (
  <PageHeader
    title="历史记录"
    description="回看已保存的会话与逐行字幕，或将会话导出为 Markdown。"
  />
);

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "未知时间";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatClock(tsMs: number): string {
  const date = new Date(tsMs);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function HistoryLoading() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-4">
      <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在加载历史记录…
      </div>
      <div className="grid gap-4 md:grid-cols-[248px_minmax(0,1fr)]">
        {[0, 1].map((index) => (
          <div
            key={index}
            className="min-h-[220px] rounded-lg border border-border bg-card p-4"
            aria-hidden="true"
          >
            <div className="animate-pulse space-y-3">
              <div className="h-3.5 w-24 rounded bg-muted" />
              <div className="h-3 w-36 rounded bg-muted" />
              <div className="h-14 w-full rounded-md bg-muted" />
              <div className="h-3 w-20 rounded bg-muted" />
            </div>
          </div>
        ))}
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
    <div role="alert" className="w-full max-w-xl rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-2.5">
        <TriangleAlert
          className="mt-0.5 h-4 w-4 shrink-0 text-destructive-text"
          aria-hidden="true"
        />
        <div className="min-w-0 space-y-1">
          <p className="text-[13px] font-medium text-foreground">{title}</p>
          <p className="break-words text-xs leading-relaxed text-muted-foreground">
            {toErrorMessage(error)}
          </p>
        </div>
      </div>
      <Button
        className="mt-3"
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
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs"
    >
      <div className="flex min-w-0 items-start gap-2">
        <TriangleAlert
          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive-text"
          aria-hidden="true"
        />
        <p className="break-words text-muted-foreground">
          <span className="font-medium text-destructive-text">{label}</span>：{toErrorMessage(error)}
        </p>
      </div>
      <Button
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

function EmptyHistory() {
  return (
    <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-2 text-center">
      <span data-testid="history-empty-icon" className="text-muted-foreground/60">
        <History className="h-5 w-5" aria-hidden="true" />
      </span>
      <p className="text-[13px] font-medium text-foreground">还没有历史记录</p>
      <p className="mx-auto max-w-sm text-xs leading-relaxed text-muted-foreground/80">
        完成一次翻译会话后，会话摘要、逐行字幕和 Markdown 导出会显示在这里。
      </p>
    </div>
  );
}

function SessionList({
  sessions,
  selectedId,
  activeSessionId,
  onSelect,
  onRequestDelete,
}: {
  sessions: SessionSummary[];
  selectedId: number | null;
  activeSessionId: number | null;
  onSelect: (sessionId: number) => void;
  onRequestDelete: (session: SessionSummary) => void;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-col border-r border-border bg-[var(--sidebar)]">
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
        <h2 className="text-xs font-semibold text-foreground">会话列表</h2>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground/75">
          {sessions.length} 条
        </span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        <ul aria-label="历史会话" className="flex flex-col gap-0.5">
          {sessions.map((session) => {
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
                    "flex w-full flex-col gap-1 rounded-md px-2.5 py-2 pr-9 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected ? "bg-accent" : "hover:bg-accent/50",
                  )}
                >
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {label}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {active ? (
                        <Badge variant="success">
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 rounded-full bg-success motion-safe:animate-pulse"
                          />
                          进行中
                        </Badge>
                      ) : null}
                      <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground/80">
                        {session.segmentCount} 段
                      </span>
                    </span>
                  </span>
                  <span
                    className={cn(
                      "line-clamp-2 text-[12.5px] leading-relaxed",
                      selected ? "text-foreground" : "text-foreground/80",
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
                        "absolute right-1 top-1/2 -translate-y-1/2 rounded outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        !active &&
                          "lg:opacity-0 lg:group-hover:opacity-100 lg:focus-within:opacity-100",
                      )}
                    >
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`删除会话 ${label}`}
                        disabled={active}
                        onClick={() => onRequestDelete(session)}
                        className="h-6 w-6 text-muted-foreground/70 hover:bg-destructive/10 hover:text-destructive-text disabled:text-muted-foreground/35"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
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
      </div>
    </div>
  );
}

function SegmentRow({ segment }: { segment: SubtitleSegment }) {
  const failed = segment.translated === null;
  return (
    <li
      className={cn(
        "grid grid-cols-[64px_minmax(0,1fr)] gap-3 px-5 py-3 transition-colors hover:bg-accent/30",
        failed && "bg-destructive/[0.04]",
      )}
    >
      <div className="flex flex-col gap-0.5 pt-0.5 font-mono text-[11px] tabular-nums leading-4 text-muted-foreground/75">
        <span>{formatClock(segment.tsMs)}</span>
        <span className={cn(segment.latencyMs > 1500 && "text-warning-text")}>
          {segment.latencyMs} ms
        </span>
      </div>

      <div className="min-w-0 space-y-1">
        {segment.detectedLang || failed ? (
          <div className="flex items-center gap-2">
            {segment.detectedLang ? (
              <span className="rounded-sm border border-border px-1 font-mono text-[10px] uppercase leading-4 text-muted-foreground">
                {segment.detectedLang.toUpperCase()}
              </span>
            ) : null}
            {failed ? (
              <Badge variant="destructive">
                <TriangleAlert className="h-2.5 w-2.5" aria-hidden="true" />
                翻译失败
              </Badge>
            ) : null}
          </div>
        ) : null}
        {failed ? (
          <p className="text-[13px] leading-relaxed text-destructive-text">
            翻译未完成，已保留识别原文。
          </p>
        ) : (
          <p className="text-[14.5px] font-medium leading-relaxed text-foreground">
            {segment.translated}
          </p>
        )}
        <p
          className={cn(
            "text-[12.5px] leading-relaxed",
            failed ? "text-foreground/75" : "text-muted-foreground",
          )}
        >
          {segment.original}
        </p>
      </div>
    </li>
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

  return (
    <div className="flex h-full min-h-0 flex-col">
      {PAGE_HEADER}

      {isLoadingSessions ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <HistoryLoading />
        </div>
      ) : sessionsError && sessions.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <ErrorPanel
            title="无法加载历史记录"
            error={sessionsError}
            pending={isFetchingSessions}
            onRetry={() => void retrySessions()}
          />
        </div>
      ) : sessions.length === 0 ? (
        <div className="min-h-0 flex-1 p-5">
          <EmptyHistory />
        </div>
      ) : (
        <>
          {sessionsError ? (
            <div className="shrink-0 px-5 pt-3">
              <InlineError
                label="刷新历史记录失败"
                error={sessionsError}
                pending={isFetchingSessions}
                onRetry={() => void retrySessions()}
              />
            </div>
          ) : null}

          <div className="grid min-h-0 flex-1 md:grid-cols-[248px_minmax(0,1fr)]">
            <SessionList
              sessions={sessions}
              selectedId={selectedId}
              activeSessionId={activeSessionId}
              onSelect={selectSession}
              onRequestDelete={handleDeleteRequest}
            />

            <div className="flex min-h-0 min-w-0 flex-col bg-[var(--app-bg)]">
              {selectedSession ? (
                <>
                  <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <h2 className="text-xs font-semibold text-foreground">会话详情</h2>
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                          {formatDateTime(selectedSession.startedAt)}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground">
                        <span>
                          {languageLabel(selectedSession.sourceLang)} →{" "}
                          {languageLabel(selectedSession.targetLang)}
                        </span>
                        <span className="tabular-nums">{selectedSession.segmentCount} 条字幕</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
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
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        导出 Markdown
                      </Button>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            tabIndex={sessionRunning ? 0 : -1}
                            aria-label={
                              sessionRunning ? "会话进行中，请先停止后再清空历史" : undefined
                            }
                            className="w-fit rounded outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
                              onClick={handleClearRequest}
                              disabled={sessionRunning || isClearing || deletingId !== null}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              清空历史
                            </Button>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          {sessionRunning ? "会话进行中，请先停止后再清空历史" : "清空全部历史会话"}
                        </TooltipContent>
                      </Tooltip>
                    </div>
                  </header>

                  <div className="min-h-0 flex-1 overflow-y-auto">
                    {isLoadingSegments ? (
                      <div
                        role="status"
                        className="flex items-center justify-center gap-2 py-10 text-[13px] text-muted-foreground"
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
                      <div className="flex min-h-[220px] flex-col items-center justify-center gap-2 px-6 text-center">
                        <FileText className="h-5 w-5 text-muted-foreground/60" aria-hidden="true" />
                        <p className="text-[13px] font-medium text-foreground">该会话没有字幕记录</p>
                        <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground/80">
                          识别与翻译结果会逐条保存在这里。
                        </p>
                      </div>
                    ) : (
                      <div className="flex flex-col">
                        {segmentsError ? (
                          <div className="px-4 pt-3">
                            <InlineError
                              label="刷新字幕记录失败"
                              error={segmentsError}
                              pending={isFetchingSegments}
                              onRetry={() => void retrySegments()}
                            />
                          </div>
                        ) : null}
                        <ol aria-label="字幕记录" className="flex flex-col divide-y divide-border/60">
                          {segments.map((segment) => (
                            <SegmentRow key={segment.id} segment={segment} />
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex h-full min-h-[200px] items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
                  <Languages className="h-4 w-4" aria-hidden="true" />
                  从左侧选择一个会话查看字幕详情
                </div>
              )}
            </div>
          </div>
        </>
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
