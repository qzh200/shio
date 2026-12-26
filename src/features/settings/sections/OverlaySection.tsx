import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Eye, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { setOverlayPreset, toggleOverlay } from "@/lib/api/overlay";
import type { OverlayContrast, OverlayPreset, OverlaySettings } from "@/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { SliderField } from "./SliderField";

const CONTRAST_OPTIONS: ReadonlyArray<{ value: OverlayContrast; label: string }> = [
  { value: "normal", label: "标准" },
  { value: "high", label: "高对比" },
];

const PRESET_OPTIONS: ReadonlyArray<{ value: OverlayPreset; label: string }> = [
  { value: "top-center", label: "顶部居中" },
  { value: "bottom-center", label: "底部居中" },
  { value: "top-right", label: "右上角" },
];

interface SwitchRowProps {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

function SwitchRow({ id, label, description, checked, onCheckedChange }: SwitchRowProps) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3">
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id} className="text-ink">
          {label}
        </Label>
        <p className="text-[11px] leading-relaxed text-ink-faint">{description}</p>
      </div>
      <Switch id={id} aria-label={label} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

export interface OverlaySectionProps {
  value: OverlaySettings;
  onChange: (next: OverlaySettings) => void;
  /** 表单是否有未保存修改；有修改时禁止调整悬浮窗预设位置。 */
  dirty: boolean;
}

export function OverlaySection({ value, onChange, dirty }: OverlaySectionProps) {
  const queryClient = useQueryClient();
  const [toggling, setToggling] = useState(false);
  const [presetting, setPresetting] = useState<OverlayPreset | null>(null);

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

  const handlePreset = async (preset: OverlayPreset) => {
    if (dirty || presetting !== null) return;
    setPresetting(preset);
    try {
      const saved = await setOverlayPreset(preset);
      queryClient.setQueryData(["settings"], saved);
    } catch (error) {
      toast.error(`调整悬浮窗位置失败：${toErrorMessage(error)}`);
    } finally {
      setPresetting(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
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
        <SliderField
          label="宽度"
          value={value.width}
          min={320}
          max={2400}
          step={20}
          onChange={(width) => onChange({ ...value, width })}
          formatValue={(next) => `${next} px`}
          hint="范围 320–2400 px。"
        />
        <SliderField
          label="高度"
          value={value.height}
          min={120}
          max={1200}
          step={10}
          onChange={(height) => onChange({ ...value, height })}
          formatValue={(next) => `${next} px`}
          hint="范围 120–1200 px。"
        />
      </div>

      <div className="grid gap-5 border-t border-line pt-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <span id="settings-overlay-contrast-label" className="text-xs font-medium text-ink-muted">
            对比度
          </span>
          <div
            role="group"
            aria-labelledby="settings-overlay-contrast-label"
            className="segmented w-fit"
          >
            {CONTRAST_OPTIONS.map((option) => {
              const active = value.contrast === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    if (!active) onChange({ ...value, contrast: option.value });
                  }}
                  className="segmented-item"
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">
            保存后立即生效；高对比模式提高字幕与背景的区分度。
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <span id="settings-overlay-preset-label" className="text-xs font-medium text-ink-muted">
            位置预设
          </span>
          <div
            role="group"
            aria-labelledby="settings-overlay-preset-label"
            className="flex flex-wrap items-center gap-2"
          >
            {PRESET_OPTIONS.map((option) => (
              <Button
                key={option.value}
                variant="outline"
                size="sm"
                className="rounded-lg"
                disabled={dirty || presetting !== null}
                aria-busy={presetting === option.value}
                onClick={() => void handlePreset(option.value)}
              >
                {presetting === option.value ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : null}
                {option.label}
              </Button>
            ))}
          </div>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">
            {dirty
              ? "保存或撤销修改后调整位置"
              : "把悬浮窗贴靠到当前显示器的预设位置。"}
          </p>
        </div>
      </div>

      <div className="grid gap-2.5 md:grid-cols-3">
        <SwitchRow
          id="settings-overlay-show-original"
          label="显示原文"
          description="在译文下方同时显示识别出的原文。"
          checked={value.showOriginal}
          onCheckedChange={(showOriginal) => onChange({ ...value, showOriginal })}
        />
        <SwitchRow
          id="settings-overlay-click-through"
          label="点击穿透"
          description="开启后鼠标事件穿过悬浮窗，适合纯观看场景。"
          checked={value.clickThrough}
          onCheckedChange={(clickThrough) => onChange({ ...value, clickThrough })}
        />
        <SwitchRow
          id="settings-overlay-locked"
          label="锁定位置"
          description="锁定后无法拖动悬浮窗位置。"
          checked={value.locked}
          onCheckedChange={(locked) => onChange({ ...value, locked })}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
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
        <span className="text-[11.5px] text-ink-faint">
          保存后悬浮窗外观立即生效；切换按钮直接显示或隐藏悬浮窗。
        </span>
      </div>
    </div>
  );
}
