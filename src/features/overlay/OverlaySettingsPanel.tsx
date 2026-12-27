import { useEffect, useRef, useState } from "react";
import { Copy, RotateCcw, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { copyToClipboard } from "@/lib/clipboard";
import type { ResolvedTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { getWebOverlayInfo } from "@/lib/api/overlay";
import type { OverlayLayout, OverlaySettings, OverlaySnap, OverlayStylePreset, OverlayWindowMode, WebOverlayInfo } from "@/types";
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
  layout: "stacked", lineHeight: 1.35, textShadow: 50, textStroke: 0, backdropBlur: 0, highlightCurrent: true, autoDirection: true,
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
const WINDOW_MODE_OPTIONS: ReadonlyArray<{ value: OverlayWindowMode; label: string }> = [
  { value: "single", label: "单窗口" },
  { value: "split", label: "分屏双窗口" },
];
const LAYOUT_OPTIONS: ReadonlyArray<{ value: OverlayLayout; label: string }> = [
  { value: "stacked", label: "上下排列" },
  { value: "side-by-side", label: "左右并排" },
];
const SNAP_OPTIONS: ReadonlyArray<{ value: OverlaySnap; label: string }> = [
  { value: "none", label: "不贴靠" },
  { value: "top-center", label: "顶部居中" },
  { value: "bottom-center", label: "底部居中" },
  { value: "top-left", label: "左上角" },
  { value: "top-right", label: "右上角" },
  { value: "bottom-left", label: "左下角" },
  { value: "bottom-right", label: "右下角" },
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
function PortInput({ id, value, onCommit }: { id: string; value: number; onCommit: (port: number) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);
  const commit = () => {
    const parsed = Number.parseInt(draft, 10);
    if (Number.isFinite(parsed) && parsed >= 1024 && parsed <= 65535) {
      if (parsed !== value) onCommit(parsed);
    } else {
      setDraft(String(value));
    }
  };
  return (
    <input
      id={id}
      type="number"
      min={1024}
      max={65535}
      aria-label={t("Web 悬浮窗端口")}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
      className="h-6 w-20 rounded-md border border-line-strong bg-[var(--surface-1)] px-1.5 font-mono text-[11px] text-ink focus-visible:border-primary focus-visible:outline-none"
    />
  );
}
export interface OverlaySettingsPanelProps {
  settings: OverlaySettings; theme: ResolvedTheme;
  onPatch: (patch: Partial<OverlaySettings>) => void;
  onSnap?: (slot: OverlaySnap) => void;
  onClose: () => void;
}
/** 悬浮窗内的快捷设置面板：样式预设、字体、颜色、透明度、尺寸、排版、贴靠与 Web 悬浮窗。 */
export function OverlaySettingsPanel({ settings, theme, onPatch, onSnap, onClose }: OverlaySettingsPanelProps) {
  const { t } = useI18n();
  const defaults = COLOR_DEFAULTS[theme];
  const styleLocked = settings.stylePreset !== "classic" && settings.stylePreset !== "custom";
  const fontValue = settings.fontFamily && FONT_OPTIONS.some((option) => option.value === settings.fontFamily) ? settings.fontFamily : "default";
  const [webInfo, setWebInfo] = useState<WebOverlayInfo | null>(null);
  const webEnabled = settings.webOverlayEnabled || settings.remoteControlEnabled;
  useEffect(() => {
    if (!webEnabled) {
      setWebInfo(null);
      return;
    }
    let cancelled = false;
    getWebOverlayInfo()
      .then((info) => { if (!cancelled) setWebInfo(info); })
      .catch(() => { if (!cancelled) setWebInfo(null); });
    return () => { cancelled = true; };
  }, [webEnabled, settings.webOverlayPort]);
  const switches: Array<{ id: string; label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }> = [
    { id: "show-original", label: t("显示原文"), checked: settings.showOriginal, onChange: (showOriginal) => onPatch({ showOriginal }) },
    { id: "show-translation", label: t("显示译文"), checked: settings.showTranslation, onChange: (showTranslation) => onPatch({ showTranslation }) },
    { id: "speaker-labels", label: t("说话人标签"), checked: settings.speakerLabels, onChange: (speakerLabels) => onPatch({ speakerLabels }) },
    { id: "direction-labels", label: t("方向标签"), checked: settings.directionLabels, onChange: (directionLabels) => onPatch({ directionLabels }) },
    { id: "highlight-terms", label: t("关键词高亮"), checked: settings.highlightTerms, onChange: (highlightTerms) => onPatch({ highlightTerms }) },
    { id: "highlight-current", label: t("高亮当前行"), checked: settings.highlightCurrent, onChange: (highlightCurrent) => onPatch({ highlightCurrent }) },
    { id: "auto-font", label: t("自动字号"), checked: settings.autoFont, onChange: (autoFont) => onPatch({ autoFont }) },
    { id: "contrast-high", label: t("高对比"), checked: settings.contrast === "high", disabled: styleLocked, onChange: (high) => onPatch({ contrast: high ? "high" : "normal" }) },
    { id: "locked", label: t("锁定位置"), checked: settings.locked, onChange: (locked) => onPatch({ locked }) },
    { id: "follow-active-monitor", label: t("跟随活动显示器"), checked: settings.followActiveMonitor, onChange: (followActiveMonitor) => onPatch({ followActiveMonitor }) },
    { id: "auto-direction", label: t("自动文字方向"), checked: settings.autoDirection, onChange: (autoDirection) => onPatch({ autoDirection }) },
    { id: "web-overlay", label: t("Web 悬浮窗"), checked: settings.webOverlayEnabled, onChange: (webOverlayEnabled) => onPatch({ webOverlayEnabled }) },
    { id: "remote-control", label: t("远程控制"), checked: settings.remoteControlEnabled, onChange: (remoteControlEnabled) => onPatch({ remoteControlEnabled }) },
  ];
  const handleSnap = (value: string) => {
    const slot = value as OverlaySnap;
    if (slot === "none") {
      onPatch({ snapPosition: "none" });
      return;
    }
    if (onSnap) onSnap(slot);
    else onPatch({ snapPosition: slot });
  };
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
        <div className="flex items-center gap-2">
          <span className="text-[11.5px] font-medium text-ink-muted">{t("窗口模式")}</span>
          <Select value={settings.windowMode} onValueChange={(value) => onPatch({ windowMode: value as OverlayWindowMode })}>
            <SelectTrigger aria-label={t("窗口模式")} className="h-7 w-[128px] px-2 text-[11.5px]"><SelectValue /></SelectTrigger>
            <SelectContent>{WINDOW_MODE_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11.5px] font-medium text-ink-muted">{t("排版")}</span>
          <Select value={settings.layout} onValueChange={(value) => onPatch({ layout: value as OverlayLayout })}>
            <SelectTrigger aria-label={t("排版")} className="h-7 w-[112px] px-2 text-[11.5px]"><SelectValue /></SelectTrigger>
            <SelectContent>{LAYOUT_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11.5px] font-medium text-ink-muted">{t("贴靠位置")}</span>
          <Select value={settings.snapPosition} onValueChange={handleSnap}>
            <SelectTrigger aria-label={t("贴靠位置")} className="h-7 w-[116px] px-2 text-[11.5px]"><SelectValue /></SelectTrigger>
            <SelectContent>{SNAP_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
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
        <CompactSlider label={t("行高")} value={settings.lineHeight} min={1} max={2.5} step={0.05} decimals={2} onCommit={(lineHeight) => onPatch({ lineHeight })} />
        <CompactSlider label={t("文字阴影")} value={settings.textShadow} min={0} max={100} step={5} unit="%" onCommit={(textShadow) => onPatch({ textShadow })} />
        <CompactSlider label={t("文字描边")} value={settings.textStroke} min={0} max={100} step={5} unit="%" onCommit={(textStroke) => onPatch({ textStroke })} />
        <CompactSlider label={t("背景模糊")} value={settings.backdropBlur} min={0} max={40} step={1} unit="px" onCommit={(backdropBlur) => onPatch({ backdropBlur })} />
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
      {webEnabled ? (
        <div data-testid="overlay-web-info" className="flex shrink-0 flex-col gap-1.5 rounded-lg border border-line bg-[var(--surface-2)] p-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="overlay-web-port" className="font-medium text-ink-muted">{t("端口")}</label>
            <PortInput id="overlay-web-port" value={settings.webOverlayPort} onCommit={(webOverlayPort) => onPatch({ webOverlayPort })} />
            {webInfo ? (
              <span className="min-w-0 truncate font-mono text-[10.5px] text-ink-faint" title={webInfo.token}>{t("令牌")}：{webInfo.token || "—"}</span>
            ) : (
              <span className="text-ink-faint">{t("正在启动 Web 悬浮窗服务…")}</span>
            )}
          </div>
          {webInfo ? (
            <div className="flex flex-col gap-1">
              {settings.webOverlayEnabled ? (
                <div className="flex items-center gap-1.5">
                  <span className="shrink-0 text-ink-muted">{t("浏览器源")}</span>
                  <code className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-ink" title={webInfo.url}>{webInfo.url}</code>
                  <button type="button" aria-label={t("复制 Web 悬浮窗地址")} onClick={() => void copyToClipboard(webInfo.url, t)} className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-[var(--surface-3)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><Copy className="h-3 w-3" aria-hidden="true" /></button>
                </div>
              ) : null}
              {settings.remoteControlEnabled ? (
                <div className="flex items-center gap-1.5">
                  <span className="shrink-0 text-ink-muted">{t("远程控制")}</span>
                  <code className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-ink" title={webInfo.remoteUrl}>{webInfo.remoteUrl}</code>
                  <button type="button" aria-label={t("复制远程控制地址")} onClick={() => void copyToClipboard(webInfo.remoteUrl, t)} className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-[var(--surface-3)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><Copy className="h-3 w-3" aria-hidden="true" /></button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
