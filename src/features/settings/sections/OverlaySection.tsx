import { useState } from "react";
import {
  Eye,
  LoaderCircle,
  Lock,
  MousePointerClick,
  Type,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { toggleOverlay } from "@/lib/api/overlay";
import type { OverlaySettings } from "@/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { SliderField } from "./SliderField";

interface SwitchRowProps {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

function SwitchRow({
  id,
  label,
  description,
  icon: Icon,
  checked,
  onCheckedChange,
}: SwitchRowProps) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-border/70 bg-background/40 px-3 py-2.5">
      <div className="flex min-w-0 items-start gap-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor={id}>{label}</Label>
          <p className="text-[11px] leading-relaxed text-muted-foreground">{description}</p>
        </div>
      </div>
      <Switch id={id} aria-label={label} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

export interface OverlaySectionProps {
  value: OverlaySettings;
  onChange: (next: OverlaySettings) => void;
}

export function OverlaySection({ value, onChange }: OverlaySectionProps) {
  const [toggling, setToggling] = useState(false);

  const handleToggle = async () => {
    if (toggling) return;
    setToggling(true);
    try {
      await toggleOverlay();
    } catch (error) {
      toast.error(`切换悬浮窗失败：${toErrorMessage(error)}`);
    } finally {
      setToggling(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <SliderField
          label="不透明度"
          value={value.opacity}
          min={0.2}
          max={1}
          step={0.01}
          onChange={(opacity) => onChange({ ...value, opacity })}
          formatValue={(next) => `${Math.round(next * 100)}%`}
          hint="范围 20% – 100%。"
        />
        <SliderField
          label="字号"
          value={value.fontSize}
          min={14}
          max={48}
          step={1}
          onChange={(fontSize) => onChange({ ...value, fontSize })}
          formatValue={(next) => `${next} px`}
        />
        <SliderField
          label="最大行数"
          value={value.maxLines}
          min={1}
          max={8}
          step={1}
          onChange={(maxLines) => onChange({ ...value, maxLines })}
          formatValue={(next) => `${next} 行`}
        />
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <SwitchRow
          id="settings-overlay-show-original"
          label="显示原文"
          description="在译文下方同时显示识别出的原文。"
          icon={Type}
          checked={value.showOriginal}
          onCheckedChange={(showOriginal) => onChange({ ...value, showOriginal })}
        />
        <SwitchRow
          id="settings-overlay-click-through"
          label="点击穿透"
          description="开启后鼠标事件穿过悬浮窗，适合纯观看场景。"
          icon={MousePointerClick}
          checked={value.clickThrough}
          onCheckedChange={(clickThrough) => onChange({ ...value, clickThrough })}
        />
        <SwitchRow
          id="settings-overlay-locked"
          label="锁定位置"
          description="锁定后无法拖动悬浮窗位置。"
          icon={Lock}
          checked={value.locked}
          onCheckedChange={(locked) => onChange({ ...value, locked })}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-border/60 pt-4">
        <Button
          variant="outline"
          onClick={() => void handleToggle()}
          disabled={toggling}
          aria-busy={toggling}
        >
          {toggling ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Eye aria-hidden="true" />
          )}
          显示/隐藏悬浮窗
        </Button>
        <span className="text-[11px] text-muted-foreground">
          保存后悬浮窗外观立即生效；切换按钮直接显示或隐藏悬浮窗。
        </span>
      </div>
    </div>
  );
}
