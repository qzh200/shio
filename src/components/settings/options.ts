import type { LlmDomainPreset, OverlaySnap, OverlayStylePreset, UiLanguage } from "@/types";
export const OVERLAY_STYLE_PRESET_OPTIONS: ReadonlyArray<{ value: OverlayStylePreset; label: string }> = [
  { value: "classic", label: "经典" },
  { value: "cinema", label: "影院" },
  { value: "minimal", label: "极简" },
  { value: "high-contrast", label: "高对比" },
  { value: "custom", label: "自定义" },
];
export const OVERLAY_SNAP_OPTIONS: ReadonlyArray<{ value: OverlaySnap; label: string }> = [
  { value: "none", label: "不吸附" },
  { value: "top-center", label: "顶部居中" },
  { value: "bottom-center", label: "底部居中" },
  { value: "top-left", label: "左上角" },
  { value: "top-right", label: "右上角" },
  { value: "bottom-left", label: "左下角" },
  { value: "bottom-right", label: "右下角" },
];
export const LLM_DOMAIN_OPTIONS: ReadonlyArray<{ value: LlmDomainPreset; label: string }> = [
  { value: "general", label: "通用" },
  { value: "game", label: "游戏" },
  { value: "anime", label: "动漫" },
  { value: "tech", label: "技术" },
  { value: "meeting", label: "会议" },
];
export const UI_LANGUAGE_OPTIONS: ReadonlyArray<{ value: UiLanguage; label: string }> = [
  { value: "zh", label: "简体中文" },
  { value: "en", label: "English" },
];
