import { Activity } from "lucide-react";
import { cn } from "@/lib/utils";

const BAR_COUNT = 32;

export interface LevelMeterProps {
  level: number;
  active?: boolean;
  /** 语音检测阈值（RMS，0.001–0.2）；提供时绘制 VAD 阈值线。 */
  threshold?: number;
  className?: string;
}

/** 输入电平：32 根波形条随 RMS 起伏，运行时右侧高电平转为琥珀色。 */
export function LevelMeter({ level, active = false, threshold, className }: LevelMeterProps) {
  const safeLevel = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  const percent = Math.round(safeLevel * 100);
  const thresholdPercent =
    threshold !== undefined && Number.isFinite(threshold)
      ? Math.min(100, Math.sqrt(Math.min(1, Math.max(0, threshold))) * 100)
      : null;

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
          <Activity className="h-3.5 w-3.5 text-ink-faint" aria-hidden="true" />
          输入电平
        </span>
        <span className="flex items-center gap-2">
          {thresholdPercent !== null ? (
            <span
              title={`语音检测阈值 ${thresholdPercent.toFixed(2)}%`}
              className="flex items-center gap-1 text-[10.5px] tabular-nums text-ink-faint"
            >
              <span
                aria-hidden="true"
                className="inline-block h-0 w-3 border-t border-dashed border-warning/80"
              />
              {`语音检测阈值 ${Math.round(thresholdPercent)}%`}
            </span>
          ) : null}
          <span className="font-mono text-[11px] tabular-nums text-ink-faint">
            {`当前 ${percent}%`}
          </span>
        </span>
      </div>
      <div
        role="meter"
        aria-label="音频电平"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        className="relative flex h-10 items-center gap-[3px] overflow-hidden rounded-lg border border-line bg-[var(--surface-2)] px-3"
      >
        {thresholdPercent !== null ? (
          <span
            data-testid="vad-threshold-line"
            role="img"
            aria-label="语音检测阈值"
            title={`语音检测阈值 ${thresholdPercent.toFixed(2)}%`}
            className="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-warning/80"
            style={{ bottom: `${thresholdPercent}%` }}
          />
        ) : null}
        {Array.from({ length: BAR_COUNT }, (_, index) => {
          const position = (index + 1) / BAR_COUNT;
          const shape = 0.28 + 0.72 * Math.abs(Math.sin(position * 13.5) * Math.cos(position * 5.6));
          const height = active
            ? Math.max(3, Math.round(Math.sqrt(safeLevel) * shape * 32) + 3)
            : 4;
          const hot = active && position > 0.82 && height > 20;
          return (
            <span
              key={index}
              aria-hidden="true"
              className={cn(
                "flex-1 rounded-full transition-[height,background-color] duration-150 ease-out",
                !active
                  ? "bg-[var(--border-strong)]"
                  : hot
                    ? "bg-warning/85"
                    : "bg-primary/80",
              )}
              style={{ height: `${height}px` }}
            />
          );
        })}
      </div>
    </div>
  );
}
