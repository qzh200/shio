import type {
  AudioLevelPayload,
  InterimSubtitle,
  ModelDownloadPayload,
  PipelineErrorPayload,
  PipelineState,
  Settings,
  SubtitleSegment,
  UpdateProgressPayload,
} from "@/types";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type { UnlistenFn };

function subscribe<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  return listen<T>(event, (e) => cb(e.payload));
}

export function onSubtitle(cb: (payload: SubtitleSegment) => void): Promise<UnlistenFn> {
  return subscribe("subtitle", cb);
}

/** 识别完成、翻译未返回的临时字幕；对应 `subtitle` 到达后应替换。 */
export function onSubtitleInterim(cb: (payload: InterimSubtitle) => void): Promise<UnlistenFn> {
  return subscribe("subtitle-interim", cb);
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

/** 应用更新下载进度（`install_update` 期间推送）。 */
export function onUpdateProgress(cb: (payload: UpdateProgressPayload) => void): Promise<UnlistenFn> {
  return subscribe("update-progress", cb);
}

/** 托盘等原生入口请求页面跳转（`live` / `history` / `settings`）。 */
export function onNavigate(cb: (page: string) => void): Promise<UnlistenFn> {
  return subscribe("navigate", cb);
}
