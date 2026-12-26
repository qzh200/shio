import { useEffect, useRef } from "react";
import { AudioLines, Captions } from "lucide-react";
import { formatClock } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { InterimSubtitle, SubtitleSegment } from "@/types";
import { TranscriptItem } from "@/components/transcript/TranscriptItem";

export interface SubtitleFeedProps {
  subtitles: SubtitleSegment[];
  interims: InterimSubtitle[];
  running: boolean;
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
        <p className="mx-auto mt-1.5 max-w-[300px] text-xs leading-relaxed text-ink-muted">
          {running
            ? "正在聆听，检测到语音后会自动生成双语字幕。"
            : "选择音频来源并点击「开始翻译」，识别与译文会实时出现在这里。"}
        </p>
      </div>
    </div>
  );
}

export function SubtitleFeed({ subtitles, interims, running, className }: SubtitleFeedProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [subtitles, interims]);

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
        <span className="flex min-w-0 items-center gap-2 truncate text-[11.5px] text-ink-muted">
          {running ? (
            <>
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse"
              />
              正在监听新语音…
            </>
          ) : (
            "停止后仍可回看本次字幕"
          )}
        </span>
      </header>

      <div
        ref={scrollRef}
        role="log"
        aria-label="字幕流"
        aria-live="polite"
        aria-relevant="additions"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {subtitles.length === 0 && interims.length === 0 ? (
          <EmptyFeed running={running} />
        ) : (
          <ul className="divide-y divide-line">
            {subtitles.map((segment) => (
              <TranscriptItem key={`${segment.sessionId}-${segment.id}`} segment={segment} />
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
    </section>
  );
}
