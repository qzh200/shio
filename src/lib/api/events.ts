import type {
  AudioLevelPayload, InterimSubtitle, MediaProgressPayload, ModelDownloadPayload, NavigatePayload, OverlayPinPayload, PipelineDroppedPayload, PipelineErrorPayload, PipelineState, PresetAutoSwitchedPayload, RetranslateProgressPayload, Settings, SubtitleSegment, UpdateProgressPayload,
} from "@/types";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
export type { UnlistenFn };
const subscribe = <T,>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> => listen<T>(event, (e) => cb(e.payload));
export const onSubtitle = (cb: (p: SubtitleSegment) => void) => subscribe("subtitle", cb); export const onSubtitleInterim = (cb: (p: InterimSubtitle) => void) => subscribe("subtitle-interim", cb);
export const onPipelineState = (cb: (p: PipelineState) => void) => subscribe("pipeline-state", cb); export const onPipelineError = (cb: (p: PipelineErrorPayload) => void) => subscribe("pipeline-error", cb);
export const onPipelineDropped = (cb: (p: PipelineDroppedPayload) => void) => subscribe("pipeline-dropped", cb); export const onRetranslateProgress = (cb: (p: RetranslateProgressPayload) => void) => subscribe("retranslate-progress", cb);
export const onAudioLevel = (cb: (p: AudioLevelPayload) => void) => subscribe("audio-level", cb); export const onSettingsChanged = (cb: (p: Settings) => void) => subscribe("settings-changed", cb);
export const onModelDownload = (cb: (p: ModelDownloadPayload) => void) => subscribe("model-download", cb); export const onUpdateProgress = (cb: (p: UpdateProgressPayload) => void) => subscribe("update-progress", cb);
export const onNavigate = (cb: (p: NavigatePayload) => void) => subscribe("navigate", cb); export const onMediaProgress = (cb: (p: MediaProgressPayload) => void) => subscribe("media-progress", cb);
export const onPresetAutoSwitched = (cb: (p: PresetAutoSwitchedPayload) => void) => subscribe("preset-auto-switched", cb); export const onOverlayPin = (cb: (p: OverlayPinPayload) => void) => subscribe("overlay-pin", cb);
export const onOverlayVisibility = (cb: (visible: boolean) => void) => subscribe<boolean>("overlay-visibility", cb);
