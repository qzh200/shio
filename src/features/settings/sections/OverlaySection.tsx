import { useEffect, useState, type CSSProperties } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, LoaderCircle, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { onOverlayVisibility } from "@/lib/api/events";
import { getOverlayVisible, resetOverlayPosition, snapOverlay, toggleOverlay } from "@/lib/api/overlay";
import { getSettings } from "@/lib/api/settings";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import type { OverlaySettings, OverlaySnap, ThemeMode } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AdvancedSection, BusyButton, Field, NumberSliderField, SettingTextInput, SwitchRow, useDebouncedText } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { OVERLAY_LINE_HEIGHT, resolveOverlayStyle, resolveOverlayTextEffects } from "@/features/overlay/overlayStyle";
import { OVERLAY_LAYOUT_OPTIONS, OVERLAY_SNAP_OPTIONS, OVERLAY_STYLE_PRESET_OPTIONS, OVERLAY_TEXT_ALIGN_OPTIONS, isOverlayStyleLocked, overlayFontOptions } from "@/features/overlay/overlayOptions";
import { useRequest } from "../helpers";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "../useSettings";
const DEFAULT_FONT_VALUE = "__default__", AUTO_FONT_HINT = "已开启自动字号，字号会根据行数与窗口高度自动计算；关闭自动字号后可手动调整。", LOCKED_STYLE_HINT = "该预设使用固定的透明度，切换到自定义可调整。";
const MAIN_SLIDERS: ReadonlyArray<{ key: "opacity" | "fontSize"; label: string; min: number; max: number; step: number; unit?: string; decimals?: number }> = [
  { key: "opacity", label: "不透明度", min: 0.2, max: 1, step: 0.01, decimals: 2 }, { key: "fontSize", label: "字号", min: 14, max: 48, step: 1, unit: "px" },
];
const ADVANCED_SLIDERS: ReadonlyArray<{ key: "textShadow" | "textStroke"; label: string; min: number; max: number; step: number; unit?: string }> = [
  { key: "textShadow", label: "文字阴影", min: 0, max: 100, step: 5, unit: "%" }, { key: "textStroke", label: "文字描边", min: 0, max: 100, step: 5, unit: "%" },
];
const MAIN_SWITCHES: ReadonlyArray<{ key: "showOriginal" | "showTranslation" | "clickThrough" | "locked"; id: string; label: string; description: string }> = [
  { key: "showOriginal", id: "settings-overlay-show-original", label: "显示原文", description: "在译文下方同时显示识别出的原文。" }, { key: "showTranslation", id: "settings-overlay-show-translation", label: "显示译文", description: "在悬浮窗中显示翻译结果。" },
  { key: "clickThrough", id: "settings-overlay-click-through", label: "点击穿透", description: "开启后鼠标事件穿过悬浮窗，适合纯观看场景。" }, { key: "locked", id: "settings-overlay-locked", label: "锁定位置", description: "锁定后无法拖动悬浮窗位置。" },
];
const ADVANCED_SWITCHES: ReadonlyArray<{ key: "highlightCurrent" | "directionLabels" | "autoDirection" | "followActiveMonitor"; id: string; label: string; description: string }> = [
  { key: "highlightCurrent", id: "settings-overlay-highlight-current", label: "高亮当前行", description: "强调最新一条字幕，弱化较早的字幕。" },
  { key: "directionLabels", id: "settings-overlay-direction-labels", label: "显示翻译方向", description: "在字幕前显示源语言 → 目标语言标签。" }, { key: "autoDirection", id: "settings-overlay-auto-direction", label: "自动文字方向", description: "目标或源语言为阿拉伯语、希伯来语、波斯语、乌尔都语时自动从右向左排版。" },
  { key: "followActiveMonitor", id: "settings-overlay-follow-active-monitor", label: "跟随活动显示器", description: "贴靠悬浮窗时使用鼠标所在的显示器，而不是主显示器。" },
];
function ColorField({ id, label, value, fallback, onCommit }: { id: string; label: string; value: string; fallback: string; onCommit: (value: string) => Promise<unknown> | void }) {
  const { t } = useI18n(), trimmed = value.trim(), pickerValue = /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : fallback, picker = useDebouncedText({ value, onCommit, debounceMs: 180, trim: true });
  return (
    <div className="flex flex-col gap-2"><Label htmlFor={id}>{label}</Label><div className="flex items-center gap-2"><input type="color" aria-label={t("{label}取色器", { label })} value={pickerValue} onChange={(event) => picker.handleChange(event.target.value)} onFocus={picker.handleFocus} onBlur={picker.handleBlur} className="h-9 w-12 shrink-0 cursor-pointer rounded-md border border-line-strong bg-[var(--surface-2)] p-1" /><SettingTextInput id={id} value={value} placeholder={fallback} mono onCommit={(next) => onCommit(next.trim())} /></div></div>
  );
}
function OverlayPreview({ value, theme }: { value: OverlaySettings; theme: ThemeMode }) {
  const { t } = useI18n(), resolvedTheme = useTheme(theme), resolved = resolveOverlayStyle(value, resolvedTheme), effects = resolveOverlayTextEffects(value, resolved.darkSurface);
  const effectiveFontSize = value.autoFont ? Math.min(48, Math.max(14, value.height / 1.7)) : value.fontSize;
  const surfaceStyle: CSSProperties = { opacity: resolved.opacity, ...(resolved.background ? { background: resolved.background } : {}), ...(resolved.transparent ? { background: "transparent" } : {}) };
  const contentStyle: CSSProperties = { fontSize: `${effectiveFontSize}px`, textAlign: value.textAlign, ...(resolved.textColor ? { color: resolved.textColor } : {}) };
  const textEffectStyle = (fontSize: string): CSSProperties => ({ fontSize, lineHeight: OVERLAY_LINE_HEIGHT, textShadow: effects.textShadow, ...(effects.textStroke ? { WebkitTextStroke: effects.textStroke } : {}), ...(value.fontFamily ? { fontFamily: value.fontFamily } : {}) });
  const originalColor = resolved.textColor ? { color: resolved.mutedTextColor ?? `color-mix(in srgb, ${resolved.textColor} 78%, transparent)` } : undefined, sideBySide = value.layout === "side-by-side" && value.showTranslation && value.showOriginal;
  return (
    <div data-testid="overlay-preview" className="flex flex-col gap-2">
      <span className="text-[11px] font-medium text-ink-faint">{t("实时预览")}</span>
      <div className="relative flex h-[160px] flex-col overflow-hidden rounded-xl border border-line bg-[var(--surface-3)] p-2">
        <div className={cn("overlay-surface pointer-events-none relative flex h-full w-full flex-col justify-center overflow-hidden rounded-lg px-4 py-2", resolved.contrast === "high" && "overlay-contrast-high")} style={surfaceStyle}>
          <div className={cn("overlay-text flex flex-col gap-1 text-foreground", sideBySide && "grid grid-cols-2 items-start gap-x-4")} style={contentStyle}>{value.showTranslation ? <p className={cn("m-0 whitespace-pre-wrap break-words font-semibold", sideBySide && "min-w-0")} style={textEffectStyle("1em")}>{t("示例字幕")}</p> : null}{value.showOriginal ? <p className={cn("m-0 whitespace-pre-wrap break-words", !value.showTranslation ? "font-medium text-foreground" : "text-ink-muted", sideBySide && "min-w-0")} style={{ ...textEffectStyle(value.showTranslation ? "0.78em" : "1em"), ...originalColor }}>{t("示例原文")}</p> : null}</div>
        </div>
      </div>
    </div>);
}
export interface OverlaySectionProps { value: OverlaySettings; theme?: ThemeMode }
/** 悬浮窗外观与交互：每次调整经防抖补丁自动保存，后端立即应用到悬浮窗预览。 */
export function OverlaySection({ value, theme = "system" }: OverlaySectionProps) {
  const { t } = useI18n(), queryClient = useQueryClient(), patch = usePatchSettings();
  const { busy: toggling, run: runToggle } = useRequest(), { busy: snapping, run: runSnap } = useRequest(), { busy: resettingPosition, run: runResetPosition } = useRequest();
  const [overlayVisible, setOverlayVisible] = useState<boolean | null>(null);
  const fontValue = value.fontFamily === "" ? DEFAULT_FONT_VALUE : value.fontFamily, fontOptions = overlayFontOptions(value.fontFamily), styleLocked = isOverlayStyleLocked(value.stylePreset);
  const defaultTextColor = resolveOverlayStyle(value, useTheme(theme)).darkSurface ? "#ffffff" : "#111111";
  useEffect(() => {
    let disposed = false;
    getOverlayVisible().then((visible) => { if (!disposed) setOverlayVisible(visible); }).catch((error: unknown) => console.error("读取悬浮窗可见状态失败", error));
    const unlisten = onOverlayVisibility((visible) => { if (!disposed) setOverlayVisible(visible); });
    return () => { disposed = true; void unlisten.then((off) => off()); };
  }, []);
  const refreshSettings = async () => { queryClient.setQueryData(SETTINGS_QUERY_KEY, await getSettings()); };
  const syncVisibility = async () => { try { setOverlayVisible(await getOverlayVisible()); } catch (error: unknown) { console.error("读取悬浮窗可见状态失败", error); } };
  const handleToggle = () => runToggle(async () => { await toggleOverlay(); await syncVisibility(); }, { prefix: "切换悬浮窗失败" });
  const handleSnap = (slot: OverlaySnap) => { if (slot === "none") { void patch({ overlay: { snapPosition: "none" } }); return; } void runSnap(async () => { await snapOverlay(slot); await refreshSettings(); }, { prefix: "调整悬浮窗位置失败" }); };
  const handleResetPosition = () => runResetPosition(async () => { queryClient.setQueryData(SETTINGS_QUERY_KEY, await resetOverlayPosition()); toast.success(t("悬浮窗位置已重置")); }, { prefix: "重置悬浮窗位置失败" });
  return (
    <div className="flex flex-col gap-5"><OverlayPreview value={value} theme={theme} />
      <div className="grid gap-5 border-b border-line pb-5 sm:grid-cols-2"><SegmentedField label={t("排版")} labelId="settings-overlay-layout-label" value={value.layout} options={OVERLAY_LAYOUT_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("左右并排会在同一行同时显示原文与译文。")} onChange={(layout) => void patch({ overlay: { layout } })} /><SegmentedField label={t("样式预设")} labelId="settings-overlay-style-label" value={value.stylePreset} options={OVERLAY_STYLE_PRESET_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("预设样式会统一调整颜色与排版；选择「自定义」可手动设置背景色与透明度。")} onChange={(stylePreset) => void patch({ overlay: { stylePreset } })} /></div>
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        {MAIN_SLIDERS.map((field) => { const disabled = field.key === "opacity" && styleLocked, hint = field.key === "opacity" && styleLocked ? t(LOCKED_STYLE_HINT) : field.key === "fontSize" && value.autoFont ? t(AUTO_FONT_HINT) : undefined; return <NumberSliderField key={field.key} label={t(field.label)} value={value[field.key]} min={field.min} max={field.max} step={field.step} unit={field.unit} decimals={field.decimals} disabled={field.key === "fontSize" && value.autoFont || disabled} hint={hint} onCommit={(next) => void patch({ overlay: { [field.key]: next } as Partial<OverlaySettings> })} />; })}
        <SegmentedField label={t("文字对齐")} labelId="settings-overlay-text-align-label" value={value.textAlign} options={OVERLAY_TEXT_ALIGN_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("控制字幕文字在悬浮窗中的对齐方式。")} onChange={(textAlign) => void patch({ overlay: { textAlign } })} /></div>
      <div className="grid gap-2.5 border-t border-line pt-5 md:grid-cols-2 lg:grid-cols-3">{MAIN_SWITCHES.map((field) => <SwitchRow key={field.key} id={field.id} label={t(field.label)} description={t(field.description)} checked={value[field.key]} onCheckedChange={(checked) => void patch({ overlay: { [field.key]: checked } as Partial<OverlaySettings> })} />)}</div>
      <div className="flex flex-col gap-5 border-t border-line pt-5"><div className="flex flex-col gap-2"><Label id="settings-overlay-snap-label" htmlFor="settings-overlay-snap">{t("贴靠位置")}</Label><div className="flex flex-wrap items-center gap-2"><Select value={value.snapPosition} onValueChange={(next) => handleSnap(next as OverlaySnap)}><SelectTrigger id="settings-overlay-snap" aria-labelledby="settings-overlay-snap-label" className="w-[168px]"><SelectValue /></SelectTrigger><SelectContent>{OVERLAY_SNAP_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent></Select><BusyButton variant="outline" size="sm" icon={RotateCcw} busy={resettingPosition} onClick={() => void handleResetPosition()}>{t("重置悬浮窗位置")}</BusyButton>{snapping ? <span className="flex items-center gap-1.5 text-[11.5px] text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在贴靠…")}</span> : null}</div><p className="text-[11.5px] leading-relaxed text-ink-faint">{t("把悬浮窗贴靠到显示器工作区边缘；开启「跟随活动显示器」时会贴靠到鼠标所在的显示器。")}</p></div>
        <div className="flex flex-wrap items-center gap-3"><BusyButton variant="outline" icon={overlayVisible === false ? Eye : EyeOff} busy={toggling} disabled={overlayVisible === null} onClick={() => void handleToggle()}>{overlayVisible === null ? t("读取中…") : overlayVisible ? t("隐藏悬浮窗") : t("显示悬浮窗")}</BusyButton><Badge variant={overlayVisible ? "success" : "outline"} role="status">{overlayVisible === null ? t("读取中…") : overlayVisible ? t("显示中") : t("已隐藏")}</Badge></div></div>
      <AdvancedSection>
        <Field id="settings-overlay-font-family" label={t("字体")}><Select value={fontValue} onValueChange={(next) => void patch({ overlay: { fontFamily: next === DEFAULT_FONT_VALUE ? "" : next } })}><SelectTrigger id="settings-overlay-font-family" aria-label={t("字体")}><SelectValue placeholder={t("系统默认字体")} /></SelectTrigger><SelectContent><SelectItem value={DEFAULT_FONT_VALUE}>{t("系统默认字体")}</SelectItem>{fontOptions.filter((option) => option.value !== "").map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent></Select><p className="text-[11.5px] leading-relaxed text-ink-faint">{t("字体需要已安装在系统中，否则会回退到系统默认字体。")}</p></Field>
        <SwitchRow id="settings-overlay-auto-font" label={t("自动字号")} description={t("根据字幕行数与悬浮窗高度自动调整字号。")} checked={value.autoFont} onCheckedChange={(autoFont) => void patch({ overlay: { autoFont } })} />
        {ADVANCED_SLIDERS.map((field) => <NumberSliderField key={field.key} label={t(field.label)} value={value[field.key]} min={field.min} max={field.max} step={field.step} unit={field.unit} onCommit={(next) => void patch({ overlay: { [field.key]: next } as Partial<OverlaySettings> })} />)}
        {ADVANCED_SWITCHES.map((field) => <SwitchRow key={field.key} id={field.id} label={t(field.label)} description={t(field.description)} checked={value[field.key]} onCheckedChange={(checked) => void patch({ overlay: { [field.key]: checked } as Partial<OverlaySettings> })} />)}
        {value.stylePreset === "custom" ? <><ColorField id="settings-overlay-text-color" label={t("字体颜色")} value={value.textColor} fallback={defaultTextColor} onCommit={(textColor) => patch({ overlay: { textColor } })} /><ColorField id="settings-overlay-background-color" label={t("背景颜色")} value={value.backgroundColor} fallback="#0b1219" onCommit={(backgroundColor) => patch({ overlay: { backgroundColor } })} /></> : null}
      </AdvancedSection>
    </div>);
}
