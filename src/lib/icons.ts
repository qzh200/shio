import {
  AudioLines,
  Captions,
  History,
  Languages,
  Layers,
  Mic,
  MonitorSpeaker,
  Pause,
  ScanText,
  Settings,
  SlidersHorizontal,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { PageKey } from "@/lib/navigation";
import type { AudioSourceKind, PipelinePhase } from "@/types";

/** 主导航页面图标：侧栏、命令面板与页面头部共用一份映射。 */
export const PAGE_ICONS: Record<PageKey, LucideIcon> = {
  live: Captions,
  history: History,
  settings: Settings,
};

/** 设置分区图标：设置左侧分区栏与命令面板共用。 */
export const SETTINGS_SECTION_ICONS = {
  audio: AudioLines,
  asr: Mic,
  translation: Languages,
  overlay: Layers,
  general: SlidersHorizontal,
} as const satisfies Record<string, LucideIcon>;

export type SettingsSectionId = keyof typeof SETTINGS_SECTION_ICONS;

/** 音频来源图标：实时页、引导与设置共用。 */
export const AUDIO_SOURCE_ICONS: Record<AudioSourceKind, LucideIcon> = {
  loopback: MonitorSpeaker,
  microphone: Mic,
};

/** 音频来源选项（值 + 显示名 + 图标）：实时页、引导与设置共用。 */
export const AUDIO_SOURCE_OPTIONS: ReadonlyArray<{
  value: AudioSourceKind;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "loopback", label: "系统声音", icon: AUDIO_SOURCE_ICONS.loopback },
  { value: "microphone", label: "麦克风", icon: AUDIO_SOURCE_ICONS.microphone },
];

/** 管线阶段图标：会话控制台相位环按状态切换。 */
export const PHASE_ICONS: Record<PipelinePhase, LucideIcon> = {
  idle: AudioLines,
  listening: AudioLines,
  paused: Pause,
  recognizing: ScanText,
  translating: Languages,
  error: TriangleAlert,
};
