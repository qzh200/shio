import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

export interface SwitchRowProps {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}

/** 带说明文字的开关行：切换即触发自动保存。 */
export function SwitchRow({
  id,
  label,
  description,
  checked,
  onCheckedChange,
  disabled,
}: SwitchRowProps) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-line bg-[var(--surface-1)] px-3.5 py-3">
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id} className="text-ink">
          {label}
        </Label>
        <p className="text-[11px] leading-relaxed text-ink-faint">{description}</p>
      </div>
      <Switch
        id={id}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}
