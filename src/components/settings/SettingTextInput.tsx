import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useDebouncedText } from "./useDebouncedText";

export interface SettingTextInputProps {
  id: string;
  value: string;
  onCommit: (value: string) => Promise<unknown | null> | void;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  mono?: boolean;
  autoComplete?: string;
  ariaLabel?: string;
  className?: string;
}

/** 自动保存文本输入：输入即更新本地显示，450ms 防抖 / 失焦 / Enter 提交。 */
export function SettingTextInput({
  id,
  value,
  onCommit,
  placeholder,
  disabled,
  readOnly,
  mono,
  autoComplete = "off",
  ariaLabel,
  className,
}: SettingTextInputProps) {
  const field = useDebouncedText({ value, onCommit, disabled, readOnly });
  return (
    <Input
      id={id}
      type="text"
      autoComplete={autoComplete}
      aria-label={ariaLabel}
      value={field.text}
      placeholder={placeholder}
      disabled={disabled}
      readOnly={readOnly}
      onChange={(event) => field.handleChange(event.target.value)}
      onFocus={field.handleFocus}
      onBlur={field.handleBlur}
      onKeyDown={field.handleKeyDown}
      className={cn(mono && "font-mono text-xs", className)}
    />
  );
}
