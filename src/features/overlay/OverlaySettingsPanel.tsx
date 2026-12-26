import { useEffect, useRef, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import type { ResolvedTheme } from "@/lib/theme";
import type { OverlaySettings } from "@/types";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
const COLOR_DEFAULTS: Record<ResolvedTheme, { background: string; text: string }> = {
  light: { background: "#ffffff", text: "#0b1219" },
  dark: { background: "#0a0d12", text: "#eef2f7" },
};
const APPEARANCE_DEFAULTS = { opacity: 0.86, fontSize: 22, maxLines: 3, showOriginal: true, contrast: "normal" as const, backgroundColor: "", textColor: "" };
interface CompactSliderProps {
  label: string; value: number; min: number; max: number; step: number; unit?: string; decimals?: number;
  onCommit: (value: number) => void;
}
function CompactSlider({ label, value, min, max, step, unit, decimals = 0, onCommit }: CompactSliderProps) {
  const [local, setLocal] = useState(value);
  useEffect(() => { setLocal(value); }, [value]);
  const display = Number.isFinite(local) ? local : value;
  const text = decimals > 0 ? display.toFixed(decimals) : String(Math.round(display));
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium leading-4 text-ink-muted">{label}</span>
        <span className="font-mono text-[11px] tabular-nums leading-4 text-ink">{text}{unit ? ` ${unit}` : ""}</span>
      </div>
      <Slider thumbLabel={label} min={min} max={max} step={step} value={[display]} onValueChange={(next) => { if (next.length > 0) setLocal(next[0]); }} onValueCommit={(next) => { if (next.length > 0) onCommit(next[0]); }} />
    </div>
  );
}
interface ColorFieldProps {
  id: string; label: string; value: string; fallback: string;
  onCommit: (value: string) => void;
}
function ColorField({ id, label, value, fallback, onCommit }: ColorFieldProps) {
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
      <span className="w-14 font-mono text-[10.5px] tabular-nums text-ink-faint">{draft || "默认"}</span>
      <button type="button" onClick={handleReset} disabled={draft === ""} className="rounded px-1 text-[11px] text-ink-muted transition-colors hover:text-ink disabled:pointer-events-none disabled:opacity-40">重置</button>
    </div>
  );
}
export interface OverlaySettingsPanelProps {
  settings: OverlaySettings; theme: ResolvedTheme;
  onPatch: (patch: Partial<OverlaySettings>) => void;
  onClose: () => void;
}
/** 悬浮窗内的快捷设置面板：颜色、透明度、字号、尺寸与显示开关。 */
export function OverlaySettingsPanel({ settings, theme, onPatch, onClose }: OverlaySettingsPanelProps) {
  const defaults = COLOR_DEFAULTS[theme];
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);
  return (
    <section id="overlay-settings-panel" data-testid="overlay-settings-panel" aria-label="悬浮窗设置" className="absolute inset-x-2 bottom-2 top-9 z-30 flex flex-col gap-2 overflow-y-auto rounded-xl border border-line-strong bg-[var(--surface-1)] p-2.5 text-xs shadow-panel">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-ink">悬浮窗设置</span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] text-ink-muted hover:text-ink" onClick={() => onPatch(APPEARANCE_DEFAULTS)}><RotateCcw aria-hidden="true" />恢复默认外观</Button>
          <button type="button" aria-label="关闭悬浮窗设置" onClick={onClose} className="flex h-6 w-6 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-[var(--surface-2)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><X className="h-3.5 w-3.5" aria-hidden="true" /></button>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5">
        <ColorField id="overlay-settings-background-color" label="背景颜色" value={settings.backgroundColor} fallback={defaults.background} onCommit={(backgroundColor) => onPatch({ backgroundColor })} />
        <ColorField id="overlay-settings-text-color" label="文字颜色" value={settings.textColor} fallback={defaults.text} onCommit={(textColor) => onPatch({ textColor })} />
      </div>
      <div className="grid shrink-0 gap-x-5 gap-y-2 sm:grid-cols-3">
        <CompactSlider label="不透明度" value={settings.opacity} min={0.2} max={1} step={0.01} decimals={2} onCommit={(opacity) => onPatch({ opacity })} />
        <CompactSlider label="字号" value={settings.fontSize} min={14} max={48} step={1} unit="px" onCommit={(fontSize) => onPatch({ fontSize })} />
        <CompactSlider label="最大行数" value={settings.maxLines} min={1} max={8} step={1} unit="行" onCommit={(maxLines) => onPatch({ maxLines })} />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5">
        <label className="flex items-center gap-2 text-[11.5px] text-ink-muted"><Switch aria-label="显示原文" checked={settings.showOriginal} onCheckedChange={(showOriginal) => onPatch({ showOriginal })} />显示原文</label>
        <label className="flex items-center gap-2 text-[11.5px] text-ink-muted"><Switch aria-label="高对比" checked={settings.contrast === "high"} onCheckedChange={(high) => onPatch({ contrast: high ? "high" : "normal" })} />高对比</label>
        <label className="flex items-center gap-2 text-[11.5px] text-ink-muted"><Switch aria-label="锁定位置" checked={settings.locked} onCheckedChange={(locked) => onPatch({ locked })} />锁定位置</label>
      </div>
    </section>
  );
}
