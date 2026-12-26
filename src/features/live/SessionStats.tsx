import { formatElapsed } from "@/lib/format";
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

/** 会话统计三宫格：大号等宽数字，单位弱化，供实时页与侧栏复用。 */
export function SessionStats({
  segmentCount,
  averageLatency,
  elapsedSec,
  running,
  className,
}: SessionStatsProps) {
  return (
    <dl className={cn("grid grid-cols-3 gap-2", className)}>
      <div
        data-testid="stat-segments"
        className="min-w-0 rounded-xl border border-line bg-[var(--surface-2)]/80 px-3 py-2.5"
      >
        <dt className="text-[11px] font-medium text-ink-faint">字幕段数</dt>
        <dd className="mt-1 whitespace-nowrap font-mono text-[20px] font-semibold leading-6 tracking-tight text-ink">
          {segmentCount}
        </dd>
      </div>
      <div
        data-testid="stat-latency"
        className="min-w-0 rounded-xl border border-line bg-[var(--surface-2)]/80 px-3 py-2.5"
      >
        <dt className="text-[11px] font-medium text-ink-faint">平均延迟</dt>
        <dd className="mt-1 whitespace-nowrap font-mono text-[20px] font-semibold leading-6 tracking-tight text-ink">
          {averageLatency === null ? (
            <span className="text-ink-faint">—</span>
          ) : (
            <>
              {averageLatency}
              {" "}
              <span className="text-[10.5px] font-medium text-ink-faint">ms</span>
            </>
          )}
        </dd>
      </div>
      <div
        data-testid="stat-duration"
        className="min-w-0 rounded-xl border border-line bg-[var(--surface-2)]/80 px-3 py-2.5"
      >
        <dt className="flex items-center gap-1.5 whitespace-nowrap text-[11px] font-medium text-ink-faint">
          会话时长
          {running ? (
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse"
            />
          ) : null}
        </dt>
        <dd className="mt-1 whitespace-nowrap font-mono text-[20px] font-semibold leading-6 tracking-tight text-ink">
          {formatElapsed(elapsedSec)}
        </dd>
      </div>
    </dl>
  );
}
