import type { OverlayLayout, OverlaySettings, OverlaySnap, OverlayStylePreset, OverlayWindowMode } from "@/types";

export interface OverlayOption<T extends string> {
  value: T;
  label: string;
}

export const OVERLAY_FONT_OPTIONS: ReadonlyArray<OverlayOption<string>> = [
  { value: "", label: "系统默认字体" },
  { value: "Segoe UI", label: "Segoe UI" },
  { value: "Microsoft YaHei UI", label: "Microsoft YaHei UI" },
  { value: "PingFang SC", label: "PingFang SC" },
  { value: "Noto Sans SC", label: "Noto Sans SC" },
  { value: "Cascadia Code", label: "Cascadia Code" },
  { value: "Consolas", label: "Consolas" },
  { value: "Microsoft YaHei", label: "微软雅黑" },
  { value: "KaiTi", label: "楷体" },
];

/** 当前字体不在预设列表时保留并追加为自定义选项。 */
export function overlayFontOptions(current?: string | null): ReadonlyArray<OverlayOption<string>> {
  const family = current ?? "";
  if (family === "" || OVERLAY_FONT_OPTIONS.some((option) => option.value === family)) return OVERLAY_FONT_OPTIONS;
  return [...OVERLAY_FONT_OPTIONS, { value: family, label: family }];
}

export const OVERLAY_STYLE_PRESET_OPTIONS: ReadonlyArray<OverlayOption<OverlayStylePreset>> = [
  { value: "classic", label: "经典" },
  { value: "cinema", label: "影院" },
  { value: "minimal", label: "极简" },
  { value: "high-contrast", label: "高对比" },
  { value: "custom", label: "自定义" },
];

export const OVERLAY_WINDOW_MODE_OPTIONS: ReadonlyArray<OverlayOption<OverlayWindowMode>> = [
  { value: "single", label: "单窗口" },
  { value: "split", label: "分屏双窗口" },
];

export const OVERLAY_LAYOUT_OPTIONS: ReadonlyArray<OverlayOption<OverlayLayout>> = [
  { value: "stacked", label: "上下排列" },
  { value: "side-by-side", label: "左右并排" },
];

export const OVERLAY_SNAP_OPTIONS: ReadonlyArray<OverlayOption<OverlaySnap>> = [
  { value: "none", label: "不贴靠" },
  { value: "top-center", label: "顶部居中" },
  { value: "bottom-center", label: "底部居中" },
  { value: "top-left", label: "左上角" },
  { value: "top-right", label: "右上角" },
  { value: "bottom-left", label: "左下角" },
  { value: "bottom-right", label: "右下角" },
];

/** 当前样式预设是否锁定颜色与透明度（与后端预设解析保持一致）。 */
export function isOverlayStyleLocked(stylePreset: OverlayStylePreset): boolean {
  return stylePreset !== "classic" && stylePreset !== "custom";
}

/** 与 Rust `OverlaySettings::default()` 的外观字段保持一致。 */
export const OVERLAY_APPEARANCE_DEFAULTS: Partial<OverlaySettings> = {
  opacity: 0.86,
  fontSize: 22,
  showOriginal: true,
  maxLines: 3,
  width: 760,
  height: 260,
  showTranslation: true,
  autoFont: false,
  fontFamily: "",
  stylePreset: "classic",
  highlightTerms: false,
  speakerLabels: true,
  directionLabels: false,
  layout: "stacked",
  lineHeight: 1.35,
  textShadow: 50,
  textStroke: 0,
  backdropBlur: 0,
  highlightCurrent: true,
  autoDirection: true,
  contrast: "normal",
  backgroundColor: "",
  textColor: "",
};
