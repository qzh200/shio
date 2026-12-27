import type { ResolvedTheme } from "@/lib/theme";
import type { OverlayContrast, OverlaySettings } from "@/types";
export interface ResolvedOverlayStyle {
  background: string | null;
  textColor: string | null;
  mutedTextColor: string | null;
  opacity: number;
  contrast: OverlayContrast;
  transparent: boolean;
  darkSurface: boolean;
}
function isDarkHex(hex: string): boolean {
  const value = hex.replace("#", "");
  if (value.length !== 6) return true;
  const r = Number.parseInt(value.slice(0, 2), 16), g = Number.parseInt(value.slice(2, 4), 16), b = Number.parseInt(value.slice(4, 6), 16);
  if (![r, g, b].every(Number.isFinite)) return true;
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
}
const clampOpacity = (value: number) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.86;
/** 根据样式预设解析悬浮窗最终生效的背景、文字颜色、不透明度与对比度。 */
export function resolveOverlayStyle(settings: OverlaySettings, theme: ResolvedTheme): ResolvedOverlayStyle {
  switch (settings.stylePreset) {
    case "cinema":
      return { background: "#000000", textColor: "#ffffff", mutedTextColor: null, opacity: 0.78, contrast: "normal", transparent: false, darkSurface: true };
    case "minimal":
      return { background: null, textColor: "var(--text-strong)", mutedTextColor: "var(--text-muted)", opacity: 1, contrast: "normal", transparent: true, darkSurface: theme === "dark" };
    case "high-contrast":
      return { background: "#000000", textColor: "#ffffff", mutedTextColor: null, opacity: 0.95, contrast: "high", transparent: false, darkSurface: true };
    case "custom": {
      const background = settings.backgroundColor || null;
      const contrast = settings.contrast;
      return {
        background,
        textColor: settings.textColor || null,
        mutedTextColor: null,
        opacity: clampOpacity(settings.opacity),
        contrast,
        transparent: false,
        darkSurface: background ? isDarkHex(background) : theme === "dark" || contrast === "high",
      };
    }
    case "classic":
    default: {
      const contrast = settings.contrast;
      return {
        background: null,
        textColor: null,
        mutedTextColor: null,
        opacity: clampOpacity(settings.opacity),
        contrast,
        transparent: false,
        darkSurface: theme === "dark" || contrast === "high",
      };
    }
  }
}
const RTL_BASES: Record<string, true> = { ar: true, he: true, fa: true, ur: true };
/** 语言代码是否为从右向左书写（阿拉伯语/希伯来语/波斯语/乌尔都语，忽略大小写与地区后缀）。 */
export function isRtlLang(lang: string | null | undefined): boolean {
  if (!lang) return false;
  const base = lang.trim().toLowerCase().split(/[-_]/)[0];
  return RTL_BASES[base] === true;
}
/** 根据目标/源语言与 `autoDirection` 决定段落方向；关闭自动方向时不覆盖默认方向。 */
export function textDirection(lang: string | null | undefined, autoDirection: boolean): "rtl" | "ltr" | undefined {
  if (!autoDirection) return undefined;
  return isRtlLang(lang) ? "rtl" : "ltr";
}
export interface OverlayTextEffects {
  lineHeight: number;
  textShadow: string;
  textStroke: string | null;
}
const clampNumber = (value: number, min: number, max: number, fallback: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
/** 解析行高、文字阴影与描边（按深/浅表面选择黑/白阴影颜色）。 */
export function resolveOverlayTextEffects(settings: OverlaySettings, darkSurface: boolean): OverlayTextEffects {
  const lineHeight = clampNumber(settings.lineHeight, 1, 2.5, 1.35);
  const shadow = clampNumber(settings.textShadow, 0, 100, 50) / 100;
  const textShadow = shadow <= 0
    ? "none"
    : darkSurface
      ? `0 2px ${(4 + shadow * 10).toFixed(1)}px rgba(0, 0, 0, ${(0.35 + shadow * 0.55).toFixed(2)})`
      : `0 1px ${(1 + shadow * 4).toFixed(1)}px rgba(255, 255, 255, ${(0.4 + shadow * 0.5).toFixed(2)})`;
  const stroke = clampNumber(settings.textStroke, 0, 100, 0) / 100;
  const textStroke = stroke <= 0
    ? null
    : `${(stroke * 2.5).toFixed(2)}px ${darkSurface ? "rgba(0, 0, 0, 0.85)" : "rgba(255, 255, 255, 0.85)"}`;
  return { lineHeight, textShadow, textStroke };
}
/** 背景模糊滤镜值（透明预设下禁用，范围 0..40px）。 */
export function backdropBlurFilter(settings: OverlaySettings, transparent: boolean): string | undefined {
  if (transparent) return undefined;
  const blur = clampNumber(settings.backdropBlur, 0, 40, 0);
  return blur > 0 ? `blur(${Math.round(blur)}px)` : undefined;
}
