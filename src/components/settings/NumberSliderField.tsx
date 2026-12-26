import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";

const DEBOUNCE_MS = 300;

export interface NumberSliderFieldProps {
  id?: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit: (value: number) => Promise<unknown> | void;
  /** 数值输入框右侧的单位（px / 行 / % 等）。 */
  unit?: string;
  /** 数值输入框小数位；不传按整数/原值显示。 */
  decimals?: number;
  hint?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * 滑块 + 紧凑数值输入框共享同一次防抖提交：拖动/键盘调整立即更新显示，300ms 后提交；
 * 数值输入框失焦时夹紧到 [min, max] 并立即提交。外部值变化在非编辑/无待提交时同步。
 */
export function NumberSliderField({
  id,
  label,
  value,
  min,
  max,
  step,
  onCommit,
  unit,
  decimals,
  hint,
  disabled = false,
  className,
}: NumberSliderFieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;

  const format = useCallback(
    (next: number) => {
      const safe = Number.isFinite(next) ? next : min;
      return decimals !== undefined ? String(Number(safe.toFixed(decimals))) : String(safe);
    },
    [decimals, min],
  );

  const clamp = useCallback(
    (next: number) => {
      const bounded = Math.min(max, Math.max(min, next));
      return decimals !== undefined ? Number(bounded.toFixed(decimals)) : bounded;
    },
    [decimals, max, min],
  );

  const [localValue, setLocalValue] = useState(value);
  const [text, setTextState] = useState(() => format(value));
  const valueRef = useRef(value);
  const localRef = useRef(value);
  const textRef = useRef(format(value));
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const clampRef = useRef(clamp);
  clampRef.current = clamp;
  const formatRef = useRef(format);
  formatRef.current = format;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editingRef = useRef(false);
  const mountedRef = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);

  const applyLocal = useCallback((next: number, nextText: string) => {
    localRef.current = next;
    textRef.current = nextText;
    if (mountedRef.current) {
      setLocalValue(next);
      setTextState(nextText);
    }
  }, []);

  const flush = useCallback(
    (next: number) => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const clamped = clampRef.current(next);
      applyLocal(clamped, formatRef.current(clamped));
      if (disabledRef.current) return;
      onCommitRef.current(clamped);
    },
    [applyLocal],
  );

  const schedule = useCallback(
    (next: number) => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        flush(next);
      }, DEBOUNCE_MS);
    },
    [flush],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        const parsed = Number.parseFloat(textRef.current);
        const pending = Number.isFinite(parsed) ? parsed : localRef.current;
        if (!disabledRef.current) onCommitRef.current(clampRef.current(pending));
      }
    };
  }, []);

  useEffect(() => {
    if (value === valueRef.current) return;
    valueRef.current = value;
    if (!editingRef.current && timerRef.current === null) {
      applyLocal(value, format(value));
    }
  }, [value, format, applyLocal]);

  const handleSliderChange = (next: number[]) => {
    if (next.length === 0) return;
    const candidate = next[0];
    if (candidate === localRef.current) return;
    const clamped = clamp(candidate);
    applyLocal(clamped, format(clamped));
    schedule(clamped);
  };

  const handleTextChange = (raw: string) => {
    textRef.current = raw;
    setTextState(raw);
    if (raw.trim() === "") return;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    // 输入过程中仅在范围内时更新滑块并安排提交；越界值在失焦时夹紧提交。
    if (parsed >= min && parsed <= max) {
      const clamped = clamp(parsed);
      localRef.current = clamped;
      setLocalValue(clamped);
      schedule(clamped);
    } else {
      localRef.current = clamp(parsed);
      setLocalValue(clamp(parsed));
    }
  };

  const commitFromInput = () => {
    const parsed = Number.parseFloat(textRef.current);
    const candidate = Number.isFinite(parsed) ? parsed : localRef.current;
    const clamped = clamp(candidate);
    if (timerRef.current !== null || clamped !== valueRef.current) {
      flush(clamped);
    } else {
      applyLocal(clamped, format(clamped));
    }
  };

  const handleInputBlur = () => {
    editingRef.current = false;
    if (disabled) return;
    commitFromInput();
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
      return;
    }
    if (event.key === "Escape") {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      applyLocal(valueRef.current, format(valueRef.current));
    }
  };

  return (
    <div
      className={cn("flex flex-col gap-2", className)}
      onFocusCapture={() => {
        editingRef.current = true;
      }}
      onBlurCapture={() => {
        editingRef.current = false;
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={inputId}>{label}</Label>
        <div className="flex items-center gap-1.5">
          <Input
            ref={inputRef}
            id={inputId}
            type="number"
            inputMode="decimal"
            aria-label={label}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            value={text}
            onChange={(event) => handleTextChange(event.target.value)}
            onFocus={() => {
              editingRef.current = true;
            }}
            onBlur={handleInputBlur}
            onKeyDown={handleInputKeyDown}
            className="h-7 w-20 px-2 text-right font-mono text-[11.5px] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          {unit ? <span className="text-[11px] text-ink-faint">{unit}</span> : null}
        </div>
      </div>
      <Slider
        thumbLabel={label}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={[localValue]}
        onValueChange={handleSliderChange}
        onFocus={() => {
          editingRef.current = true;
        }}
        onBlur={() => {
          editingRef.current = false;
        }}
      />
      {hint ? <p className="text-[11px] leading-relaxed text-ink-faint">{hint}</p> : null}
    </div>
  );
}
