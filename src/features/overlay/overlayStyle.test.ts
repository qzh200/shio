import { describe, expect, it } from "vitest";
import type { OverlayStylePreset } from "@/types";
import { makeSettings } from "@/test/fixtures";
import { backdropBlurFilter, isRtlLang, resolveOverlayStyle, resolveOverlayTextEffects, textDirection } from "./overlayStyle";

const base = makeSettings().overlay;

describe("resolveOverlayStyle", () => {
  it("classic keeps the theme surface, user opacity and contrast", () => {
    const style = resolveOverlayStyle({ ...base, stylePreset: "classic", opacity: 0.7, contrast: "normal" }, "light");
    expect(style).toEqual({
      background: null,
      textColor: null,
      mutedTextColor: null,
      opacity: 0.7,
      contrast: "normal",
      transparent: false,
      darkSurface: false,
    });
    expect(resolveOverlayStyle({ ...base, stylePreset: "classic", contrast: "high" }, "light").darkSurface).toBe(true);
    expect(resolveOverlayStyle({ ...base, stylePreset: "classic", contrast: "normal" }, "dark").darkSurface).toBe(true);
  });

  it("cinema forces a dark translucent black surface", () => {
    const style = resolveOverlayStyle({ ...base, stylePreset: "cinema", opacity: 0.1, contrast: "high", backgroundColor: "#ffffff" }, "light");
    expect(style.background).toBe("#000000");
    expect(style.textColor).toBe("#ffffff");
    expect(style.opacity).toBe(0.78);
    expect(style.contrast).toBe("normal");
    expect(style.transparent).toBe(false);
    expect(style.darkSurface).toBe(true);
  });

  it("minimal is fully transparent and follows the resolved theme", () => {
    const light = resolveOverlayStyle({ ...base, stylePreset: "minimal", opacity: 0.2 }, "light");
    expect(light).toEqual({
      background: null,
      textColor: "var(--text-strong)",
      mutedTextColor: "var(--text-muted)",
      opacity: 1,
      contrast: "normal",
      transparent: true,
      darkSurface: false,
    });
    expect(resolveOverlayStyle({ ...base, stylePreset: "minimal" }, "dark").darkSurface).toBe(true);
  });

  it("high-contrast forces opaque black and high contrast", () => {
    const style = resolveOverlayStyle({ ...base, stylePreset: "high-contrast", opacity: 0.3 }, "light");
    expect(style.background).toBe("#000000");
    expect(style.textColor).toBe("#ffffff");
    expect(style.opacity).toBe(0.95);
    expect(style.contrast).toBe("high");
    expect(style.darkSurface).toBe(true);
  });

  it("custom uses configured colors, clamps opacity and derives darkSurface from background", () => {
    const dark = resolveOverlayStyle(
      { ...base, stylePreset: "custom", backgroundColor: "#101010", textColor: "#fafafa", opacity: 0.5, contrast: "normal" },
      "light",
    );
    expect(dark.background).toBe("#101010");
    expect(dark.textColor).toBe("#fafafa");
    expect(dark.opacity).toBe(0.5);
    expect(dark.darkSurface).toBe(true);
    expect(dark.transparent).toBe(false);

    const light = resolveOverlayStyle(
      { ...base, stylePreset: "custom", backgroundColor: "#f8f8f8", textColor: "", opacity: 5, contrast: "normal" },
      "dark",
    );
    expect(light.background).toBe("#f8f8f8");
    expect(light.textColor).toBeNull();
    expect(light.opacity).toBe(1);
    expect(light.darkSurface).toBe(false);

    const clamped = resolveOverlayStyle(
      { ...base, stylePreset: "custom", backgroundColor: "", textColor: "", opacity: Number.NaN, contrast: "high" },
      "light",
    );
    expect(clamped.background).toBeNull();
    expect(clamped.opacity).toBe(0.86);
    expect(clamped.darkSurface).toBe(true);
  });

  it("handles every preset without throwing", () => {
    const presets: OverlayStylePreset[] = ["classic", "cinema", "minimal", "high-contrast", "custom"];
    for (const preset of presets) {
      const style = resolveOverlayStyle({ ...base, stylePreset: preset }, "dark");
      expect(style.opacity).toBeGreaterThanOrEqual(0);
      expect(style.opacity).toBeLessThanOrEqual(1);
    }
  });
});

describe("overlay direction and typography helpers", () => {
  it("detects RTL languages by base code regardless of case or region", () => {
    for (const lang of ["ar", "ar-SA", "AR_eg", "he", "he-IL", "fa", "fa-IR", "ur", "ur-PK"]) {
      expect(isRtlLang(lang), lang).toBe(true);
    }
    for (const lang of ["", null, undefined, "zh-CN", "en", "ja", "arx", "hebrew"]) {
      expect(isRtlLang(lang), String(lang)).toBe(false);
    }
  });

  it("only sets direction when autoDirection is enabled", () => {
    expect(textDirection("ar-SA", true)).toBe("rtl");
    expect(textDirection("zh-CN", true)).toBe("ltr");
    expect(textDirection("ar-SA", false)).toBeUndefined();
    expect(textDirection(null, true)).toBe("ltr");
  });

  it("derives line height, shadow and stroke from settings and clamps invalid values", () => {
    const dark = resolveOverlayTextEffects({ ...base, lineHeight: 1.8, textShadow: 80, textStroke: 40 }, true);
    expect(dark.lineHeight).toBe(1.8);
    expect(dark.textShadow).toContain("rgba(0, 0, 0,");
    expect(dark.textStroke).toBe("1.00px rgba(0, 0, 0, 0.85)");

    const light = resolveOverlayTextEffects({ ...base, lineHeight: 9, textShadow: 0, textStroke: 0 }, false);
    expect(light.lineHeight).toBe(2.5);
    expect(light.textShadow).toBe("none");
    expect(light.textStroke).toBeNull();

    const invalid = resolveOverlayTextEffects({ ...base, lineHeight: Number.NaN, textShadow: 200, textStroke: 100 }, false);
    expect(invalid.lineHeight).toBe(1.35);
    expect(invalid.textShadow).toContain("rgba(255, 255, 255,");
    expect(invalid.textStroke).toBe("2.50px rgba(255, 255, 255, 0.85)");
  });

  it("disables backdrop blur for transparent surfaces and clamps to 40px", () => {
    expect(backdropBlurFilter({ ...base, backdropBlur: 16 }, false)).toBe("blur(16px)");
    expect(backdropBlurFilter({ ...base, backdropBlur: 16 }, true)).toBeUndefined();
    expect(backdropBlurFilter({ ...base, backdropBlur: 0 }, false)).toBeUndefined();
    expect(backdropBlurFilter({ ...base, backdropBlur: 99 }, false)).toBe("blur(40px)");
  });
});
