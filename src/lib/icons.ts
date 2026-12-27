import {
  AudioLines,
  BarChart3,
  Captions,
  History,
  Info,
  Keyboard,
  Languages,
  LayoutTemplate,
  Layers,
  Mic,
  Blend,
  MonitorSpeaker,
  Network,
  Palette,
  Pause,
  RefreshCw,
  ScanText,
  Settings,
  ShieldCheck,
  TriangleAlert,
  AppWindow,
  type LucideIcon,
} from "lucide-react";
import type { PageKey, SettingsSectionId } from "@/lib/navigation";
import type { AudioSourceKind, PipelinePhase } from "@/types";
export const PAGE_ICONS: Record<PageKey, LucideIcon> = { live: Captions, history: History, stats: BarChart3, settings: Settings };
export const SETTINGS_SECTION_ICONS: Record<SettingsSectionId, LucideIcon> = {
  audio: AudioLines,
  asr: Mic,
  translation: Languages,
  network: Network,
  overlay: Layers,
  presets: LayoutTemplate,
  appearance: Palette,
  shortcuts: Keyboard,
  privacy: ShieldCheck,
  sync: RefreshCw,
  about: Info,
};
export const AUDIO_SOURCE_ICONS: Record<AudioSourceKind, LucideIcon> = {
  loopback: MonitorSpeaker,
  microphone: Mic,
  mix: Blend,
  process: AppWindow,
};
export const AUDIO_SOURCE_OPTIONS: ReadonlyArray<{
  value: AudioSourceKind;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "loopback", label: "系统声音", icon: AUDIO_SOURCE_ICONS.loopback },
  { value: "microphone", label: "麦克风", icon: AUDIO_SOURCE_ICONS.microphone },
  { value: "mix", label: "系统声音 + 麦克风", icon: AUDIO_SOURCE_ICONS.mix },
  { value: "process", label: "指定应用", icon: AUDIO_SOURCE_ICONS.process },
];
export const PHASE_ICONS: Record<PipelinePhase, LucideIcon> = {
  idle: AudioLines,
  listening: AudioLines,
  paused: Pause,
  recognizing: ScanText,
  translating: Languages,
  error: TriangleAlert,
  reconnecting: RefreshCw,
};
