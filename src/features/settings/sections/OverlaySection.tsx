import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Eye } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { setOverlayPreset, toggleOverlay } from "@/lib/api/overlay";
import type { OverlayContrast, OverlayPreset, OverlaySettings } from "@/types";
import { BusyButton, NumberSliderField, SwitchRow } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "../useSettings";
const CONTRAST_OPTIONS: ReadonlyArray<{ value: OverlayContrast; label: string }> = [{ value: "normal", label: "标准" }, { value: "high", label: "高对比" }];
const PRESET_OPTIONS: ReadonlyArray<{ value: OverlayPreset; label: string }> = [{ value: "top-center", label: "顶部居中" }, { value: "bottom-center", label: "底部居中" }, { value: "top-right", label: "右上角" }];
const SLIDERS: ReadonlyArray<{ key: "opacity" | "fontSize" | "maxLines" | "width" | "height"; label: string; min: number; max: number; step: number; unit?: string; decimals?: number; hint?: string }> = [{ key: "opacity", label: "不透明度", min: 0.2, max: 1, step: 0.01, decimals: 2, hint: "范围 0.2 – 1.0。" }, { key: "fontSize", label: "字号", min: 14, max: 48, step: 1, unit: "px" }, { key: "maxLines", label: "最大行数", min: 1, max: 8, step: 1, unit: "行" }, { key: "width", label: "宽度", min: 320, max: 2400, step: 20, unit: "px", hint: "范围 320–2400 px。" }, { key: "height", label: "高度", min: 120, max: 1200, step: 10, unit: "px", hint: "范围 120–1200 px。" }];
const SWITCHES: ReadonlyArray<{ key: "showOriginal" | "clickThrough" | "locked"; id: string; label: string; description: string }> = [{ key: "showOriginal", id: "settings-overlay-show-original", label: "显示原文", description: "在译文下方同时显示识别出的原文。" }, { key: "clickThrough", id: "settings-overlay-click-through", label: "点击穿透", description: "开启后鼠标事件穿过悬浮窗，适合纯观看场景。" }, { key: "locked", id: "settings-overlay-locked", label: "锁定位置", description: "锁定后无法拖动悬浮窗位置。" }];
export interface OverlaySectionProps { value: OverlaySettings }
/** 悬浮窗外观与交互：每次调整经防抖补丁自动保存，后端立即应用到悬浮窗预览。 */
export function OverlaySection({ value }: OverlaySectionProps) {
  const queryClient = useQueryClient(), patch = usePatchSettings();
  const [toggling, setToggling] = useState(false), [presetting, setPresetting] = useState<OverlayPreset | null>(null);
  const handleToggle = async () => {
    if (toggling) return;
    setToggling(true);
    try { await toggleOverlay(); } catch (error) { toast.error(`切换悬浮窗失败：${toErrorMessage(error)}`); } finally { setToggling(false); }
  };
  const handlePreset = async (preset: OverlayPreset) => {
    if (presetting !== null) return;
    setPresetting(preset);
    try { queryClient.setQueryData(SETTINGS_QUERY_KEY, await setOverlayPreset(preset)); } catch (error) { toast.error(`调整悬浮窗位置失败：${toErrorMessage(error)}`); } finally { setPresetting(null); }
  };
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        {SLIDERS.map((field) => <NumberSliderField key={field.key} label={field.label} value={value[field.key]} min={field.min} max={field.max} step={field.step} unit={field.unit} decimals={field.decimals} hint={field.hint} onCommit={(next) => void patch({ overlay: { [field.key]: next } as Partial<OverlaySettings> })} />)}
      </div>
      <div className="grid gap-5 border-t border-line pt-5 sm:grid-cols-2">
        <SegmentedField label="对比度" labelId="settings-overlay-contrast-label" value={value.contrast} options={CONTRAST_OPTIONS} hint="高对比模式提高字幕与背景的区分度，立即生效。" onChange={(contrast) => void patch({ overlay: { contrast } })} />
        <div className="flex flex-col gap-2">
          <span id="settings-overlay-preset-label" className="text-xs font-medium text-ink-muted">位置预设</span>
          <div role="group" aria-labelledby="settings-overlay-preset-label" className="flex flex-wrap items-center gap-2">{PRESET_OPTIONS.map((option) => <BusyButton key={option.value} variant="outline" size="sm" className="rounded-lg" disabled={presetting !== null} busy={presetting === option.value} onClick={() => void handlePreset(option.value)}>{option.label}</BusyButton>)}</div>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">把悬浮窗贴靠到当前显示器的预设位置，点击后立即生效。</p>
        </div>
      </div>
      <div className="grid gap-2.5 border-t border-line pt-5 md:grid-cols-3">
        {SWITCHES.map((field) => <SwitchRow key={field.key} id={field.id} label={field.label} description={field.description} checked={value[field.key]} onCheckedChange={(checked) => void patch({ overlay: { [field.key]: checked } as Partial<OverlaySettings> })} />)}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
        <BusyButton variant="outline" icon={Eye} busy={toggling} onClick={() => void handleToggle()}>显示/隐藏悬浮窗</BusyButton>
        <span className="text-[11.5px] text-ink-faint">调整后悬浮窗外观立即生效；此按钮直接显示或隐藏悬浮窗。</span>
      </div>
    </div>
  );
}
