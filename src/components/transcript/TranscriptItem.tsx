import { motion, useReducedMotion } from "framer-motion";
import { Copy, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { formatClock } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SubtitleSegment } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export interface TranscriptItemProps {
  segment: SubtitleSegment;
  /** 历史搜索命中时强调该条字幕（强调色左侧边 + 浅色底）。 */
  highlight?: boolean;
  /** 提供时在右上角显示复制按钮（历史详情使用；实时流不传）。 */
  onCopy?: () => void;
  /** 是否显示检测语言标识；相邻行语言未变化时传 false 去重。 */
  showLang?: boolean;
  /** 翻译失败时提供重试动作（实时流与历史详情共用）。 */
  onRetry?: () => void;
  /** 重试进行中：禁用按钮并标记 `aria-busy`。 */
  retrying?: boolean;
}

/** 单条双语字幕：实时流与历史详情共用同一结构（时间戳等宽槽 + 译文 + 原文）。 */
export function TranscriptItem({
  segment,
  highlight = false,
  onCopy,
  onRetry,
  retrying = false,
  showLang = true,
}: TranscriptItemProps) {
  const reducedMotion = useReducedMotion() ?? false;
  const failed = segment.translated === null;

  return (
    <motion.li
      data-segment-id={segment.id}
      data-highlighted={highlight ? "true" : undefined}
      initial={reducedMotion ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className={cn(
        "virtual-row group relative grid grid-cols-[54px_minmax(0,1fr)] gap-4 px-5 py-4 transition-colors sm:grid-cols-[62px_minmax(0,1fr)]",
        failed ? "bg-destructive/[0.05]" : "hover:bg-[color-mix(in_srgb,var(--surface-2)_50%,transparent)]",
        highlight && "border-l-2 border-l-primary bg-accent-soft/60 hover:bg-accent-soft/60",
        onCopy && "pr-12",
      )}
    >
      {onCopy ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="复制字幕"
          onClick={onCopy}
          className="absolute right-3 top-3 text-ink-faint opacity-100 transition-opacity duration-150 hover:text-ink md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 md:focus-visible:opacity-100"
        >
          <Copy aria-hidden="true" />
        </Button>
      ) : null}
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
        {(showLang && segment.detectedLang) || failed ? (
          <div className="flex flex-wrap items-center gap-2">
            {showLang && segment.detectedLang ? (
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
            {failed && onRetry ? (
              <Button
                variant="outline"
                size="sm"
                onClick={onRetry}
                disabled={retrying}
                aria-busy={retrying ? true : undefined}
                className="h-6 gap-1 px-2 text-[11px]"
              >
                {retrying ? (
                  <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                )}
                重试翻译
              </Button>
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
