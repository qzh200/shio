import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { onAudioLevel, onOverlayPin, onPipelineState, onSettingsChanged, onSubtitle, onSubtitleInterim, type UnlistenFn } from "@/lib/api/events";
import { toErrorMessage } from "@/lib/api/errors";
import { getOverlayPin, hideOverlay, setOverlayPin, showMainWindow, snapOverlay, toggleOverlayShowOriginal, toggleOverlayShowTranslation } from "@/lib/api/overlay";
import { getPipelineState, startSession, stopSession } from "@/lib/api/session";
import { getSettings, patchSettings } from "@/lib/api/settings";
import type { InterimSubtitle, OverlaySettings, OverlaySnap, PipelineState, Settings, SubtitleSegment } from "@/types";
const MAX_LINES = 50;
const IDLE_STATE: PipelineState = { running: false, sessionId: null, phase: "idle", error: null };
export function useOverlay() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [lines, setLines] = useState<SubtitleSegment[]>([]);
  const [interim, setInterim] = useState<InterimSubtitle | null>(null);
  const [state, setState] = useState<PipelineState>(IDLE_STATE);
  const [level, setLevel] = useState(0);
  const [pinned, setPinned] = useState<SubtitleSegment | null>(null);
  const secondary = useMemo(() => new URLSearchParams(window.location.search).get("mode") === "secondary", []);
  const receivedStateRef = useRef(false);
  const runningRef = useRef(false);
  const patchQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const register = (subscription: Promise<UnlistenFn>) =>
      void subscription
        .then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten)))
        .catch((err: unknown) => console.error("订阅悬浮窗事件失败", err));
    register(onSubtitle((segment) => {
      setLines((prev) => [...prev, segment].slice(-MAX_LINES));
      setInterim((prev) => (prev && prev.sessionId === segment.sessionId && prev.original === segment.original ? null : prev));
    }));
    register(onSubtitleInterim(setInterim));
    register(onOverlayPin((payload) => setPinned(payload.segment)));
    register(onPipelineState((next) => {
      receivedStateRef.current = true;
      runningRef.current = next.running;
      setState(next);
      if (!next.running) {
        setLevel(0);
        setInterim(null);
      }
    }));
    register(onSettingsChanged(setSettings));
    register(onAudioLevel((payload) => {
      if (runningRef.current) setLevel(Number.isFinite(payload.rms) ? Math.min(1, Math.max(0, payload.rms)) : 0);
    }));
    getSettings().then((current) => { if (!disposed) setSettings(current); }).catch((err: unknown) => { if (!disposed) toast.error(toErrorMessage(err)); });
    getOverlayPin()
      .then((segment) => { if (!disposed) setPinned(segment); })
      .catch((err: unknown) => console.error("读取固定字幕失败", err));
    getPipelineState()
      .then((current) => {
        if (disposed || receivedStateRef.current) return;
        runningRef.current = current.running;
        setState(current);
        if (!current.running) setLevel(0);
      })
      .catch((err: unknown) => console.error("读取管线状态失败", err));
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);
  const run = useCallback(async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      toast.error(toErrorMessage(err));
    }
  }, []);
  const applySession = useCallback((next: PipelineState) => {
    runningRef.current = next.running;
    setInterim(null);
    setState(next);
    if (!next.running) setLevel(0);
  }, []);
  const start = useCallback(() => run(async () => applySession(await startSession())), [run, applySession]);
  const stop = useCallback(() => run(async () => applySession(await stopSession())), [run, applySession]);
  const hide = useCallback(() => run(hideOverlay), [run]);
  const openMain = useCallback(() => run(showMainWindow), [run]);
  const toggleShowOriginal = useCallback(() => {
    patchQueueRef.current = patchQueueRef.current.then(() => run(async () => setSettings(await toggleOverlayShowOriginal())));
  }, [run]);
  const toggleShowTranslation = useCallback(() => {
    patchQueueRef.current = patchQueueRef.current.then(() => run(async () => setSettings(await toggleOverlayShowTranslation())));
  }, [run]);
  const patchOverlay = useCallback((patch: Partial<OverlaySettings>) => {
    patchQueueRef.current = patchQueueRef.current.then(() => run(async () => setSettings(await patchSettings({ overlay: patch }))));
  }, [run]);
  const pin = useCallback((segmentId: number | null) => run(async () => setPinned(await setOverlayPin(segmentId))), [run]);
  const snap = useCallback((slot: OverlaySnap) => run(async () => { await snapOverlay(slot); }), [run]);
  return { settings, lines, interim, state, level, pinned, secondary, start, stop, hide, openMain, toggleShowOriginal, toggleShowTranslation, patchOverlay, pin, snap };
}
