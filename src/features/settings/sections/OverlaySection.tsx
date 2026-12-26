import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Eye, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { resetOverlayPosition, setOverlayPreset, toggleOverlay } from "@/lib/api/overlay";
import { useI18n } from "@/lib/i18n";
import type { OverlayContrast, OverlayPreset, OverlaySettings } from "@/types";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BusyButton, Field, NumberSliderField, SettingTextInput, SwitchRow, useDebouncedText } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { OVERLAY_STYLE_PRESET_OPTIONS } from "@/components/settings/options";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "../useSettings";
const CONTRAST_OPTIONS: ReadonlyArray<{ value: OverlayContrast; label: string }> = [{ value: "normal", label: "标准" }, { value: "high", label: "高对比" }];
const PRESET_OPTIONS: ReadonlyArray<{ value: OverlayPreset; label: string }> = [{ value: "top-center", label: "顶部居中" }, { value: "bottom-center", label: "底部居中" }, { value: "top-right", label: "右上角" }];
const DEFAULT_FONT_VALUE = "__default__";
const FONT_FAMILIES: ReadonlyArray<string> = ["Segoe UI", "Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", "Cascadia Code", "Consolas"];
const SLIDERS: ReadonlyArray<{ key: "opacity" | "fontSize" | "maxLines" | "width" | "height"; label: string; min: number; max: number; step: number; unit?: string; decimals?: number; hint?: string }> = [
  { key: "opacity", label: "不透明度", min: 0.2, max: 1, step: 0.01, decimals: 2 },
  { key: "fontSize", label: "字号", min: 14, max: 48, step: 1, unit: "px" },
  { key: "maxLines", label: "最大行数", min: 1, max: 8, step: 1, unit: "行" },
  { key: "width", label: "悬浮窗宽度", min: 320, max: 1200, step: 10, unit: "px" },
  { key: "height", label: "悬浮窗高度", min: 120, max: 900, step: 10, unit: "px" },
];
const SWITCHES: ReadonlyArray<{ key: "showOriginal" | "showTranslation" | "clickThrough" | "locked" | "autoFont" | "highlightTerms" | "speakerLabels" | "directionLabels"; id: string; label: string; description: string }> = [
  { key: "showOriginal", id: "settings-overlay-show-original", label: "显示原文", description: "在译文下方同时显示识别出的原文。" },
  { key: "showTranslation", id: "settings-overlay-show-translation", label: "显示译文", description: "在悬浮窗中显示翻译结果。" },
  { key: "clickThrough", id: "settings-overlay-click-through", label: "点击穿透", description: "开启后鼠标事件穿过悬浮窗，适合纯观看场景。" },
  { key: "locked", id: "settings-overlay-locked", label: "锁定位置", description: "锁定后无法拖动悬浮窗位置。" },
  { key: "autoFont", id: "settings-overlay-auto-font", label: "自动字号", description: "根据字幕行数与悬浮窗高度自动调整字号。" },
  { key: "highlightTerms", id: "settings-overlay-highlight-terms", label: "高亮术语", description: "在字幕中高亮术语表命中的词语。" },
  { key: "speakerLabels", id: "settings-overlay-speaker-labels", label: "显示说话人", description: "在字幕前显示说话人标签（需要开启说话人分离）。" },
  { key: "directionLabels", id: "settings-overlay-direction-labels", label: "显示翻译方向", description: "在字幕前显示源语言 → 目标语言标签。" },
];
function ColorField({ id, label, value, fallback, onCommit }: { id: string; label: string; value: string; fallback: string; onCommit: (value: string) => Promise<unknown> | void }) {
  const { t } = useI18n();
  const trimmed = value.trim();
  const pickerValue = /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : fallback;
  const picker = useDebouncedText({ value, onCommit, debounceMs: 180, trim: true });
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <input type="color" aria-label={t("{label}取色器", { label })} value={pickerValue} onChange={(event) => picker.handleChange(event.target.value)} onFocus={picker.handleFocus} onBlur={picker.handleBlur} className="h-9 w-12 shrink-0 cursor-pointer rounded-md border border-line-strong bg-[var(--surface-2)] p-1" />
        <SettingTextInput id={id} value={value} placeholder={fallback} mono onCommit={(next) => onCommit(next.trim())} />
      </div>
    </div>
  );
}
export interface OverlaySectionProps { value: OverlaySettings }
/** 悬浮窗外观与交互：每次调整经防抖补丁自动保存，后端立即应用到悬浮窗预览。 */
export function OverlaySection({ value }: OverlaySectionProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient(), patch = usePatchSettings();
  const [toggling, setToggling] = useState(false), [presetting, setPresetting] = useState<OverlayPreset | null>(null), [resettingPosition, setResettingPosition] = useState(false);
  const fontValue = value.fontFamily === "" ? DEFAULT_FONT_VALUE : value.fontFamily;
  const fontOptions = value.fontFamily === "" || FONT_FAMILIES.includes(value.fontFamily) ? FONT_FAMILIES : [value.fontFamily, ...FONT_FAMILIES];
  const handleToggle = async () => {
    if (toggling) return;
    setToggling(true);
    try { await toggleOverlay(); } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("切换悬浮窗失败"), error: toErrorMessage(error) })); } finally { setToggling(false); }
  };
  const handlePreset = async (preset: OverlayPreset) => {
    if (presetting !== null) return;
    setPresetting(preset);
    try { queryClient.setQueryData(SETTINGS_QUERY_KEY, await setOverlayPreset(preset)); } catch (error) { toast.error(t("调整悬浮窗位置失败：{error}", { error: toErrorMessage(error) })); } finally { setPresetting(null); }
  };
  const handleResetPosition = async () => {
    if (resettingPosition) return;
    setResettingPosition(true);
    try { queryClient.setQueryData(SETTINGS_QUERY_KEY, await resetOverlayPosition()); toast.success(t("悬浮窗位置已重置")); } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("重置悬浮窗位置失败"), error: toErrorMessage(error) })); } finally { setResettingPosition(false); }
  };
  return (
    <div className="flex flex-col gap-5">
      <SegmentedField label={t("样式预设")} labelId="settings-overlay-style-label" value={value.stylePreset} options={OVERLAY_STYLE_PRESET_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("预设样式会统一调整颜色与排版；选择「自定义」可手动设置颜色。")} onChange={(stylePreset) => void patch({ overlay: { stylePreset } })} />
      <div className="grid gap-x-8 gap-y-5 border-t border-line pt-5 sm:grid-cols-2 lg:grid-cols-3">
        {SLIDERS.map((field) => <NumberSliderField key={field.key} label={t(field.label)} value={value[field.key]} min={field.min} max={field.max} step={field.step} unit={field.unit === "行" ? t("行") : field.unit} decimals={field.decimals} hint={field.hint ? t(field.hint) : undefined} onCommit={(next) => void patch({ overlay: { [field.key]: next } as Partial<OverlaySettings> })} />)}
      </div>
      <div className="grid gap-5 border-t border-line pt-5 sm:grid-cols-2">
        <Field id="settings-overlay-font-family" label={t("字体")}>
          <Select value={fontValue} onValueChange={(next) => void patch({ overlay: { fontFamily: next === DEFAULT_FONT_VALUE ? "" : next } })}>
            <SelectTrigger id="settings-overlay-font-family" aria-label={t("字体")}><SelectValue placeholder={t("系统默认字体")} /></SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_FONT_VALUE}>{t("系统默认字体")}</SelectItem>
              {fontOptions.map((family) => <SelectItem key={family} value={family}>{family}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("字体需要已安装在系统中，否则会回退到系统默认字体。")}</p>
        </Field>
        <SegmentedField label={t("对比度")} labelId="settings-overlay-contrast-label" value={value.contrast} options={CONTRAST_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("提高字幕与背景的区分度。")} onChange={(contrast) => void patch({ overlay: { contrast } })} />
      </div>
      {value.stylePreset === "custom" ? (
        <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
          <ColorField id="settings-overlay-background-color" label={t("背景颜色")} value={value.backgroundColor} fallback="#0b1219" onCommit={(backgroundColor) => patch({ overlay: { backgroundColor } })} />
          <ColorField id="settings-overlay-text-color" label={t("文字颜色")} value={value.textColor} fallback="#ffffff" onCommit={(textColor) => patch({ overlay: { textColor } })} />
        </div>
      ) : null}
      <div className="grid gap-2.5 border-t border-line pt-5 md:grid-cols-2 lg:grid-cols-3">
        {SWITCHES.map((field) => <SwitchRow key={field.key} id={field.id} label={t(field.label)} description={t(field.description)} checked={value[field.key]} onCheckedChange={(checked) => void patch({ overlay: { [field.key]: checked } as Partial<OverlaySettings> })} />)}
      </div>
      <div className="flex flex-col gap-5 border-t border-line pt-5">
        <div className="flex flex-col gap-2">
          <span id="settings-overlay-preset-label" className="text-xs font-medium text-ink-muted">{t("位置预设")}</span>
          <div role="group" aria-labelledby="settings-overlay-preset-label" className="flex flex-wrap items-center gap-2">
            {PRESET_OPTIONS.map((option) => <BusyButton key={option.value} variant="outline" size="sm" className="rounded-lg" disabled={presetting !== null} busy={presetting === option.value} onClick={() => void handlePreset(option.value)}>{t(option.label)}</BusyButton>)}
            <BusyButton variant="outline" size="sm" className="rounded-lg" icon={RotateCcw} busy={resettingPosition} disabled={presetting !== null} onClick={() => void handleResetPosition()}>{t("重置悬浮窗位置")}</BusyButton>
          </div>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("把悬浮窗贴靠到当前显示器的预设位置；重置会清除所有显示器上单独保存的位置。")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <BusyButton variant="outline" icon={Eye} busy={toggling} onClick={() => void handleToggle()}>{t("显示/隐藏悬浮窗")}</BusyButton>
        </div>
      </div>
    </div>
  );
}
