import type { ResolvedTheme } from "@/lib/theme";
import type { OverlayContrast, OverlaySettings } from "@/types";
export interface ResolvedOverlayStyle { background: string | null; textColor: string | null; mutedTextColor: string | null; opacity: number; contrast: OverlayContrast; transparent: boolean; darkSurface: boolean }
function isDarkHex(hex: string): boolean {
  const value = hex.replace("#", ""), r = Number.parseInt(value.slice(0, 2), 16), g = Number.parseInt(value.slice(2, 4), 16), b = Number.parseInt(value.slice(4, 6), 16);
  return value.length !== 6 || ![r, g, b].every(Number.isFinite) || 0.299 * r + 0.587 * g + 0.114 * b < 140;
}
const clampOpacity = (value: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.86;
/** 悬浮窗固定行高（em 倍数）；行高不再可配置。 */
export const OVERLAY_LINE_HEIGHT = 1.35;
/** 根据样式预设解析悬浮窗最终生效的背景、文字颜色、不透明度与对比度；字体颜色非空时覆盖预设的默认字色。 */
export function resolveOverlayStyle(settings: OverlaySettings, theme: ResolvedTheme): ResolvedOverlayStyle {
  const override = settings.textColor.trim() || null;
  switch (settings.stylePreset) {
    case "cinema": return { background: "#000000", textColor: override ?? "#ffffff", mutedTextColor: null, opacity: 0.78, contrast: "normal", transparent: false, darkSurface: true };
    case "minimal": return { background: null, textColor: override ?? "var(--text-strong)", mutedTextColor: override ? null : "var(--text-muted)", opacity: 1, contrast: "normal", transparent: true, darkSurface: theme === "dark" };
    case "high-contrast": return { background: "#000000", textColor: override ?? "#ffffff", mutedTextColor: null, opacity: 0.95, contrast: "high", transparent: false, darkSurface: true };
    case "custom": {
      const background = settings.backgroundColor || null, contrast = settings.contrast;
      return { background, textColor: override, mutedTextColor: null, opacity: clampOpacity(settings.opacity), contrast, transparent: false, darkSurface: background ? isDarkHex(background) : theme === "dark" || contrast === "high" };
    }
    case "classic":
    default: {
      const contrast = settings.contrast;
      return { background: null, textColor: override, mutedTextColor: null, opacity: clampOpacity(settings.opacity), contrast, transparent: false, darkSurface: theme === "dark" || contrast === "high" };
    }
  }
}
const RTL_BASES: Record<string, true> = { ar: true, he: true, fa: true, ur: true };
/** 语言代码是否为从右向左书写（阿拉伯语/希伯来语/波斯语/乌尔都语，忽略大小写与地区后缀）。 */
export function isRtlLang(lang: string | null | undefined): boolean { return Boolean(lang) && RTL_BASES[lang!.trim().toLowerCase().split(/[-_]/)[0]] === true; }
/** 根据目标/源语言与 `autoDirection` 决定段落方向；关闭自动方向时不覆盖默认方向。 */
export function textDirection(lang: string | null | undefined, autoDirection: boolean): "rtl" | "ltr" | undefined { return autoDirection ? (isRtlLang(lang) ? "rtl" : "ltr") : undefined; }
export interface OverlayTextEffects { textShadow: string; textStroke: string | null }
const clampNumber = (value: number, min: number, max: number, fallback: number) => Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
/** 解析文字阴影与描边：阴影与描边统一用深色，浅色卡片（深色字）与深色卡片（浅色字）上都可见。 */
export function resolveOverlayTextEffects(settings: OverlaySettings, darkSurface: boolean): OverlayTextEffects {
  const shadow = clampNumber(settings.textShadow, 0, 100, 50) / 100, stroke = clampNumber(settings.textStroke, 0, 100, 0) / 100;
  const textShadow = shadow <= 0 ? "none" : darkSurface ? `0 2px ${(4 + shadow * 10).toFixed(1)}px rgba(0, 0, 0, ${(0.35 + shadow * 0.55).toFixed(2)})` : `0 1px ${(1 + shadow * 4).toFixed(1)}px rgba(0, 0, 0, ${(0.3 + shadow * 0.55).toFixed(2)})`;
  const textStroke = stroke <= 0 ? null : `${(stroke * 2.5).toFixed(2)}px rgba(0, 0, 0, 0.85)`;
  return { textShadow, textStroke };
}
