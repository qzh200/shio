import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  onAudioLevel,
  onModelDownload,
  onNavigate,
  onPipelineDropped,
  onPipelineError,
  onPipelineState,
  onRetranslateProgress,
  onSettingsChanged,
  onSubtitle,
  onSubtitleInterim,
  onUpdateProgress,
} from "./events";

const listen = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/event", () => ({ listen }));

beforeEach(() => {
  listen.mockReset();
  listen.mockResolvedValue(() => {});
});

describe("event subscriptions", () => {
  it("subscribes to the backend event names and unwraps payloads", async () => {
    const received: unknown[] = [];
    await onSubtitle((payload) => received.push(payload));
    await onSubtitleInterim((payload) => received.push(payload));
    await onPipelineState((payload) => received.push(payload));
    await onPipelineError((payload) => received.push(payload));
    await onPipelineDropped((payload) => received.push(payload));
    await onRetranslateProgress((payload) => received.push(payload));
    await onAudioLevel((payload) => received.push(payload));
    await onSettingsChanged((payload) => received.push(payload));
    await onModelDownload((payload) => received.push(payload));
    await onUpdateProgress((payload) => received.push(payload));
    await onNavigate((payload) => received.push(payload));

    expect(listen.mock.calls.map(([event]) => event)).toEqual([
      "subtitle",
      "subtitle-interim",
      "pipeline-state",
      "pipeline-error",
      "pipeline-dropped",
      "retranslate-progress",
      "audio-level",
      "settings-changed",
      "model-download",
      "update-progress",
      "navigate",
    ]);

    const handler = listen.mock.calls[4][1] as (event: { payload: unknown }) => void;
    handler({ payload: { sessionId: 3, dropped: 4 } });
    expect(received).toEqual([{ sessionId: 3, dropped: 4 }]);
  });

  it("returns the unlisten function from listen", async () => {
    const unlisten = vi.fn();
    listen.mockResolvedValueOnce(unlisten);
    const dispose = await onSubtitle(() => {});
    dispose();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
