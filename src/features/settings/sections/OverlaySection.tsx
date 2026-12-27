import { useEffect, useState, type CSSProperties } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, Eye, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { getWebOverlayInfo, resetOverlayPosition, setOverlayPreset, setOverlayWindowMode, snapOverlay, toggleOverlay } from "@/lib/api/overlay";
import { getSettings } from "@/lib/api/settings";
import { copyToClipboard } from "@/lib/clipboard";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import type { OverlayPreset, OverlaySettings, OverlaySnap, OverlayWindowMode, ThemeMode, WebOverlayInfo } from "@/types";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BusyButton, Field, NumberField, NumberSliderField, SettingTextInput, SwitchRow, useDebouncedText } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { backdropBlurFilter, resolveOverlayStyle, resolveOverlayTextEffects } from "@/features/overlay/overlayStyle";
import { OVERLAY_CONTRAST_OPTIONS, OVERLAY_LAYOUT_OPTIONS, OVERLAY_SNAP_OPTIONS, OVERLAY_STYLE_PRESET_OPTIONS, OVERLAY_WINDOW_MODE_OPTIONS, overlayFontOptions } from "@/features/overlay/overlayOptions";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "../useSettings";
const PRESET_OPTIONS: ReadonlyArray<{ value: OverlayPreset; label: string }> = [{ value: "top-center", label: "顶部居中" }, { value: "bottom-center", label: "底部居中" }, { value: "top-right", label: "右上角" }];
const DEFAULT_FONT_VALUE = "__default__";
const SLIDERS: ReadonlyArray<{ key: "opacity" | "fontSize" | "maxLines" | "width" | "height" | "lineHeight" | "textShadow" | "textStroke" | "backdropBlur"; label: string; min: number; max: number; step: number; unit?: string; decimals?: number; hint?: string }> = [
  { key: "opacity", label: "不透明度", min: 0.2, max: 1, step: 0.01, decimals: 2 },
  { key: "fontSize", label: "字号", min: 14, max: 48, step: 1, unit: "px" },
  { key: "maxLines", label: "最大行数", min: 1, max: 8, step: 1, unit: "行" },
  { key: "width", label: "悬浮窗宽度", min: 320, max: 1200, step: 10, unit: "px" },
  { key: "height", label: "悬浮窗高度", min: 120, max: 900, step: 10, unit: "px" },
  { key: "lineHeight", label: "行高", min: 1, max: 2.5, step: 0.05, decimals: 2 },
  { key: "textShadow", label: "文字阴影", min: 0, max: 100, step: 5, unit: "%" },
  { key: "textStroke", label: "文字描边", min: 0, max: 100, step: 5, unit: "%" },
  { key: "backdropBlur", label: "背景模糊", min: 0, max: 40, step: 1, unit: "px" },
];
const SWITCHES: ReadonlyArray<{ key: "showOriginal" | "showTranslation" | "clickThrough" | "locked" | "autoFont" | "highlightTerms" | "speakerLabels" | "directionLabels" | "highlightCurrent" | "followActiveMonitor" | "autoDirection"; id: string; label: string; description: string }> = [
  { key: "showOriginal", id: "settings-overlay-show-original", label: "显示原文", description: "在译文下方同时显示识别出的原文。" },
  { key: "showTranslation", id: "settings-overlay-show-translation", label: "显示译文", description: "在悬浮窗中显示翻译结果。" },
  { key: "clickThrough", id: "settings-overlay-click-through", label: "点击穿透", description: "开启后鼠标事件穿过悬浮窗，适合纯观看场景。" },
  { key: "locked", id: "settings-overlay-locked", label: "锁定位置", description: "锁定后无法拖动悬浮窗位置。" },
  { key: "autoFont", id: "settings-overlay-auto-font", label: "自动字号", description: "根据字幕行数与悬浮窗高度自动调整字号。" },
  { key: "highlightTerms", id: "settings-overlay-highlight-terms", label: "高亮术语", description: "在字幕中高亮术语表命中的词语。" },
  { key: "highlightCurrent", id: "settings-overlay-highlight-current", label: "高亮当前行", description: "强调最新一条字幕，弱化较早的字幕。" },
  { key: "speakerLabels", id: "settings-overlay-speaker-labels", label: "显示说话人", description: "在字幕前显示说话人标签（需要开启说话人分离）。" },
  { key: "directionLabels", id: "settings-overlay-direction-labels", label: "显示翻译方向", description: "在字幕前显示源语言 → 目标语言标签。" },
  { key: "autoDirection", id: "settings-overlay-auto-direction", label: "自动文字方向", description: "目标或源语言为阿拉伯语、希伯来语、波斯语、乌尔都语时自动从右向左排版。" },
  { key: "followActiveMonitor", id: "settings-overlay-follow-active-monitor", label: "跟随活动显示器", description: "贴靠悬浮窗时使用鼠标所在的显示器，而不是主显示器。" },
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
function OverlayPreview({ value, theme }: { value: OverlaySettings; theme: ThemeMode }) {
  const { t } = useI18n();
  const resolvedTheme = useTheme(theme);
  const resolved = resolveOverlayStyle(value, resolvedTheme);
  const effects = resolveOverlayTextEffects(value, resolved.darkSurface);
  const blur = backdropBlurFilter(value, resolved.transparent);
  const maxLines = Math.max(1, Math.floor(value.maxLines));
  const effectiveFontSize = value.autoFont
    ? Math.min(48, Math.max(14, value.height / (maxLines * 1.7)))
    : value.fontSize;
  const surfaceStyle: CSSProperties = {
    opacity: resolved.opacity,
    ...(resolved.background ? { background: resolved.background } : {}),
    ...(blur ? { backdropFilter: blur, WebkitBackdropFilter: blur } : {}),
    ...(resolved.transparent ? { background: "transparent", border: "none", boxShadow: "none", backdropFilter: "none", WebkitBackdropFilter: "none" } : {}),
  };
  const contentStyle: CSSProperties = {
    fontSize: `${effectiveFontSize}px`,
    ...(resolved.textColor ? { color: resolved.textColor } : {}),
  };
  const textEffectStyle = (fontSize: string): CSSProperties => ({
    fontSize,
    lineHeight: effects.lineHeight,
    textShadow: effects.textShadow,
    ...(effects.textStroke ? { WebkitTextStroke: effects.textStroke } : {}),
    ...(value.fontFamily ? { fontFamily: value.fontFamily } : {}),
  });
  const originalColor = resolved.textColor
    ? { color: resolved.mutedTextColor ?? `color-mix(in srgb, ${resolved.textColor} 78%, transparent)` }
    : undefined;
  const sideBySide = value.layout === "side-by-side" && value.showTranslation && value.showOriginal;
  return (
    <div data-testid="overlay-preview" className="relative flex h-[160px] flex-col overflow-hidden rounded-xl border border-line bg-[var(--surface-2)] p-2">
      <span className="pointer-events-none absolute right-3 top-1.5 z-10 text-[10px] font-medium uppercase tracking-wide text-ink-faint">{t("实时预览")}</span>
      <div
        className={cn("overlay-surface pointer-events-none relative flex h-full w-full flex-col justify-center overflow-hidden rounded-lg px-4 py-2", resolved.contrast === "high" && "overlay-contrast-high")}
        style={surfaceStyle}
      >
        <div className={cn("overlay-text flex flex-col gap-1 text-foreground", sideBySide && "grid grid-cols-2 items-start gap-x-4")} style={contentStyle}>
          {value.showTranslation ? (
            <p className={cn("m-0 whitespace-pre-wrap break-words font-semibold", sideBySide && "min-w-0")} style={textEffectStyle("1em")}>
              {t("示例字幕")}
            </p>
          ) : null}
          {value.showOriginal ? (
            <p
              className={cn("m-0 whitespace-pre-wrap break-words", !value.showTranslation ? "font-medium text-foreground" : "text-ink-muted", sideBySide && "min-w-0")}
              style={{ ...textEffectStyle(value.showTranslation ? "0.78em" : "1em"), ...originalColor }}
            >
              {t("示例原文")}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
export interface OverlaySectionProps { value: OverlaySettings; theme?: ThemeMode }
/** 悬浮窗外观与交互：每次调整经防抖补丁自动保存，后端立即应用到悬浮窗预览。 */
export function OverlaySection({ value, theme = "system" }: OverlaySectionProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient(), patch = usePatchSettings();
  const [toggling, setToggling] = useState(false), [presetting, setPresetting] = useState<OverlayPreset | null>(null), [resettingPosition, setResettingPosition] = useState(false);
  const [modeBusy, setModeBusy] = useState(false), [snapping, setSnapping] = useState<OverlaySnap | null>(null);
  const [webInfo, setWebInfo] = useState<WebOverlayInfo | null>(null), [webError, setWebError] = useState<string | null>(null);
  const fontValue = value.fontFamily === "" ? DEFAULT_FONT_VALUE : value.fontFamily;
  const fontOptions = overlayFontOptions(value.fontFamily);
  const webEnabled = value.webOverlayEnabled || value.remoteControlEnabled;
  useEffect(() => {
    if (!webEnabled) {
      setWebInfo(null);
      setWebError(null);
      return;
    }
    let cancelled = false;
    setWebError(null);
    getWebOverlayInfo()
      .then((info) => { if (!cancelled) setWebInfo(info); })
      .catch((error: unknown) => { if (!cancelled) { setWebInfo(null); setWebError(toErrorMessage(error)); } });
    return () => { cancelled = true; };
  }, [webEnabled, value.webOverlayPort, value.webOverlayToken]);
  const refreshSettings = async () => { queryClient.setQueryData(SETTINGS_QUERY_KEY, await getSettings()); };
  const handleToggle = async () => {
    if (toggling) return;
    setToggling(true);
    try { await toggleOverlay(); } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("切换悬浮窗失败"), error: toErrorMessage(error) })); } finally { setToggling(false); }
  };
  const handleMode = async (windowMode: OverlayWindowMode) => {
    if (modeBusy || windowMode === value.windowMode) return;
    setModeBusy(true);
    try { await setOverlayWindowMode(windowMode); await refreshSettings(); } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("切换悬浮窗模式失败"), error: toErrorMessage(error) })); } finally { setModeBusy(false); }
  };
  const handleSnap = async (slot: OverlaySnap) => {
    if (snapping !== null) return;
    if (slot === "none") {
      void patch({ overlay: { snapPosition: "none" } });
      return;
    }
    setSnapping(slot);
    try { await snapOverlay(slot); await refreshSettings(); } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("调整悬浮窗位置失败"), error: toErrorMessage(error) })); } finally { setSnapping(null); }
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
      <OverlayPreview value={value} theme={theme} />
      <div className="grid gap-5 border-b border-line pb-5 sm:grid-cols-2">
        <SegmentedField label={t("窗口模式")} labelId="settings-overlay-window-mode-label" value={value.windowMode} disabled={modeBusy} options={OVERLAY_WINDOW_MODE_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("分屏模式会额外打开一个只显示译文的副悬浮窗，适合双屏或投屏。")} onChange={(windowMode) => void handleMode(windowMode)} />
        <SegmentedField label={t("排版")} labelId="settings-overlay-layout-label" value={value.layout} options={OVERLAY_LAYOUT_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("左右并排会在同一行同时显示原文与译文。")} onChange={(layout) => void patch({ overlay: { layout } })} />
      </div>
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
              {fontOptions.filter((option) => option.value !== "").map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("字体需要已安装在系统中，否则会回退到系统默认字体。")}</p>
        </Field>
        <SegmentedField label={t("对比度")} labelId="settings-overlay-contrast-label" value={value.contrast} options={OVERLAY_CONTRAST_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("提高字幕与背景的区分度。")} onChange={(contrast) => void patch({ overlay: { contrast } })} />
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
          <span id="settings-overlay-snap-label" className="text-xs font-medium text-ink-muted">{t("贴靠位置")}</span>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={value.snapPosition} onValueChange={(next) => void handleSnap(next as OverlaySnap)}>
              <SelectTrigger aria-label={t("贴靠位置")} className="w-[168px]"><SelectValue /></SelectTrigger>
              <SelectContent>{OVERLAY_SNAP_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
            </Select>
            {snapping !== null ? <span className="flex items-center gap-1.5 text-[11.5px] text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在贴靠…")}</span> : null}
          </div>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("把悬浮窗贴靠到显示器工作区边缘；开启「跟随活动显示器」时会贴靠到鼠标所在的显示器。")}</p>
        </div>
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
      <div className="flex flex-col gap-4 border-t border-line pt-5">
        <div className="grid gap-2.5 md:grid-cols-2">
          <SwitchRow id="settings-overlay-web-overlay" label={t("Web 悬浮窗")} description={t("启动本地 Web 服务，在 OBS 浏览器源或手机浏览器中显示实时字幕。")} checked={value.webOverlayEnabled} onCheckedChange={(webOverlayEnabled) => void patch({ overlay: { webOverlayEnabled } })} />
          <SwitchRow id="settings-overlay-remote-control" label={t("远程控制")} description={t("在局域网内用手机打开远程控制页，查看状态并开始、暂停或停止会话。")} checked={value.remoteControlEnabled} onCheckedChange={(remoteControlEnabled) => void patch({ overlay: { remoteControlEnabled } })} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <NumberField id="settings-overlay-web-port" label={t("Web 悬浮窗端口")} value={value.webOverlayPort} min={1024} max={65535} step={1} onCommit={(webOverlayPort) => patch({ overlay: { webOverlayPort } })} hint={t("修改端口后服务会自动重启；端口被占用时请更换。")} />
          {webEnabled ? (
            <Field id="settings-overlay-web-token" label={t("访问令牌")}>
              {webInfo ? (
                <div className="flex flex-col gap-2">
                  <SettingTextInput id="settings-overlay-web-token" value={webInfo.token} readOnly mono onCommit={() => undefined} />
                  <div className="flex flex-col gap-1.5">
                    {value.webOverlayEnabled ? (
                      <div className="flex items-center gap-2">
                        <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-[var(--surface-2)] px-2 py-1.5 font-mono text-[11.5px] text-ink" title={webInfo.url}>{webInfo.url}</code>
                        <BusyButton variant="outline" size="sm" icon={Copy} onClick={() => void copyToClipboard(webInfo.url, t)}>{t("复制地址")}</BusyButton>
                      </div>
                    ) : null}
                    {value.remoteControlEnabled ? (
                      <div className="flex items-center gap-2">
                        <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-[var(--surface-2)] px-2 py-1.5 font-mono text-[11.5px] text-ink" title={webInfo.remoteUrl}>{webInfo.remoteUrl}</code>
                        <BusyButton variant="outline" size="sm" icon={Copy} onClick={() => void copyToClipboard(webInfo.remoteUrl, t)}>{t("复制远程地址")}</BusyButton>
                      </div>
                    ) : null}
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("任何拿到令牌的人都能访问字幕与控制接口，请勿将地址分享给不可信的人。")}</p>
                </div>
              ) : webError ? (
                <p className="flex items-center gap-2 text-[12px] text-destructive-text"><TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("{prefix}：{error}", { prefix: t("读取 Web 悬浮窗信息失败"), error: webError })}</p>
              ) : (
                <p className="flex items-center gap-2 text-[12px] text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在启动 Web 悬浮窗服务…")}</p>
              )}
            </Field>
          ) : (
            <div className="flex items-end"><p className="text-[11.5px] leading-relaxed text-ink-faint">{t("开启后会自动生成访问令牌，并显示浏览器源与远程控制地址。")}</p></div>
          )}
        </div>
      </div>
    </div>
  );
}
