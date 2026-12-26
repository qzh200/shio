import { motion, useReducedMotion } from "framer-motion";
import { TriangleAlert } from "lucide-react";
import { formatClock } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SubtitleSegment } from "@/types";
import { Badge } from "@/components/ui/badge";

export interface TranscriptItemProps {
  segment: SubtitleSegment;
}

/** 单条双语字幕：实时流与历史详情共用同一结构（时间戳等宽槽 + 译文 + 原文）。 */
export function TranscriptItem({ segment }: TranscriptItemProps) {
  const reducedMotion = useReducedMotion() ?? false;
  const failed = segment.translated === null;

  return (
    <motion.li
      initial={reducedMotion ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className={cn(
        "grid grid-cols-[54px_minmax(0,1fr)] gap-4 px-5 py-4 transition-colors sm:grid-cols-[62px_minmax(0,1fr)]",
        failed ? "bg-destructive/[0.05]" : "hover:bg-[var(--surface-2)]/50",
      )}
    >
      <div className="flex flex-col gap-1 pt-0.5 font-mono text-[11px] leading-4 tabular-nums text-ink-faint">
        <span>{formatClock(segment.tsMs)}</span>
        <span
          className={cn(
            "w-fit rounded-md px-1 py-0.5 text-[10.5px]",
            segment.latencyMs > 1500
              ? "bg-warning/12 text-warning-text"
              : "bg-[var(--surface-2)] text-ink-faint",
          )}
        >
          {segment.latencyMs} ms
        </span>
      </div>

      <div className="min-w-0 space-y-1.5">
        {segment.detectedLang || failed ? (
          <div className="flex flex-wrap items-center gap-2">
            {segment.detectedLang ? (
              <span className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] leading-4 text-ink-muted">
                {segment.detectedLang.toUpperCase()}
              </span>
            ) : null}
            {failed ? (
              <Badge variant="destructive">
                <TriangleAlert className="h-3 w-3" aria-hidden="true" />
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
          <p className="text-[15px] font-medium leading-relaxed tracking-[-0.01em] text-ink">
            {segment.translated}
          </p>
        )}
        <p
          className={cn(
            "text-[12.5px] leading-relaxed",
            failed ? "text-ink/80" : "text-ink-muted",
          )}
        >
          {segment.original}
        </p>
      </div>
    </motion.li>
  );
}
