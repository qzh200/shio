import { useEffect, useRef, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { ResolvedTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import type { OverlaySettings, OverlayStylePreset } from "@/types";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
const COLOR_DEFAULTS: Record<ResolvedTheme, { background: string; text: string }> = {
  light: { background: "#ffffff", text: "#0b1219" },
  dark: { background: "#0a0d12", text: "#eef2f7" },
};
const APPEARANCE_DEFAULTS: Partial<OverlaySettings> = {
  opacity: 0.86, fontSize: 22, maxLines: 3, showOriginal: true, contrast: "normal", backgroundColor: "", textColor: "",
  showTranslation: true, autoFont: false, fontFamily: "", stylePreset: "classic", highlightTerms: false, speakerLabels: true, directionLabels: false,
};
const STYLE_PRESET_OPTIONS: ReadonlyArray<{ value: OverlayStylePreset; label: string }> = [
  { value: "classic", label: "经典" },
  { value: "cinema", label: "影院" },
  { value: "minimal", label: "极简" },
  { value: "high-contrast", label: "高对比" },
  { value: "custom", label: "自定义" },
];
const FONT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "default", label: "系统默认" },
  { value: "Microsoft YaHei", label: "微软雅黑" },
  { value: "Segoe UI", label: "Segoe UI" },
  { value: "Noto Sans SC", label: "Noto Sans SC" },
  { value: "KaiTi", label: "楷体" },
];
interface CompactSliderProps {
  label: string; value: number; min: number; max: number; step: number; unit?: string; decimals?: number; disabled?: boolean;
  onCommit: (value: number) => void;
}
function CompactSlider({ label, value, min, max, step, unit, decimals = 0, disabled = false, onCommit }: CompactSliderProps) {
  const [local, setLocal] = useState(value);
  useEffect(() => { setLocal(value); }, [value]);
  const display = Number.isFinite(local) ? local : value;
  const text = decimals > 0 ? display.toFixed(decimals) : String(Math.round(display));
  return (
    <div className={cn("flex flex-col gap-0.5", disabled && "opacity-55")}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium leading-4 text-ink-muted">{label}</span>
        <span className="font-mono text-[11px] tabular-nums leading-4 text-ink">{text}{unit ? ` ${unit}` : ""}</span>
      </div>
      <Slider thumbLabel={label} min={min} max={max} step={step} value={[display]} disabled={disabled} onValueChange={(next) => { if (next.length > 0) setLocal(next[0]); }} onValueCommit={(next) => { if (next.length > 0) onCommit(next[0]); }} />
    </div>
  );
}
interface ColorFieldProps {
  id: string; label: string; value: string; fallback: string;
  onCommit: (value: string) => void;
}
function ColorField({ id, label, value, fallback, onCommit }: ColorFieldProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(value);
  const timer = useRef<number | null>(null);
  const latest = useRef(value);
  const draftRef = useRef(value);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  useEffect(() => {
    latest.current = value;
    draftRef.current = value;
    setDraft(value);
  }, [value]);
  const flush = (next: string) => {
    if (next === latest.current) return;
    latest.current = next;
    commitRef.current(next);
  };
  useEffect(() => () => {
    window.clearTimeout(timer.current ?? undefined);
    flush(draftRef.current);
  }, []);
  const handleChange = (next: string) => {
    draftRef.current = next;
    setDraft(next);
    window.clearTimeout(timer.current ?? undefined);
    timer.current = window.setTimeout(() => { timer.current = null; flush(draftRef.current); }, 180);
  };
  const handleReset = () => {
    window.clearTimeout(timer.current ?? undefined);
    timer.current = null;
    draftRef.current = "";
    setDraft("");
    flush("");
  };
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-[11.5px] font-medium text-ink-muted">{label}</label>
      <input id={id} type="color" aria-label={label} value={draft || fallback} onChange={(event) => handleChange(event.target.value)} className="h-6 w-8 cursor-pointer rounded-md border border-line-strong bg-transparent p-0.5 [&::-webkit-color-swatch]:rounded [&::-webkit-color-swatch-wrapper]:p-0" />
      <span className="w-14 font-mono text-[10.5px] tabular-nums text-ink-faint">{draft || t("默认")}</span>
      <button type="button" onClick={handleReset} disabled={draft === ""} className="rounded px-1 text-[11px] text-ink-muted transition-colors hover:text-ink disabled:pointer-events-none disabled:opacity-40">{t("重置")}</button>
    </div>
  );
}
export interface OverlaySettingsPanelProps {
  settings: OverlaySettings; theme: ResolvedTheme;
  onPatch: (patch: Partial<OverlaySettings>) => void;
  onClose: () => void;
}
/** 悬浮窗内的快捷设置面板：样式预设、字体、颜色、透明度、尺寸与显示开关。 */
export function OverlaySettingsPanel({ settings, theme, onPatch, onClose }: OverlaySettingsPanelProps) {
  const { t } = useI18n();
  const defaults = COLOR_DEFAULTS[theme];
  const styleLocked = settings.stylePreset !== "classic" && settings.stylePreset !== "custom";
  const fontValue = settings.fontFamily && FONT_OPTIONS.some((option) => option.value === settings.fontFamily) ? settings.fontFamily : "default";
  const switches: Array<{ id: string; label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }> = [
    { id: "show-original", label: t("显示原文"), checked: settings.showOriginal, onChange: (showOriginal) => onPatch({ showOriginal }) },
    { id: "show-translation", label: t("显示译文"), checked: settings.showTranslation, onChange: (showTranslation) => onPatch({ showTranslation }) },
    { id: "speaker-labels", label: t("说话人标签"), checked: settings.speakerLabels, onChange: (speakerLabels) => onPatch({ speakerLabels }) },
    { id: "direction-labels", label: t("方向标签"), checked: settings.directionLabels, onChange: (directionLabels) => onPatch({ directionLabels }) },
    { id: "highlight-terms", label: t("关键词高亮"), checked: settings.highlightTerms, onChange: (highlightTerms) => onPatch({ highlightTerms }) },
    { id: "auto-font", label: t("自动字号"), checked: settings.autoFont, onChange: (autoFont) => onPatch({ autoFont }) },
    { id: "contrast-high", label: t("高对比"), checked: settings.contrast === "high", disabled: styleLocked, onChange: (high) => onPatch({ contrast: high ? "high" : "normal" }) },
    { id: "locked", label: t("锁定位置"), checked: settings.locked, onChange: (locked) => onPatch({ locked }) },
  ];
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);
  return (
    <section id="overlay-settings-panel" data-testid="overlay-settings-panel" aria-label={t("悬浮窗设置")} className="absolute inset-x-2 bottom-2 top-9 z-30 flex flex-col gap-2 overflow-y-auto rounded-xl border border-line-strong bg-[var(--surface-1)] p-2.5 text-xs shadow-panel">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-ink">{t("悬浮窗设置")}</span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] text-ink-muted hover:text-ink" onClick={() => onPatch(APPEARANCE_DEFAULTS)}><RotateCcw aria-hidden="true" />{t("恢复默认外观")}</Button>
          <button type="button" aria-label={t("关闭悬浮窗设置")} onClick={onClose} className="flex h-6 w-6 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-[var(--surface-2)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2">
        <div className="flex items-center gap-2">
          <span className="text-[11.5px] font-medium text-ink-muted">{t("样式预设")}</span>
          <Select value={settings.stylePreset} onValueChange={(value) => onPatch({ stylePreset: value as OverlayStylePreset })}>
            <SelectTrigger aria-label={t("样式预设")} className="h-7 w-[124px] px-2 text-[11.5px]"><SelectValue /></SelectTrigger>
            <SelectContent>{STYLE_PRESET_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11.5px] font-medium text-ink-muted">{t("字体")}</span>
          <Select value={fontValue} onValueChange={(value) => onPatch({ fontFamily: value === "default" ? "" : value })}>
            <SelectTrigger aria-label={t("字体")} className="h-7 w-[136px] px-2 text-[11.5px]"><SelectValue /></SelectTrigger>
            <SelectContent>{FONT_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      {settings.stylePreset === "custom" ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5">
          <ColorField id="overlay-settings-background-color" label={t("背景颜色")} value={settings.backgroundColor} fallback={defaults.background} onCommit={(backgroundColor) => onPatch({ backgroundColor })} />
          <ColorField id="overlay-settings-text-color" label={t("文字颜色")} value={settings.textColor} fallback={defaults.text} onCommit={(textColor) => onPatch({ textColor })} />
        </div>
      ) : null}
      <div className="grid shrink-0 gap-x-5 gap-y-2 sm:grid-cols-3">
        <CompactSlider label={t("不透明度")} value={settings.opacity} min={0.2} max={1} step={0.01} decimals={2} disabled={styleLocked} onCommit={(opacity) => onPatch({ opacity })} />
        <CompactSlider label={t("字号")} value={settings.fontSize} min={14} max={48} step={1} unit="px" disabled={settings.autoFont} onCommit={(fontSize) => onPatch({ fontSize })} />
        <CompactSlider label={t("最大行数")} value={settings.maxLines} min={1} max={8} step={1} unit={t("行")} onCommit={(maxLines) => onPatch({ maxLines })} />
      </div>
      {styleLocked ? <p className="shrink-0 text-[11px] leading-relaxed text-ink-faint">{t("该预设使用固定的颜色与透明度，切换到自定义可调整。")}</p> : null}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">
        {switches.map((option) => (
          <label key={option.id} className={cn("flex items-center gap-2 text-[11.5px] text-ink-muted", option.disabled && "opacity-55")}>
            <Switch aria-label={option.label} checked={option.checked} disabled={option.disabled} onCheckedChange={option.onChange} />
            {option.label}
          </label>
        ))}
      </div>
    </section>
  );
}
