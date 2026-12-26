import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";

export interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  formatValue: (value: number) => string;
  hint?: string;
}

export function SliderField({
  label,
  value,
  min,
  max,
  step,
  onChange,
  formatValue,
  hint,
}: SliderFieldProps) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <Label>{label}</Label>
        <span className="rounded-md bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-ink-muted">
          {formatValue(value)}
        </span>
      </div>
      <Slider
        thumbLabel={label}
        min={min}
        max={max}
        step={step}
        value={[value]}
        onValueChange={(next) => {
          if (next.length > 0 && next[0] !== value) onChange(next[0]);
        }}
      />
      {hint ? <p className="text-[11px] leading-relaxed text-ink-faint">{hint}</p> : null}
    </div>
  );
}
