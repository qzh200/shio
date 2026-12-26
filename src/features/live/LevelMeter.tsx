import { cn } from "@/lib/utils";

export interface LevelMeterProps {
  level: number;
  active?: boolean;
  className?: string;
}

export function LevelMeter({ level, active = false, className }: LevelMeterProps) {
  const safeLevel = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  const percent = Math.round(safeLevel * 100);

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">输入电平</h2>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground/80">
          {percent}%
        </span>
      </div>
      <div
        role="meter"
        aria-label="音频电平"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        className="h-1.5 w-full overflow-hidden rounded-sm bg-muted"
      >
        <div
          aria-hidden="true"
          className={cn(
            "h-full rounded-sm bg-primary transition-[width] duration-100 ease-out",
            !active && "opacity-45",
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="text-[11px] text-muted-foreground/70">
        {active ? "实时音频能量" : "会话未运行"}
      </p>
    </div>
  );
}
