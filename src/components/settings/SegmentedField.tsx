import { useId } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
}

export interface SegmentedFieldProps<T extends string> {
  label: string;
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
  labelId?: string;
  hint?: string;
  disabled?: boolean;
  className?: string;
}

/** 带标签与提示的分段选择控件：选项变更即触发自动保存。 */
export function SegmentedField<T extends string>({
  label,
  value,
  options,
  onChange,
  labelId,
  hint,
  disabled,
  className,
}: SegmentedFieldProps<T>) {
  const generatedId = useId();
  const id = labelId ?? generatedId;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <span id={id} className="text-xs font-medium text-ink-muted">
        {label}
      </span>
      <div role="group" aria-labelledby={id} className="segmented w-fit">
        {options.map((option) => {
          const active = value === option.value;
          const Icon = option.icon;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              disabled={disabled}
              onClick={() => {
                if (!active) onChange(option.value);
              }}
              className="segmented-item"
            >
              {Icon ? <Icon className="h-3.5 w-3.5" aria-hidden="true" /> : null}
              {option.label}
            </button>
          );
        })}
      </div>
      {hint ? <p className="text-[11.5px] leading-relaxed text-ink-faint">{hint}</p> : null}
    </div>
  );
}
