import { vi } from "vitest";
export type InvokeHandler = (args?: Record<string, unknown>) => unknown;
export type InvokeHandlers = Record<string, unknown | InvokeHandler>;
/** 根据命令名分发 invoke 调用；未登记的命令直接抛错，避免测试静默吞掉新命令。 */
export function handleInvoke(handlers: InvokeHandlers) {
  return async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    if (!Object.prototype.hasOwnProperty.call(handlers, command)) throw new Error(`Unexpected invoke command: ${command}`);
    const entry = handlers[command];
    return typeof entry === "function" ? await (entry as InvokeHandler)(args) : entry;
  };
}
/** 生成 `invoke` 的 vi.fn，配合 `vi.mock("@tauri-apps/api/core", ...)` 使用。 */
export function mockInvoke(handlers: InvokeHandlers) { return vi.fn(handleInvoke(handlers)); }
const EVENT_NAMES = ["subtitle", "subtitle-interim", "pipeline-state", "pipeline-error", "pipeline-dropped", "retranslate-progress", "audio-level", "settings-changed", "model-download", "update-progress", "navigate", "media-progress", "preset-auto-switched", "overlay-pin", "overlay-visibility"] as const;
type EventName = (typeof EVENT_NAMES)[number];
const API_NAMES: Record<EventName, string> = {
  subtitle: "onSubtitle", "subtitle-interim": "onSubtitleInterim", "pipeline-state": "onPipelineState", "pipeline-error": "onPipelineError", "pipeline-dropped": "onPipelineDropped", "retranslate-progress": "onRetranslateProgress", "audio-level": "onAudioLevel",
  "settings-changed": "onSettingsChanged", "model-download": "onModelDownload", "update-progress": "onUpdateProgress", navigate: "onNavigate", "media-progress": "onMediaProgress", "preset-auto-switched": "onPresetAutoSwitched", "overlay-pin": "onOverlayPin", "overlay-visibility": "onOverlayVisibility",
};
/** 内存事件总线：与 `@/lib/api/events` 的导出同名，可直接作为 `vi.mock` 工厂返回值。 */
export function createEventMocks() {
  const handlers = new Map<EventName, Array<(payload: unknown) => void>>(), unlisten = vi.fn();
  const subscribe = (name: EventName) => vi.fn((cb: (payload: unknown) => void) => { handlers.set(name, [...(handlers.get(name) ?? []), cb]); return Promise.resolve(unlisten); });
  return {
    handlers, unlisten, emit(name: EventName, payload: unknown) { for (const cb of handlers.get(name) ?? []) cb(payload); }, reset() { handlers.clear(); unlisten.mockClear(); },
    api: Object.fromEntries(EVENT_NAMES.map((name) => [API_NAMES[name], subscribe(name)])),
  };
}
