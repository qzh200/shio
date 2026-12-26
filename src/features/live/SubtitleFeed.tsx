import { useEffect, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { AudioLines, Captions, Languages, Timer, TriangleAlert } from "lucide-react";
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
    <div className="flex h-full min-h-[280px] flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-border/70 bg-foreground/5 text-muted-foreground">
        <AudioLines
          className={cn("h-6 w-6", running && "text-primary motion-safe:animate-pulse")}
          aria-hidden="true"
        />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground">等待音频</p>
        <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground">
          {running
            ? "正在聆听，检测到语音后会自动生成双语字幕。"
            : "选择音频来源并点击「开始翻译」，识别与译文会实时出现在这里。"}
        </p>
      </div>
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
      layout={!reducedMotion}
      initial={reducedMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.2, ease: "easeOut" }}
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
      <header className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
            <Captions className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="leading-tight">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">实时字幕</h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {running ? "正在监听新语音…" : "停止后仍可回看本次字幕"}
            </p>
          </div>
        </div>
        <span className="rounded-full border border-border/70 bg-foreground/5 px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
          {subtitles.length} 条
        </span>
      </header>

      <div
        ref={scrollRef}
        role="log"
        aria-label="字幕流"
        aria-live="polite"
        aria-relevant="additions"
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        {subtitles.length === 0 ? (
          <EmptyFeed running={running} />
        ) : (
          <ul className="flex flex-col gap-3">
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
