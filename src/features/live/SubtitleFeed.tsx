import { useEffect, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { AudioLines, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import type { SubtitleSegment } from "@/types";

export interface SubtitleFeedProps {
  subtitles: SubtitleSegment[];
  running: boolean;
  className?: string;
}

function formatClock(tsMs: number): string {
  const date = new Date(tsMs);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function EmptyFeed({ running }: { running: boolean }) {
  return (
    <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 px-6 text-center">
      <AudioLines
        className={cn(
          "h-5 w-5 text-muted-foreground/60",
          running && "text-primary motion-safe:animate-pulse",
        )}
        aria-hidden="true"
      />
      <p className="text-[13px] font-medium text-foreground">等待音频</p>
      <p className="mx-auto max-w-[280px] text-xs leading-relaxed text-muted-foreground/80">
        {running
          ? "正在聆听，检测到语音后会自动生成双语字幕。"
          : "选择音频来源并点击「开始翻译」，识别与译文会实时出现在这里。"}
      </p>
    </div>
  );
}

function SubtitleEntry({
  segment,
  reducedMotion,
}: {
  segment: SubtitleSegment;
  reducedMotion: boolean;
}) {
  const failed = segment.translated === null;

  return (
    <motion.li
      initial={reducedMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.18, ease: "easeOut" }}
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
    </motion.li>
  );
}

export function SubtitleFeed({ subtitles, running, className }: SubtitleFeedProps) {
  const reducedMotion = useReducedMotion() ?? false;
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [subtitles]);

  return (
    <section className={cn("flex min-h-0 min-w-0 flex-1 flex-col", className)}>
      <header className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-5">
        <div className="flex items-baseline gap-2">
          <h2 className="text-xs font-semibold text-foreground">实时字幕</h2>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground/75">
            {subtitles.length} 条
          </span>
        </div>
        <span className="truncate text-[11px] text-muted-foreground/75">
          {running ? "正在监听新语音…" : "停止后仍可回看本次字幕"}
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
        {subtitles.length === 0 ? (
          <EmptyFeed running={running} />
        ) : (
          <ul className="flex flex-col divide-y divide-border/60">
            {subtitles.map((segment) => (
              <SubtitleEntry
                key={`${segment.sessionId}-${segment.id}`}
                segment={segment}
                reducedMotion={reducedMotion}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
