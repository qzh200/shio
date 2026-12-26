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
    <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-2 px-6 text-center">
      <AudioLines
        className={cn(
          "h-5 w-5 text-muted-foreground",
          running && "motion-safe:animate-pulse",
        )}
        aria-hidden="true"
      />
      <p className="text-[13px] font-medium text-foreground">等待音频</p>
      <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground">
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
      className={cn("px-5 py-3.5", failed && "bg-destructive/[0.05]")}
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
        <span className="font-mono tabular-nums">{formatClock(segment.tsMs)}</span>
        {segment.detectedLang ? (
          <span className="font-mono">{segment.detectedLang.toUpperCase()}</span>
        ) : null}
        <span
          className={cn(
            "font-mono tabular-nums",
            segment.latencyMs > 1500 && "text-warning-text",
          )}
        >
          {segment.latencyMs} ms
        </span>
        {failed ? (
          <Badge variant="destructive">
            <TriangleAlert className="h-3 w-3" aria-hidden="true" />
            翻译失败
          </Badge>
        ) : null}
      </div>

      <div className="mt-1.5 space-y-1">
        {failed ? (
          <p className="text-[13px] leading-relaxed text-destructive-text">
            翻译未完成，已保留识别原文。
          </p>
        ) : (
          <p className="text-[15px] font-medium leading-relaxed text-foreground">
            {segment.translated}
          </p>
        )}
        <p
          className={cn(
            "text-[13px] leading-relaxed",
            failed ? "text-foreground/80" : "text-muted-foreground",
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
      <header className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <div className="leading-tight">
          <h2 className="text-[13px] font-semibold text-foreground">实时字幕</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {running ? "正在监听新语音…" : "停止后仍可回看本次字幕"}
          </p>
        </div>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {subtitles.length} 条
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
          <ul className="flex flex-col divide-y divide-border">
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
