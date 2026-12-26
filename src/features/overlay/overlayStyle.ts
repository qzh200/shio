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
