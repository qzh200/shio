import type {
  AudioLevelPayload,
  ModelDownloadPayload,
  PipelineErrorPayload,
  PipelineState,
  Settings,
  SubtitleSegment,
} from "@/types";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type { UnlistenFn };

function subscribe<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  return listen<T>(event, (e) => cb(e.payload));
}

export function onSubtitle(cb: (payload: SubtitleSegment) => void): Promise<UnlistenFn> {
  return subscribe("subtitle", cb);
}

export function onPipelineState(cb: (payload: PipelineState) => void): Promise<UnlistenFn> {
  return subscribe("pipeline-state", cb);
}

export function onPipelineError(cb: (payload: PipelineErrorPayload) => void): Promise<UnlistenFn> {
  return subscribe("pipeline-error", cb);
}

export function onAudioLevel(cb: (payload: AudioLevelPayload) => void): Promise<UnlistenFn> {
  return subscribe("audio-level", cb);
}

export function onSettingsChanged(cb: (payload: Settings) => void): Promise<UnlistenFn> {
  return subscribe("settings-changed", cb);
}

export function onModelDownload(cb: (payload: ModelDownloadPayload) => void): Promise<UnlistenFn> {
  return subscribe("model-download", cb);
}
