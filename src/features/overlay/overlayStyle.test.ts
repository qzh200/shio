import { describe, expect, it } from "vitest";
import type { OverlayStylePreset } from "@/types";
import { makeSettings } from "@/test/fixtures";
import { fitOverlayFontSize, resolveOverlayStyle } from "./overlayStyle";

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

  it("scales the font with overlay height and max lines", () => {
    expect(fitOverlayFontSize(260, 3, 22)).toBe(22);
    expect(fitOverlayFontSize(338, 3, 22)).toBe(31);
    expect(fitOverlayFontSize(260, 1, 22)).toBe(48);
    expect(fitOverlayFontSize(120, 8, 22)).toBe(14);
    expect(fitOverlayFontSize(900, 3, 22)).toBe(48);
    expect(fitOverlayFontSize(260, 3, Number.NaN)).toBe(22);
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
