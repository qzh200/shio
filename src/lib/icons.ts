import {
  AudioLines,
  Captions,
  History,
  Info,
  Keyboard,
  Languages,
  Layers,
  Mic,
  MonitorSpeaker,
  Network,
  Palette,
  Pause,
  ScanText,
  Settings,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { PageKey, SettingsSectionId } from "@/lib/navigation";
import type { AudioSourceKind, PipelinePhase } from "@/types";
export const PAGE_ICONS: Record<PageKey, LucideIcon> = { live: Captions, history: History, settings: Settings };
export const SETTINGS_SECTION_ICONS: Record<SettingsSectionId, LucideIcon> = {
  audio: AudioLines,
  asr: Mic,
  translation: Languages,
  network: Network,
  overlay: Layers,
  appearance: Palette,
  shortcuts: Keyboard,
  about: Info,
};
export const AUDIO_SOURCE_ICONS: Record<AudioSourceKind, LucideIcon> = {
  loopback: MonitorSpeaker,
  microphone: Mic,
};
export const AUDIO_SOURCE_OPTIONS: ReadonlyArray<{
  value: AudioSourceKind;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "loopback", label: "系统声音", icon: AUDIO_SOURCE_ICONS.loopback },
  { value: "microphone", label: "麦克风", icon: AUDIO_SOURCE_ICONS.microphone },
];
export const PHASE_ICONS: Record<PipelinePhase, LucideIcon> = {
  idle: AudioLines,
  listening: AudioLines,
  paused: Pause,
  recognizing: ScanText,
  translating: Languages,
  error: TriangleAlert,
};
