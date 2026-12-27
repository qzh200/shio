import { vi } from "vitest";

export type InvokeHandler = (args?: Record<string, unknown>) => unknown;
export type InvokeHandlers = Record<string, unknown | InvokeHandler>;

/** 根据命令名分发 invoke 调用；未登记的命令直接抛错，避免测试静默吞掉新命令。 */
export function handleInvoke(handlers: InvokeHandlers) {
  return async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    if (!Object.prototype.hasOwnProperty.call(handlers, command)) {
      throw new Error(`Unexpected invoke command: ${command}`);
    }
    const entry = handlers[command];
    return typeof entry === "function" ? await (entry as InvokeHandler)(args) : entry;
  };
}

/** 生成 `invoke` 的 vi.fn，配合 `vi.mock("@tauri-apps/api/core", ...)` 使用。 */
export function mockInvoke(handlers: InvokeHandlers) {
  return vi.fn(handleInvoke(handlers));
}

type EventName =
  | "subtitle"
  | "subtitle-interim"
  | "pipeline-state"
  | "pipeline-error"
  | "pipeline-dropped"
  | "retranslate-progress"
  | "audio-level"
  | "settings-changed"
  | "model-download"
  | "update-progress"
  | "navigate"
  | "media-progress"
  | "preset-auto-switched"
  | "overlay-pin";

/** 内存事件总线：与 `@/lib/api/events` 的导出同名，可直接作为 `vi.mock` 工厂返回值。 */
export function createEventMocks() {
  const handlers = new Map<EventName, Array<(payload: unknown) => void>>();
  const unlisten = vi.fn();
  const subscribe = (name: EventName) =>
    vi.fn((cb: (payload: unknown) => void) => {
      const list = handlers.get(name) ?? [];
      list.push(cb);
      handlers.set(name, list);
      return Promise.resolve(unlisten);
    });
  return {
    handlers,
    unlisten,
    emit(name: EventName, payload: unknown) {
      for (const cb of handlers.get(name) ?? []) cb(payload);
    },
    reset() {
      handlers.clear();
      unlisten.mockClear();
    },
    api: {
      onSubtitle: subscribe("subtitle"),
      onSubtitleInterim: subscribe("subtitle-interim"),
      onPipelineState: subscribe("pipeline-state"),
      onPipelineError: subscribe("pipeline-error"),
      onPipelineDropped: subscribe("pipeline-dropped"),
      onRetranslateProgress: subscribe("retranslate-progress"),
      onAudioLevel: subscribe("audio-level"),
      onSettingsChanged: subscribe("settings-changed"),
      onModelDownload: subscribe("model-download"),
      onUpdateProgress: subscribe("update-progress"),
      onNavigate: subscribe("navigate"),
      onMediaProgress: subscribe("media-progress"),
      onPresetAutoSwitched: subscribe("preset-auto-switched"),
      onOverlayPin: subscribe("overlay-pin"),
    },
  };
}
