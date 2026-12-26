import { useEffect, useRef, useState, type UIEvent } from "react";
import { ArrowDown, AudioLines, Captions } from "lucide-react";
import { formatClock } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { InterimSubtitle, SubtitleSegment } from "@/types";
import { Button } from "@/components/ui/button";
import { TranscriptItem } from "@/components/transcript/TranscriptItem";
import { MAX_SUBTITLES } from "./usePipeline";

export interface SubtitleFeedProps {
  subtitles: SubtitleSegment[];
  interims: InterimSubtitle[];
  running: boolean;
  /** 当前会话累计段数；大于字幕流条数时提示仅保留最近的字幕。 */
  segmentCount?: number;
  /** 翻译失败字幕的重试动作；提供时失败行显示「重试翻译」按钮。 */
  onRetry?: (segmentId: number) => void;
  /** 正在重试的字幕段 id 集合。 */
  retryingIds?: ReadonlySet<number>;
  /** 单条字幕的复制动作；提供时每条字幕显示复制按钮。 */
  onCopy?: (segment: SubtitleSegment) => void;
  /** 截断提示中点击「查看历史记录」的回调；未提供时不显示该按钮。 */
  onOpenHistory?: () => void;
  className?: string;
}

/** 识别完成、翻译返回前的临时字幕行：原文 + 脉动的「翻译中…」占位。 */
function InterimItem({ interim }: { interim: InterimSubtitle }) {
  return (
    <li
      data-testid={`interim-line-${interim.interimId}`}
      className="grid grid-cols-[54px_minmax(0,1fr)] gap-4 px-5 py-4 transition-colors sm:grid-cols-[62px_minmax(0,1fr)]"
    >
      <div className="flex flex-col gap-1 pt-0.5 font-mono text-[11px] leading-4 tabular-nums text-ink-faint">
        <span>{formatClock(interim.tsMs)}</span>
      </div>

      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {interim.detectedLang ? (
            <span className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] leading-4 text-ink-muted">
              {interim.detectedLang.toUpperCase()}
            </span>
          ) : null}
          <span className="motion-safe:animate-pulse rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] leading-4 text-primary">
            翻译中…
          </span>
        </div>
        <p className="text-[13px] leading-relaxed text-ink-muted">{interim.original}</p>
      </div>
    </li>
  );
}

function EmptyFeed({ running }: { running: boolean }) {
  return (
    <div className="relative flex h-full min-h-[220px] flex-col items-center justify-center gap-4 px-6 text-center">
      <div aria-hidden="true" className="grid-noise pointer-events-none absolute inset-0 opacity-50" />
      <div className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-line-strong bg-[var(--surface-2)] shadow-panel">
        {running ? (
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-2xl border border-primary/40 motion-safe:animate-tide-ring"
          />
        ) : null}
        <AudioLines
          className={cn("h-6 w-6", running ? "text-primary" : "text-ink-faint")}
          aria-hidden="true"
        />
      </div>
      <div className="relative">
        <p className="text-sm font-semibold text-ink">等待音频</p>
        <p className="mx-auto mt-1.5 max-w-[360px] text-balance text-xs leading-relaxed text-ink-muted">
          {running
            ? "正在聆听，检测到语音后会自动生成双语字幕。"
            : "选择音频来源并点击「开始翻译」，识别与译文会实时出现在这里。"}
        </p>
      </div>
    </div>
  );
}

export function SubtitleFeed({
  subtitles,
  interims,
  running,
  segmentCount,
  onRetry,
  retryingIds,
  onCopy,
  onOpenHistory,
  className,
}: SubtitleFeedProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [stickToBottom, setStickToBottom] = useState(true);
  const isEmpty = subtitles.length === 0 && interims.length === 0;

  useEffect(() => {
    if (isEmpty) setStickToBottom(true);
  }, [isEmpty]);

  useEffect(() => {
    if (!stickToBottom) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [subtitles, interims, stickToBottom]);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    setStickToBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
  };

  const handleJumpToLatest = () => {
    setStickToBottom(true);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  return (
    <section className={cn("panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", className)}>
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line px-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent-soft text-primary">
            <Captions className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h2 className="text-[13px] font-semibold text-ink">实时字幕</h2>
          <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-faint">
            {subtitles.length} 条
          </span>
        </div>
      </header>

      {segmentCount !== undefined && segmentCount > subtitles.length ? (
        <div
          data-testid="truncation-notice"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-[var(--surface-2)] px-4 py-2 text-[11.5px] text-ink-muted"
        >
          <span>仅显示最近 {MAX_SUBTITLES} 条字幕，完整记录已保存到历史记录</span>
          {onOpenHistory ? (
            <Button variant="outline" size="sm" className="shrink-0" onClick={onOpenHistory}>
              查看历史记录
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          role="log"
          aria-label="字幕流"
          aria-live="polite"
          aria-relevant="additions"
          onScroll={handleScroll}
          className="h-full overflow-y-auto"
        >
          {isEmpty ? (
            <EmptyFeed running={running} />
          ) : (
            <ul className="divide-y divide-line">
              {subtitles.map((segment, index) => (
                <TranscriptItem
                  key={`${segment.sessionId}-${segment.id}`}
                  segment={segment}
                  showLang={
                    index === 0 ||
                    segment.detectedLang !== subtitles[index - 1]?.detectedLang
                  }
                  onCopy={onCopy ? () => onCopy(segment) : undefined}
                  onRetry={onRetry ? () => onRetry(segment.id) : undefined}
                  retrying={retryingIds?.has(segment.id) ?? false}
                />
              ))}
              {interims.map((interim) => (
                <InterimItem
                  key={`interim-${interim.sessionId}-${interim.interimId}`}
                  interim={interim}
                />
              ))}
            </ul>
          )}
        </div>
        {!stickToBottom && !isEmpty ? (
          <button
            type="button"
            aria-label="回到最新"
            onClick={handleJumpToLatest}
            className="absolute bottom-4 right-5 z-10 inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-[var(--surface-1)] px-3 py-1.5 text-[11.5px] font-medium text-ink shadow-panel transition-colors hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            回到最新
          </button>
        ) : null}
      </div>
    </section>
  );
}
