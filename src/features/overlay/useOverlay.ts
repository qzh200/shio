import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { onAudioLevel, onOverlayPin, onPipelineState, onSettingsChanged, onSubtitle, onSubtitleInterim, type UnlistenFn } from "@/lib/api/events";
import { toErrorMessage } from "@/lib/api/errors";
import { cycleTargetLanguage as cycleTargetLanguageApi, getOverlayPin, hideOverlay, openOverlaySettings as openOverlaySettingsApi, resetOverlayPosition, setOverlayPin, showMainWindow, toggleOverlayShowOriginal, toggleOverlayShowTranslation } from "@/lib/api/overlay";
import { getPipelineState, pauseSession as pauseSessionApi, resumeSession as resumeSessionApi, startSession, stopSession } from "@/lib/api/session";
import { getSettings, patchSettings } from "@/lib/api/settings";
import type { InterimSubtitle, OverlaySettings, PipelineState, Settings, SubtitleSegment } from "@/types";
const IDLE_STATE: PipelineState = { running: false, sessionId: null, phase: "idle", error: null };
export function useOverlay() {
  const [settings, setSettings] = useState<Settings | null>(null), [settingsError, setSettingsError] = useState<string | null>(null);
  const [lines, setLines] = useState<SubtitleSegment[]>([]), [interim, setInterim] = useState<InterimSubtitle | null>(null);
  const [state, setState] = useState<PipelineState>(IDLE_STATE), [level, setLevel] = useState(0), [pinned, setPinned] = useState<SubtitleSegment | null>(null);
  const settingsRef = useRef<Settings | null>(null), mountedRef = useRef(true), receivedStateRef = useRef(false), runningRef = useRef(false), patchQueueRef = useRef<Promise<unknown>>(Promise.resolve()), sessionRef = useRef<number | null>(null);
  const secondary = useMemo(() => new URLSearchParams(window.location.search).get("mode") === "secondary", []);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const updateSettings = useCallback((next: Settings | null) => { settingsRef.current = next; setSettings(next); }, []);
  const syncSession = useCallback((next: PipelineState, force = false) => {
    if (!force && (next.sessionId === null || next.sessionId === sessionRef.current)) return;
    sessionRef.current = next.sessionId; setLines([]);
  }, []);
  const loadSettings = useCallback(() => {
    setSettingsError(null);
    getSettings().then((current) => { if (mountedRef.current) updateSettings(current); }).catch((err: unknown) => { if (mountedRef.current) setSettingsError(toErrorMessage(err)); });
  }, [updateSettings]);
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const register = (subscription: Promise<UnlistenFn>) => void subscription.then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten))).catch((err: unknown) => console.error("订阅悬浮窗事件失败", err));
    register(onSubtitle((segment) => {
      if (sessionRef.current === null) sessionRef.current = segment.sessionId;
      setLines((prev) => [...prev, segment]);
      setInterim((prev) => (prev && prev.sessionId === segment.sessionId ? null : prev));
    }));
    register(onSubtitleInterim(setInterim));
    register(onOverlayPin((payload) => setPinned(payload.segment)));
    register(onPipelineState((next) => {
      receivedStateRef.current = true; runningRef.current = next.running; setState(next);
      if (!next.running) { setLevel(0); setInterim(null); }
      syncSession(next);
    }));
    register(onSettingsChanged(updateSettings));
    register(onAudioLevel((payload) => { if (runningRef.current) setLevel(Number.isFinite(payload.rms) ? Math.min(1, Math.max(0, payload.rms)) : 0); }));
    loadSettings();
    getOverlayPin().then((segment) => { if (!disposed) setPinned(segment); }).catch((err: unknown) => console.error("读取固定字幕失败", err));
    getPipelineState().then((current) => {
      if (disposed || receivedStateRef.current) return;
      runningRef.current = current.running; setState(current); if (!current.running) setLevel(0);
      syncSession(current);
    }).catch((err: unknown) => console.error("读取管线状态失败", err));
    return () => { disposed = true; unlisteners.forEach((unlisten) => unlisten()); };
  }, [updateSettings, loadSettings, syncSession]);
  const run = useCallback(async (action: () => Promise<void>) => { try { await action(); } catch (err) { toast.error(toErrorMessage(err)); } }, []);
  const applySession = useCallback((next: PipelineState) => {
    runningRef.current = next.running; setInterim(null); setState(next); if (!next.running) setLevel(0);
  }, []);
  const actions = useMemo(() => {
    const session = (fn: () => Promise<PipelineState>) => () => run(async () => applySession(await fn()));
    const settingsAction = (fn: () => Promise<Settings>) => () => run(async () => updateSettings(await fn()));
    const queued = (fn: () => Promise<Settings>) => () => { patchQueueRef.current = patchQueueRef.current.then(() => run(async () => updateSettings(await fn()))); };
    return {
      start: () => run(async () => { const next = await startSession(); syncSession(next, true); applySession(next); }), stop: session(stopSession), pause: session(pauseSessionApi), resume: session(resumeSessionApi),
      hide: () => run(hideOverlay), openMain: () => run(showMainWindow), openOverlaySettings: () => run(openOverlaySettingsApi),
      cycleTargetLanguage: settingsAction(cycleTargetLanguageApi), resetPosition: settingsAction(resetOverlayPosition),
      toggleShowOriginal: queued(toggleOverlayShowOriginal), toggleShowTranslation: queued(toggleOverlayShowTranslation),
      patchOverlay: (patch: Partial<OverlaySettings>) => { patchQueueRef.current = patchQueueRef.current.then(() => run(async () => updateSettings(await patchSettings({ overlay: patch })))); },
      adjustFontSize: (delta: number) => { patchQueueRef.current = patchQueueRef.current.then(() => run(async () => {
        const current = settingsRef.current; if (!current) return;
        const next = Math.min(48, Math.max(14, current.overlay.fontSize + delta));
        if (next !== current.overlay.fontSize) updateSettings(await patchSettings({ overlay: { fontSize: next } }));
      })); },
      pin: (segmentId: number | null) => run(async () => setPinned(await setOverlayPin(segmentId))),
    };
  }, [run, applySession, updateSettings, syncSession]);
  return { settings, settingsError, retrySettings: loadSettings, lines, interim, state, level, pinned, secondary, ...actions };
}
