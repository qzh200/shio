import { Activity } from "lucide-react";
import { cn } from "@/lib/utils";

const LEVEL_BAR_COUNT = 24;
const MIN_BAR_HEIGHT = 10;

/**
 * 按 rms 与竖条序号计算高度百分比：中间高两端低的包络叠加相位波动，
 * 电平变化时竖条一起起伏，形成流动感。
 */
function barHeight(level: number, index: number): number {
  const center = 1 - Math.abs((index + 0.5) / LEVEL_BAR_COUNT - 0.5) * 2;
  const ripple = 0.5 + 0.5 * Math.sin(index * 0.9);
  const envelope = 0.32 + 0.68 * center;
  const amplitude = Math.pow(level, 0.65);
  return MIN_BAR_HEIGHT + amplitude * (100 - MIN_BAR_HEIGHT) * envelope * (0.62 + 0.38 * ripple);
}

export interface LevelMeterProps {
  level: number;
  active?: boolean;
  className?: string;
}

export function LevelMeter({ level, active = false, className }: LevelMeterProps) {
  const safeLevel = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  const percent = Math.round(safeLevel * 100);

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
            <Activity className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="leading-tight">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">输入电平</h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {active ? "实时音频能量" : "会话未运行"}
            </p>
          </div>
        </div>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">{percent}%</span>
      </div>

      <div
        role="meter"
        aria-label="音频电平"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        className="flex h-28 items-end gap-1 rounded-xl border border-border/60 bg-foreground/5 px-2.5 py-2"
      >
        {Array.from({ length: LEVEL_BAR_COUNT }, (_, index) => (
          <span
            key={index}
            aria-hidden="true"
            className={cn(
              "flex-1 rounded-full bg-gradient-to-t from-primary/45 via-primary to-success/80 transition-[height] duration-100 ease-out",
              !active && "opacity-55",
            )}
            style={{ height: `${barHeight(safeLevel, index).toFixed(1)}%` }}
          />
        ))}
      </div>
    </div>
  );
}
