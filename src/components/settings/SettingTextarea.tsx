import { cn } from "@/lib/utils";
import { useDebouncedText } from "./useDebouncedText";

export interface SettingTextareaProps {
  id: string;
  value: string;
  onCommit: (value: string) => Promise<unknown | null> | void;
  placeholder?: string;
  rows?: number;
  disabled?: boolean;
  className?: string;
}

/** 自动保存多行文本：450ms 防抖 / 失焦提交，卸载时冲刷。 */
export function SettingTextarea({
  id,
  value,
  onCommit,
  placeholder,
  rows = 4,
  disabled,
  className,
}: SettingTextareaProps) {
  const field = useDebouncedText({
    value,
    onCommit,
    disabled,
    commitOnEnter: false,
  });
  return (
    <textarea
      id={id}
      rows={rows}
      value={field.text}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(event) => field.handleChange(event.target.value)}
      onFocus={field.handleFocus}
      onBlur={field.handleBlur}
      onKeyDown={field.handleKeyDown}
      className={cn(
        "min-h-24 w-full resize-y rounded-md border border-line-strong bg-[var(--surface-2)] px-3 py-2 text-[13px] leading-relaxed text-ink transition-[border-color,box-shadow] duration-150 placeholder:text-ink-faint focus-visible:border-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    />
  );
}
