import { beforeEach, describe, expect, it, vi } from "vitest";
import { onAudioLevel, onMediaProgress, onModelDownload, onNavigate, onOverlayPin, onPipelineDropped, onPipelineError, onPipelineState, onPresetAutoSwitched, onRetranslateProgress, onSettingsChanged, onSubtitle, onSubtitleInterim, onUpdateProgress } from "./events";
const listen = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/event", () => ({ listen }));
beforeEach(() => { listen.mockReset(); listen.mockResolvedValue(() => {}); });
describe("event subscriptions", () => {
  it("subscribes to the backend event names and unwraps payloads", async () => {
    const received: unknown[] = [];
    const subscriptions = [
      [onSubtitle, "subtitle"], [onSubtitleInterim, "subtitle-interim"], [onPipelineState, "pipeline-state"], [onPipelineError, "pipeline-error"], [onPipelineDropped, "pipeline-dropped"], [onRetranslateProgress, "retranslate-progress"],
      [onAudioLevel, "audio-level"], [onSettingsChanged, "settings-changed"], [onModelDownload, "model-download"], [onUpdateProgress, "update-progress"], [onNavigate, "navigate"], [onMediaProgress, "media-progress"], [onPresetAutoSwitched, "preset-auto-switched"], [onOverlayPin, "overlay-pin"],
    ] as const;
    for (const [subscribe] of subscriptions) await subscribe((payload: unknown) => received.push(payload));
    expect(listen.mock.calls.map(([event]) => event)).toEqual(subscriptions.map(([, event]) => event));
    (listen.mock.calls[4][1] as (event: { payload: unknown }) => void)({ payload: { sessionId: 3, dropped: 4 } });
    expect(received).toEqual([{ sessionId: 3, dropped: 4 }]);
  });
  it("returns the unlisten function from listen", async () => {
    const unlisten = vi.fn();
    listen.mockResolvedValueOnce(unlisten);
    (await onSubtitle(() => {}))();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
