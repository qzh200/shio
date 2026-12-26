import { cn } from "@/lib/utils";

export interface SessionStatsProps {
  /** 当前会话累计字幕段数（由 usePipeline 统计，不受字幕流 200 条上限影响）。 */
  segmentCount: number;
  /** 当前会话全部字幕的平均延迟（毫秒），无字幕时为 null。 */
  averageLatency: number | null;
  /** 会话已持续秒数（由 Provider 内的会话时钟维护，跨页面切换保持连续）。 */
  elapsedSec: number;
  running: boolean;
  className?: string;
}

function formatElapsed(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function SessionStats({
  segmentCount,
  averageLatency,
  elapsedSec,
  running,
  className,
}: SessionStatsProps) {
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">会话统计</h2>
        <span className="text-[11px] text-muted-foreground/70">
          {running ? "进行中" : "未开始"}
        </span>
      </div>

      <dl className="flex flex-col">
        <div
          data-testid="stat-segments"
          className="flex items-center justify-between gap-3 border-b border-border/60 py-2"
        >
          <dt className="text-xs text-muted-foreground">字幕段数</dt>
          <dd className="font-mono text-[13px] font-medium tabular-nums text-foreground">
            {segmentCount}
          </dd>
        </div>
        <div
          data-testid="stat-latency"
          className="flex items-center justify-between gap-3 border-b border-border/60 py-2"
        >
          <dt className="text-xs text-muted-foreground">平均延迟</dt>
          <dd className="font-mono text-[13px] font-medium tabular-nums text-foreground">
            {averageLatency === null ? "—" : `${averageLatency} ms`}
          </dd>
        </div>
        <div
          data-testid="stat-duration"
          className="flex items-center justify-between gap-3 py-2"
        >
          <dt className="text-xs text-muted-foreground">会话时长</dt>
          <dd className="font-mono text-[13px] font-medium tabular-nums text-foreground">
            {formatElapsed(elapsedSec)}
          </dd>
        </div>
      </dl>
    </div>
  );
}
