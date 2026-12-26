import type { OverlayStylePreset, UiLanguage } from "@/types";
export const OVERLAY_STYLE_PRESET_OPTIONS: ReadonlyArray<{ value: OverlayStylePreset; label: string }> = [
  { value: "classic", label: "经典" },
  { value: "cinema", label: "影院" },
  { value: "minimal", label: "极简" },
  { value: "high-contrast", label: "高对比" },
  { value: "custom", label: "自定义" },
];
export const UI_LANGUAGE_OPTIONS: ReadonlyArray<{ value: UiLanguage; label: string }> = [
  { value: "zh", label: "简体中文" },
  { value: "en", label: "English" },
];
