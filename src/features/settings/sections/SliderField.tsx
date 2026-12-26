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
      <div className="flex items-baseline justify-between gap-3">
        <Label>{label}</Label>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground/80">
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
      {hint ? <p className="text-[11px] leading-relaxed text-muted-foreground/75">{hint}</p> : null}
    </div>
  );
}
