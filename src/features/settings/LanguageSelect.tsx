import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AUTO_LANGUAGE, LANGUAGES, languageLabel } from "@/lib/languages";
import { cn } from "@/lib/utils";

export interface LanguageSelectProps {
  value: string;
  onChange: (value: string) => void;
  includeAuto?: boolean;
  id?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

export function LanguageSelect({
  value,
  onChange,
  includeAuto = false,
  id,
  ariaLabel,
  disabled,
  className,
}: LanguageSelectProps) {
  const baseOptions = includeAuto
    ? [{ code: AUTO_LANGUAGE, name: languageLabel(AUTO_LANGUAGE) }, ...LANGUAGES]
    : LANGUAGES;
  // 保留未知语言码选项，避免已保存的配置在下拉框中显示为空。
  const options =
    value === "" || baseOptions.some((option) => option.code === value)
      ? baseOptions
      : [...baseOptions, { code: value, name: languageLabel(value) }];

  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        className={cn("w-full", className)}
      >
        <SelectValue placeholder="选择语言" />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.code} value={option.code}>
            {option.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
