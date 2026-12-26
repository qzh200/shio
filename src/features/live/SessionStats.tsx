import { useEffect, useRef, useState } from "react";
import { Gauge } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SubtitleSegment } from "@/types";

export interface SessionStatsProps {
  subtitles: SubtitleSegment[];
  running: boolean;
  className?: string;
}

function formatElapsed(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function averageLatency(subtitles: SubtitleSegment[]): number | null {
  if (subtitles.length === 0) return null;
  const total = subtitles.reduce((sum, item) => sum + item.latencyMs, 0);
  return Math.round(total / subtitles.length);
}

export function SessionStats({ subtitles, running, className }: SessionStatsProps) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const wasRunningRef = useRef(false);

  useEffect(() => {
    const wasRunning = wasRunningRef.current;
    wasRunningRef.current = running;
    if (!running) return;
    if (!wasRunning) setElapsedSec(0);
    const timer = window.setInterval(() => setElapsedSec((prev) => prev + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const count = subtitles.length;
  const avg = averageLatency(subtitles);

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
          <Gauge className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="leading-tight">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">会话统计</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {running ? "会话进行中" : "等待开始新会话"}
          </p>
        </div>
      </div>

      <dl className="grid grid-cols-3 gap-2">
        <div
          data-testid="stat-segments"
          className="rounded-xl border border-border/60 bg-foreground/5 px-3 py-2.5"
        >
          <dt className="text-[11px] text-muted-foreground">字幕段数</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums tracking-tight text-foreground">
            {count}
          </dd>
        </div>
        <div
          data-testid="stat-latency"
          className="rounded-xl border border-border/60 bg-foreground/5 px-3 py-2.5"
        >
          <dt className="text-[11px] text-muted-foreground">平均延迟</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums tracking-tight text-foreground">
            {avg === null ? "—" : `${avg} ms`}
          </dd>
        </div>
        <div
          data-testid="stat-duration"
          className="rounded-xl border border-border/60 bg-foreground/5 px-3 py-2.5"
        >
          <dt className="text-[11px] text-muted-foreground">会话时长</dt>
          <dd className="mt-1 font-mono text-lg font-semibold tabular-nums tracking-tight text-foreground">
            {formatElapsed(elapsedSec)}
          </dd>
        </div>
      </dl>
    </div>
  );
}
