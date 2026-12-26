import { useState } from "react";
import { toast } from "sonner";
import {
  Download,
  FileText,
  History,
  Languages,
  ListMusic,
  LoaderCircle,
  RefreshCw,
  Timer,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { languageLabel } from "@/lib/languages";
import { cn } from "@/lib/utils";
import type { SessionSummary, SubtitleSegment } from "@/types";
import { TiltCard } from "@/components/glass/TiltCard";
import { usePipeline } from "@/features/live/usePipeline";
import { PageHeader } from "@/components/layout/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
    icon={History}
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
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在加载历史记录…
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(250px,310px)_minmax(0,1fr)]">
        {[0, 1].map((index) => (
          <Card key={index} className="min-h-[220px] p-5" aria-hidden="true">
            <div className="animate-pulse space-y-3">
              <div className="h-4 w-28 rounded bg-foreground/10" />
              <div className="h-3 w-40 rounded bg-foreground/5" />
              <div className="h-16 w-full rounded-xl bg-foreground/5" />
              <div className="h-3 w-24 rounded bg-foreground/5" />
            </div>
          </Card>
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
    <Card role="alert" className="max-w-xl p-6">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-destructive/30 bg-destructive/10 text-destructive-text">
          <TriangleAlert className="h-4 w-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium text-foreground">{title}</p>
          <p className="break-words text-sm leading-relaxed text-muted-foreground">
            {toErrorMessage(error)}
          </p>
        </div>
      </div>
      <Button
        className="mt-4"
        variant="outline"
        onClick={onRetry}
        disabled={pending}
        aria-busy={pending}
      >
        <RefreshCw className={pending ? "animate-spin" : undefined} aria-hidden="true" />
        重试
      </Button>
    </Card>
  );
}

function InlineError({ label, error, pending, onRetry }: { label: string; error: unknown; pending: boolean; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-3 text-sm shadow-sm"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive-text" aria-hidden="true" />
        <p className="break-words text-foreground/85">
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
    <TiltCard className="max-w-2xl">
      <Card className="p-6">
        <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
          <div
            data-testid="history-empty-icon"
            className="flex h-14 w-14 items-center justify-center rounded-2xl border border-border/70 bg-foreground/5 text-muted-foreground"
          >
            <History className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">还没有历史记录</p>
            <p className="mx-auto max-w-sm text-xs leading-relaxed text-muted-foreground">
              完成一次翻译会话后，会话摘要、逐行字幕和 Markdown 导出会显示在这里。
            </p>
          </div>
        </div>
      </Card>
    </TiltCard>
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
    <Card className="flex max-h-[calc(100vh-210px)] min-h-[420px] min-w-0 flex-col overflow-hidden p-0">
      <header className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-3.5">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
            <ListMusic className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="text-sm font-semibold tracking-tight text-foreground">会话列表</h2>
        </div>
        <Badge variant="outline" className="font-mono tabular-nums">
          {sessions.length} 条
        </Badge>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <ul aria-label="历史会话" className="flex flex-col gap-1.5">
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
                    "flex w-full flex-col gap-1.5 rounded-xl border px-3 py-2.5 pr-10 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border-primary/40 bg-primary/10"
                      : "border-transparent hover:border-border/70 hover:bg-foreground/5",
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
                      <Badge
                        variant={selected ? "default" : "outline"}
                        className="tabular-nums"
                      >
                        {session.segmentCount} 段
                      </Badge>
                    </span>
                  </span>
                  <span
                    className={cn(
                      "line-clamp-2 text-sm leading-relaxed",
                      selected ? "text-foreground" : "text-foreground/85",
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
                        "absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
                        className="h-7 w-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive-text disabled:text-muted-foreground/45"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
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
    </Card>
  );
}

function SegmentRow({ segment }: { segment: SubtitleSegment }) {
  const failed = segment.translated === null;
  return (
    <li
      className={cn(
        "glass-subtle rounded-xl px-4 py-3 transition-colors",
        failed ? "border-destructive/35 bg-destructive/[0.07]" : "hover:border-primary/30",
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="mr-1 font-mono tabular-nums">{formatClock(segment.tsMs)}</span>
        {segment.detectedLang ? (
          <Badge variant="outline" className="font-mono uppercase tracking-wide">
            <Languages className="h-3 w-3" aria-hidden="true" />
            {segment.detectedLang.toUpperCase()}
          </Badge>
        ) : null}
        <Badge
          variant={segment.latencyMs > 1500 ? "warning" : "outline"}
          className="font-mono tabular-nums"
        >
          <Timer className="h-3 w-3" aria-hidden="true" />
          {segment.latencyMs} ms
        </Badge>
        {failed ? (
          <Badge variant="destructive">
            <TriangleAlert className="h-3 w-3" aria-hidden="true" />
            翻译失败
          </Badge>
        ) : null}
      </div>

      <div className="mt-2 space-y-1.5">
        {failed ? (
          <p className="text-sm leading-relaxed text-destructive-text">
            翻译未完成，已保留识别原文。
          </p>
        ) : (
          <p className="text-[15px] font-medium leading-relaxed text-foreground">
            {segment.translated}
          </p>
        )}
        <p
          className={cn(
            "text-xs leading-relaxed",
            failed ? "text-foreground/85" : "text-muted-foreground",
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
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button variant="destructive" onClick={onConfirm} disabled={pending} aria-busy={pending}>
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
    <div className="flex min-h-full flex-col gap-5">
      {PAGE_HEADER}

      {isLoadingSessions ? (
        <HistoryLoading />
      ) : sessionsError && sessions.length === 0 ? (
        <ErrorPanel
          title="无法加载历史记录"
          error={sessionsError}
          pending={isFetchingSessions}
          onRetry={() => void retrySessions()}
        />
      ) : sessions.length === 0 ? (
        <EmptyHistory />
      ) : (
        <>
          {sessionsError ? (
            <InlineError
              label="刷新历史记录失败"
              error={sessionsError}
              pending={isFetchingSessions}
              onRetry={() => void retrySessions()}
            />
          ) : null}

          <div className="grid min-h-0 gap-4 lg:grid-cols-[minmax(250px,310px)_minmax(0,1fr)]">
            <SessionList
              sessions={sessions}
              selectedId={selectedId}
              activeSessionId={activeSessionId}
              onSelect={selectSession}
              onRequestDelete={handleDeleteRequest}
            />

            <Card className="flex max-h-[calc(100vh-210px)] min-h-[420px] min-w-0 flex-col overflow-hidden p-0">
              {selectedSession ? (
                <>
                  <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 px-5 py-4">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
                        <FileText className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <h2 className="text-sm font-semibold tracking-tight text-foreground">
                          会话详情
                        </h2>
                        <p className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                          {formatDateTime(selectedSession.startedAt)}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <Badge variant="outline">
                            <Languages className="h-3 w-3" aria-hidden="true" />
                            {languageLabel(selectedSession.sourceLang)} →{" "}
                            {languageLabel(selectedSession.targetLang)}
                          </Badge>
                          <Badge variant="outline" className="tabular-nums">
                            {selectedSession.segmentCount} 条字幕
                          </Badge>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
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
                            className="w-fit rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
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

                  <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
                    {isLoadingSegments ? (
                      <div
                        role="status"
                        className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"
                      >
                        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                        正在加载字幕…
                      </div>
                    ) : segmentsError && segments.length === 0 ? (
                      <ErrorPanel
                        title="无法加载字幕记录"
                        error={segmentsError}
                        pending={isFetchingSegments}
                        onRetry={() => void retrySegments()}
                      />
                    ) : segments.length === 0 ? (
                      <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 px-6 text-center">
                        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-border/70 bg-foreground/5 text-muted-foreground">
                          <FileText className="h-5 w-5" aria-hidden="true" />
                        </div>
                        <div className="space-y-1">
                          <p className="text-sm font-medium text-foreground">该会话没有字幕记录</p>
                          <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground">
                            识别与翻译结果会逐条保存在这里。
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-3">
                        {segmentsError ? (
                          <InlineError
                            label="刷新字幕记录失败"
                            error={segmentsError}
                            pending={isFetchingSegments}
                            onRetry={() => void retrySegments()}
                          />
                        ) : null}
                        <ol aria-label="字幕记录" className="flex flex-col gap-2.5">
                          {segments.map((segment) => (
                            <SegmentRow key={segment.id} segment={segment} />
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
                  从左侧选择一个会话查看字幕详情
                </div>
              )}
            </Card>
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
