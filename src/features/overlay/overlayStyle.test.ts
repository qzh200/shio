import { describe, expect, it } from "vitest";
import type { OverlayStylePreset } from "@/types";
import { makeSettings } from "@/test/fixtures";
import { isRtlLang, resolveOverlayStyle, resolveOverlayTextEffects, textDirection } from "./overlayStyle";

const base = makeSettings().overlay;
const style = (overrides: Partial<typeof base>, theme: "light" | "dark" = "light") => resolveOverlayStyle({ ...base, ...overrides }, theme);

describe("resolveOverlayStyle", () => {
  it("classic keeps the theme surface, user opacity and contrast", () => {
    expect(style({ stylePreset: "classic", opacity: 0.7, contrast: "normal" })).toEqual({ background: null, textColor: null, mutedTextColor: null, opacity: 0.7, contrast: "normal", transparent: false, darkSurface: false });
    expect(style({ stylePreset: "classic", contrast: "high" }).darkSurface).toBe(true); expect(style({ stylePreset: "classic", contrast: "normal" }, "dark").darkSurface).toBe(true);
  });
  it("cinema forces a dark translucent black surface", () => {
    const s = style({ stylePreset: "cinema", opacity: 0.1, contrast: "high", backgroundColor: "#ffffff" });
    expect(s.background).toBe("#000000"); expect(s.textColor).toBe("#ffffff"); expect(s.opacity).toBe(0.78); expect(s.contrast).toBe("normal"); expect(s.transparent).toBe(false); expect(s.darkSurface).toBe(true);
  });
  it("minimal is fully transparent and follows the resolved theme", () => {
    expect(style({ stylePreset: "minimal", opacity: 0.2 })).toEqual({ background: null, textColor: "var(--text-strong)", mutedTextColor: "var(--text-muted)", opacity: 1, contrast: "normal", transparent: true, darkSurface: false });
    expect(style({ stylePreset: "minimal" }, "dark").darkSurface).toBe(true);
  });
  it("high-contrast forces opaque black and high contrast", () => {
    const s = style({ stylePreset: "high-contrast", opacity: 0.3 });
    expect(s.background).toBe("#000000"); expect(s.textColor).toBe("#ffffff"); expect(s.opacity).toBe(0.95); expect(s.contrast).toBe("high"); expect(s.darkSurface).toBe(true);
  });
  it("custom uses configured colors, clamps opacity and derives darkSurface from background", () => {
    const dark = style({ stylePreset: "custom", backgroundColor: "#101010", textColor: "#fafafa", opacity: 0.5, contrast: "normal" });
    expect(dark.background).toBe("#101010"); expect(dark.textColor).toBe("#fafafa"); expect(dark.opacity).toBe(0.5); expect(dark.darkSurface).toBe(true); expect(dark.transparent).toBe(false);
    const light = style({ stylePreset: "custom", backgroundColor: "#f8f8f8", textColor: "", opacity: 5, contrast: "normal" }, "dark");
    expect(light.background).toBe("#f8f8f8"); expect(light.textColor).toBeNull(); expect(light.opacity).toBe(1); expect(light.darkSurface).toBe(false);
    const clamped = style({ stylePreset: "custom", backgroundColor: "", textColor: "", opacity: Number.NaN, contrast: "high" });
    expect(clamped.background).toBeNull(); expect(clamped.opacity).toBe(0.86); expect(clamped.darkSurface).toBe(true);
  });
  it("lets a configured font color override every preset's default text color", () => {
    expect(style({ stylePreset: "classic", textColor: "#ffcc00" }).textColor).toBe("#ffcc00");
    expect(style({ stylePreset: "cinema", textColor: "#ffcc00" }).textColor).toBe("#ffcc00");
    expect(style({ stylePreset: "high-contrast", textColor: "#ffcc00" }).textColor).toBe("#ffcc00");
    const minimal = style({ stylePreset: "minimal", textColor: " #00ff00 " });
    expect(minimal.textColor).toBe("#00ff00"); expect(minimal.mutedTextColor).toBeNull();
    expect(style({ stylePreset: "classic", textColor: "   " }).textColor).toBeNull();
  });
  it("handles every preset without throwing", () => {
    for (const preset of ["classic", "cinema", "minimal", "high-contrast", "custom"] as OverlayStylePreset[]) {
      const s = style({ stylePreset: preset }, "dark"); expect(s.opacity).toBeGreaterThanOrEqual(0); expect(s.opacity).toBeLessThanOrEqual(1);
    }
  });
});

describe("overlay direction and typography helpers", () => {
  it("detects RTL languages by base code regardless of case or region", () => {
    for (const lang of ["ar", "ar-SA", "AR_eg", "he", "he-IL", "fa", "fa-IR", "ur", "ur-PK"]) expect(isRtlLang(lang), lang).toBe(true);
    for (const lang of ["", null, undefined, "zh-CN", "en", "ja", "arx", "hebrew"]) expect(isRtlLang(lang), String(lang)).toBe(false);
  });
  it("only sets direction when autoDirection is enabled", () => {
    expect(textDirection("ar-SA", true)).toBe("rtl"); expect(textDirection("zh-CN", true)).toBe("ltr"); expect(textDirection("ar-SA", false)).toBeUndefined(); expect(textDirection(null, true)).toBe("ltr");
  });
  it("derives shadow and stroke from settings and clamps invalid values", () => {
    const dark = resolveOverlayTextEffects({ ...base, textShadow: 80, textStroke: 40 }, true);
    expect(dark.textShadow).toContain("rgba(0, 0, 0,"); expect(dark.textStroke).toBe("1.00px rgba(0, 0, 0, 0.85)");
    const light = resolveOverlayTextEffects({ ...base, textShadow: 0, textStroke: 0 }, false);
    expect(light.textShadow).toBe("none"); expect(light.textStroke).toBeNull();
    // 浅色卡片（深色文字）上的阴影与描边必须同样是深色才可见
    const lightVisible = resolveOverlayTextEffects({ ...base, textShadow: 100, textStroke: 40 }, false);
    expect(lightVisible.textShadow).toContain("rgba(0, 0, 0,"); expect(lightVisible.textStroke).toBe("1.00px rgba(0, 0, 0, 0.85)");
    const invalid = resolveOverlayTextEffects({ ...base, textShadow: 200, textStroke: 100 }, false);
    expect(invalid.textShadow).toContain("rgba(0, 0, 0,"); expect(invalid.textStroke).toBe("2.50px rgba(0, 0, 0, 0.85)");
  });
});
