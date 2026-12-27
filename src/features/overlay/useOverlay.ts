import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { onAudioLevel, onOverlayPin, onPipelineState, onSettingsChanged, onSubtitle, onSubtitleInterim, type UnlistenFn } from "@/lib/api/events";
import { toErrorMessage } from "@/lib/api/errors";
import { cycleTargetLanguage as cycleTargetLanguageApi, getOverlayPin, hideOverlay, resetOverlayPosition, setOverlayPin, showMainWindow, toggleOverlayShowOriginal, toggleOverlayShowTranslation } from "@/lib/api/overlay";
import { getPipelineState, pauseSession as pauseSessionApi, resumeSession as resumeSessionApi, startSession, stopSession } from "@/lib/api/session";
import { getSettings, patchSettings } from "@/lib/api/settings";
import type { InterimSubtitle, OverlaySettings, PipelineState, Settings, SubtitleSegment } from "@/types";
const MAX_LINES = 50;
const IDLE_STATE: PipelineState = { running: false, sessionId: null, phase: "idle", error: null };
export function useOverlay() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const settingsRef = useRef<Settings | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const updateSettings = useCallback((next: Settings | null) => {
    settingsRef.current = next;
    setSettings(next);
  }, []);
  const [lines, setLines] = useState<SubtitleSegment[]>([]);
  const [interim, setInterim] = useState<InterimSubtitle | null>(null);
  const [state, setState] = useState<PipelineState>(IDLE_STATE);
  const [level, setLevel] = useState(0);
  const [pinned, setPinned] = useState<SubtitleSegment | null>(null);
  const secondary = useMemo(() => new URLSearchParams(window.location.search).get("mode") === "secondary", []);
  const receivedStateRef = useRef(false);
  const runningRef = useRef(false);
  const patchQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const loadSettings = useCallback(() => {
    setSettingsError(null);
    getSettings()
      .then((current) => { if (mountedRef.current) updateSettings(current); })
      .catch((err: unknown) => { if (mountedRef.current) setSettingsError(toErrorMessage(err)); });
  }, [updateSettings]);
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
    register(onSettingsChanged(updateSettings));
    register(onAudioLevel((payload) => {
      if (runningRef.current) setLevel(Number.isFinite(payload.rms) ? Math.min(1, Math.max(0, payload.rms)) : 0);
    }));
    loadSettings();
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
  }, [updateSettings, loadSettings]);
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
  const pause = useCallback(() => run(async () => applySession(await pauseSessionApi())), [run, applySession]);
  const resume = useCallback(() => run(async () => applySession(await resumeSessionApi())), [run, applySession]);
  const cycleTargetLanguage = useCallback(() => run(async () => updateSettings(await cycleTargetLanguageApi())), [run, updateSettings]);
  const toggleShowOriginal = useCallback(() => {
    patchQueueRef.current = patchQueueRef.current.then(() => run(async () => updateSettings(await toggleOverlayShowOriginal())));
  }, [run, updateSettings]);
  const toggleShowTranslation = useCallback(() => {
    patchQueueRef.current = patchQueueRef.current.then(() => run(async () => updateSettings(await toggleOverlayShowTranslation())));
  }, [run, updateSettings]);
  const patchOverlay = useCallback((patch: Partial<OverlaySettings>) => {
    patchQueueRef.current = patchQueueRef.current.then(() => run(async () => updateSettings(await patchSettings({ overlay: patch }))));
  }, [run, updateSettings]);
  const adjustFontSize = useCallback((delta: number) => {
    patchQueueRef.current = patchQueueRef.current.then(() => run(async () => {
      const current = settingsRef.current;
      if (!current) return;
      const next = Math.min(48, Math.max(14, current.overlay.fontSize + delta));
      if (next === current.overlay.fontSize) return;
      updateSettings(await patchSettings({ overlay: { fontSize: next } }));
    }));
  }, [run, updateSettings]);
  const pin = useCallback((segmentId: number | null) => run(async () => setPinned(await setOverlayPin(segmentId))), [run]);
  const resetPosition = useCallback(() => run(async () => updateSettings(await resetOverlayPosition())), [run, updateSettings]);
  return { settings, settingsError, retrySettings: loadSettings, lines, interim, state, level, pinned, secondary, start, stop, pause, resume, hide, openMain, cycleTargetLanguage, toggleShowOriginal, toggleShowTranslation, patchOverlay, adjustFontSize, pin, resetPosition };
}
