import type { LlmDomainPreset, OverlaySnap, OverlayStylePreset, UiLanguage } from "@/types";
const options = <T extends string>(pairs: ReadonlyArray<readonly [T, string]>): ReadonlyArray<{ value: T; label: string }> => pairs.map(([value, label]) => ({ value, label }));
export const OVERLAY_STYLE_PRESET_OPTIONS = options<OverlayStylePreset>([["classic", "经典"], ["cinema", "影院"], ["minimal", "极简"], ["high-contrast", "高对比"], ["custom", "自定义"]]);
export const OVERLAY_SNAP_OPTIONS = options<OverlaySnap>([["none", "不吸附"], ["top-center", "顶部居中"], ["bottom-center", "底部居中"], ["top-left", "左上角"], ["top-right", "右上角"], ["bottom-left", "左下角"], ["bottom-right", "右下角"]]);
export const LLM_DOMAIN_OPTIONS = options<LlmDomainPreset>([["general", "通用"], ["game", "游戏"], ["anime", "动漫"], ["tech", "技术"], ["meeting", "会议"]]);
export const UI_LANGUAGE_OPTIONS = options<UiLanguage>([["zh", "简体中文"], ["en", "English"]]);
