import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { onAudioLevel, onMediaProgress, onPipelineDropped, onPipelineError, onPipelineState, onSubtitle, onSubtitleInterim, type UnlistenFn } from "@/lib/api/events";
import { deleteSession, endOpenSession, exportSession, lastOpenSession, retranslateSegment } from "@/lib/api/history";
import { notifyUser } from "@/lib/api/overlay";
import { cancelMediaImport, getPipelineState, importMediaFile, pauseSession, resumeSession, startSession, stopSession } from "@/lib/api/session";
import { useI18n } from "@/lib/i18n";
import type { InterimSubtitle, MediaImportTask, MediaProgressPayload, PipelineErrorPayload, PipelineState, SessionSummary, Settings, SubtitleSegment } from "@/types";
/** 字幕流最多保留的条目数；超出时丢弃最早的条目。会话统计不受此上限影响。 */
// 字幕流已虚拟化，保留 1000 条不会增加 DOM 成本，长会话滚动回看时也不会过早丢失内容。
export const MAX_SUBTITLES = 1000;
const ERROR_NOTIFY_THROTTLE_MS = 30_000;
const IDLE_STATE: PipelineState = { running: false, sessionId: null, phase: "idle", error: null };
const EMPTY_TOTALS = { segmentCount: 0, totalLatencyMs: 0, failedCount: 0 };
/** 媒体导入任务行：任务信息、最近进度、失败信息与是否临时会话。 */
export interface MediaImportTaskState { task: MediaImportTask; progress: MediaProgressPayload | null; error: string | null; ephemeral: boolean }
/** 刚结束会话的汇总数据：运行 → 空闲且至少有 1 段字幕时生成。 */
interface PipelineSessionSummary { segmentCount: number; averageLatency: number | null; elapsedSec: number; failedCount: number; droppedCount: number }
interface UsePipelineResult {
  state: PipelineState; subtitles: SubtitleSegment[]; interims: InterimSubtitle[]; level: number; error: PipelineErrorPayload | null;
  segmentCount: number; averageLatency: number | null; elapsedSec: number; summary: PipelineSessionSummary | null;
  droppedSegments: number; openSession: SessionSummary | null;
  mediaTasks: MediaImportTaskState[]; importingMedia: boolean;
  start: (resume?: boolean) => Promise<void>; resumeLastSession: () => Promise<void>; dismissOpenSession: () => Promise<void>;
  stop: () => Promise<void>; pause: () => Promise<void>; resume: () => Promise<void>;
  retrySegment: (segmentId: number) => Promise<SubtitleSegment>; clearError: () => void; dismissSummary: () => void;
  importMedia: () => Promise<void>; cancelImport: (taskId: string) => Promise<void>;
  exportMediaTask: (sessionId: number) => Promise<void>; deleteMediaTask: (taskId: string, sessionId: number) => Promise<void>;
  dismissMediaTask: (taskId: string) => void;
}
/** 实时翻译管线的前端状态：订阅管线事件，并提供开始/停止动作。 */
function usePipelineState(): UsePipelineResult {
  const queryClient = useQueryClient();
  const { t } = useI18n();
  const tRef = useRef(t);
  const [state, setState] = useState<PipelineState>(IDLE_STATE);
  const [subtitles, setSubtitles] = useState<SubtitleSegment[]>([]);
  const [interims, setInterims] = useState<InterimSubtitle[]>([]);
  const [totals, setTotals] = useState(EMPTY_TOTALS);
  const [sessionStartedAt, setSessionStartedAt] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<PipelineErrorPayload | null>(null);
  const [summary, setSummary] = useState<PipelineSessionSummary | null>(null);
  const [droppedSegments, setDroppedSegments] = useState(0);
  const [openSession, setOpenSession] = useState<SessionSummary | null>(null);
  const [mediaTasks, setMediaTasks] = useState<MediaImportTaskState[]>([]);
  const [importingMedia, setImportingMedia] = useState(false);
  const importingMediaRef = useRef(false);
  const mediaTimeoutsRef = useRef<number[]>([]);
  const receivedStateRef = useRef(false);
  const runningRef = useRef(false);
  const wasRunningRef = useRef(false);
  const subtitlesRef = useRef<SubtitleSegment[]>([]);
  const sessionClockRef = useRef<{ sessionId: number | null; startedAt: number } | null>(null);
  const notifyAtRef = useRef<Record<string, number>>({});
  useEffect(() => { tRef.current = t; }, [t]);
  useEffect(() => { subtitlesRef.current = subtitles; }, [subtitles]);
  // 运行 → 空闲且产生过字幕时生成会话汇总；下一次开始（running → true）时清空。
  useEffect(() => {
    const wasRunning = wasRunningRef.current;
    wasRunningRef.current = state.running;
    if (state.running) return setSummary(null);
    if (wasRunning && totals.segmentCount > 0) setSummary({ segmentCount: totals.segmentCount, averageLatency: Math.round(totals.totalLatencyMs / totals.segmentCount), elapsedSec, failedCount: totals.failedCount, droppedCount: droppedSegments });
  }, [state.running, totals, elapsedSec, droppedSegments]);
  // 会话时钟保存在 Provider 内：切换页面导致 LivePage 卸载后计时仍持续。
  const syncSession = useCallback((next: PipelineState) => {
    if (!next.running) { sessionClockRef.current = null; setSessionStartedAt(null); return; }
    const current = sessionClockRef.current;
    if (current !== null && current.sessionId === next.sessionId) return;
    const startedAt = Date.now();
    sessionClockRef.current = { sessionId: next.sessionId, startedAt };
    setSessionStartedAt(startedAt);
    setElapsedSec(0);
  }, []);
  useEffect(() => {
    if (sessionStartedAt === null) return;
    const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - sessionStartedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [sessionStartedAt]);
  const scheduleMediaRemoval = useCallback((taskId: string, delay: number) => {
    const timeout = window.setTimeout(() => {
      mediaTimeoutsRef.current = mediaTimeoutsRef.current.filter((item) => item !== timeout);
      setMediaTasks((prev) => prev.filter((item) => item.task.taskId !== taskId));
    }, delay);
    mediaTimeoutsRef.current.push(timeout);
  }, []);
  useEffect(() => () => {
    for (const timeout of mediaTimeoutsRef.current) window.clearTimeout(timeout);
    mediaTimeoutsRef.current = [];
  }, []);
  // 媒体导入任务与进度事件提升到 Provider：切换页面后任务行与监听仍保留。
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const add = (subscription: Promise<UnlistenFn>) => subscription.then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten))).catch((error: unknown) => console.error("订阅媒体导入事件失败", error));
    add(onMediaProgress((payload) => {
      setMediaTasks((prev) => prev.map((item) => (item.task.taskId === payload.taskId ? { ...item, progress: payload } : item)));
      if (payload.finished && payload.stage === "done") {
        const historyEnabled = queryClient.getQueryData<Settings>(["settings"])?.history.enabled ?? true;
        if (historyEnabled) {
          toast.success(tRef.current("媒体导入完成，可在历史记录中查看"));
          void queryClient.invalidateQueries({ queryKey: ["sessions"] });
          void queryClient.invalidateQueries({ queryKey: ["history-search"] });
          scheduleMediaRemoval(payload.taskId, 2500);
        } else {
          toast.success(tRef.current("媒体导入完成（临时会话，可导出后删除）"));
        }
      }
      if (payload.finished && payload.stage === "error") {
        setMediaTasks((prev) => prev.map((item) => (item.task.taskId === payload.taskId ? { ...item, error: tRef.current("导入失败") } : item)));
        toast.error(tRef.current("导入失败"));
      }
    }));
    return () => { disposed = true; for (const unlisten of unlisteners) unlisten(); };
  }, [queryClient, scheduleMediaRemoval]);
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const add = (subscription: Promise<UnlistenFn>) => { subscription.then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten))).catch((error: unknown) => console.error("订阅管线事件失败", error)); };
    const applyState = (next: PipelineState) => {
      runningRef.current = next.running && next.phase !== "paused";
      syncSession(next);
      setState(next);
      if (next.running) setOpenSession(null);
      if (!next.running || next.phase === "paused") { setLevel(0); setInterims([]); }
    };
    const notifyError = (payload: PipelineErrorPayload) => {
      const settings = queryClient.getQueryData<Settings>(["settings"]);
      if (!settings?.general.notifyOnError) return;
      const now = Date.now();
      const last = notifyAtRef.current[payload.phase] ?? 0;
      if (now - last < ERROR_NOTIFY_THROTTLE_MS) return;
      notifyAtRef.current[payload.phase] = now;
      void notifyUser(tRef.current("翻译出错"), `${payload.phase}：${payload.message}`).catch((error: unknown) => console.error("发送错误通知失败", error));
    };
    add(onSubtitle((segment) => {
      setSubtitles((prev) => [...prev, segment].slice(-MAX_SUBTITLES));
      // 统计在切片前累计，避免超过上限后段数与平均延迟被截断。
      setTotals((prev) => ({ segmentCount: prev.segmentCount + 1, totalLatencyMs: prev.totalLatencyMs + segment.latencyMs, failedCount: prev.failedCount + (segment.translated === null ? 1 : 0) }));
      setInterims((prev) => prev.some((item) => item.sessionId === segment.sessionId && item.original === segment.original) ? prev.filter((item) => item.sessionId !== segment.sessionId || item.original !== segment.original) : prev);
    }));
    add(onSubtitleInterim((interim) => setInterims((prev) => {
      const index = prev.findIndex((item) => item.sessionId === interim.sessionId && item.interimId === interim.interimId);
      return index >= 0 ? [...prev.slice(0, index), interim, ...prev.slice(index + 1)] : [...prev, interim].slice(-MAX_SUBTITLES);
    })));
    add(onPipelineState((next) => { receivedStateRef.current = true; applyState(next); }));
    add(onPipelineDropped((payload) => setDroppedSegments(payload.dropped)));
    // 媒体导入失败已由任务行与 toast 展示，不再重复进入全局错误横幅。
    add(onPipelineError((payload) => {
      if (payload.phase === "media") return;
      setError(payload);
      notifyError(payload);
    }));
    add(onAudioLevel((payload) => { if (runningRef.current) setLevel(Number.isFinite(payload.rms) ? Math.min(1, Math.max(0, payload.rms)) : 0); }));
    // 页面切换到实时页时后端可能已在运行，先同步一次真实状态；空闲时检查是否有上次未结束的会话。
    getPipelineState()
      .then((current) => {
        if (disposed) return;
        if (!receivedStateRef.current) applyState(current);
        if (current.running) return;
        lastOpenSession()
          .then((session) => { if (!disposed) setOpenSession(session); })
          .catch((error: unknown) => console.error("读取未结束会话失败", error));
      })
      .catch((error: unknown) => console.error("读取管线初始状态失败", error));
    return () => { disposed = true; for (const unlisten of unlisteners) unlisten(); };
  }, [queryClient, syncSession]);
  const start = useCallback(async (resume = false) => {
    const next = await startSession(resume);
    receivedStateRef.current = true;
    runningRef.current = next.running;
    sessionClockRef.current = null; // 新会话强制重置时钟（即使后端复用了会话 id）。
    syncSession(next);
    setSubtitles([]);
    setInterims([]);
    setTotals(EMPTY_TOTALS);
    setDroppedSegments(0);
    setLevel(0);
    setError(null);
    setSummary(null);
    setOpenSession(null);
    setState(next);
  }, [syncSession]);
  const resumeLastSession = useCallback(async () => {
    await start(true);
    setSubtitles([]);
    setOpenSession(null);
  }, [start]);
  const dismissOpenSession = useCallback(async () => {
    await endOpenSession();
    setOpenSession(null);
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
  }, [queryClient]);
  const stop = useCallback(async () => {
    const next = await stopSession();
    receivedStateRef.current = true;
    runningRef.current = next.running;
    syncSession(next);
    setState(next);
    setLevel(0);
    setInterims([]);
  }, [syncSession]);
  const pause = useCallback(async () => {
    const next = await pauseSession();
    receivedStateRef.current = true;
    runningRef.current = next.running && next.phase !== "paused";
    syncSession(next);
    setState(next);
    if (!next.running || next.phase === "paused") {
      setLevel(0);
      setInterims([]);
    }
  }, [syncSession]);
  const resume = useCallback(async () => {
    const next = await resumeSession();
    receivedStateRef.current = true;
    runningRef.current = next.running && next.phase !== "paused";
    syncSession(next);
    setState(next);
  }, [syncSession]);
  const retrySegment = useCallback(async (segmentId: number) => {
    const updated = await retranslateSegment(segmentId);
    const previous = subtitlesRef.current.find((item) => item.id === segmentId);
    setSubtitles((prev) => prev.map((item) => item.id === segmentId ? updated : item));
    if (previous?.translated === null && updated.translated !== null) setTotals((prev) => ({ ...prev, failedCount: Math.max(0, prev.failedCount - 1) }));
    return updated;
  }, []);
  const clearError = useCallback(() => {
    setError(null);
    setState((prev) => (prev.error === null ? prev : { ...prev, error: null }));
  }, []);
  const dismissSummary = useCallback(() => setSummary(null), []);
  const importMedia = useCallback(async () => {
    if (importingMediaRef.current) return;
    importingMediaRef.current = true;
    setImportingMedia(true);
    try {
      const task = await importMediaFile();
      if (task) {
        const historyEnabled = queryClient.getQueryData<Settings>(["settings"])?.history.enabled ?? true;
        setMediaTasks((prev) => [...prev.filter((item) => item.task.taskId !== task.taskId), { task, progress: null, error: null, ephemeral: !historyEnabled }]);
      }
    } catch (err) {
      toast.error(tRef.current("{prefix}：{error}", { prefix: tRef.current("导入媒体失败"), error: toErrorMessage(err) }));
    } finally {
      importingMediaRef.current = false;
      setImportingMedia(false);
    }
  }, [queryClient]);
  const cancelImport = useCallback(async (taskId: string) => {
    try {
      const cancelled = await cancelMediaImport(taskId);
      if (!cancelled) toast.message(tRef.current("任务已结束"));
    } catch (err) {
      toast.error(tRef.current("{prefix}：{error}", { prefix: tRef.current("取消导入失败"), error: toErrorMessage(err) }));
    }
  }, []);
  const exportMediaTask = useCallback(async (sessionId: number) => {
    try {
      const savedPath = await exportSession(sessionId, "srt");
      if (savedPath === null) toast.message(tRef.current("已取消"));
      else toast.success(tRef.current("已导出到 {path}", { path: savedPath }));
    } catch (err) {
      toast.error(tRef.current("{prefix}：{error}", { prefix: tRef.current("导出字幕失败"), error: toErrorMessage(err) }));
    }
  }, []);
  const deleteMediaTask = useCallback(async (taskId: string, sessionId: number) => {
    try {
      await deleteSession(sessionId);
      setMediaTasks((prev) => prev.filter((item) => item.task.taskId !== taskId));
      toast.success(tRef.current("已删除临时会话"));
    } catch (err) {
      toast.error(tRef.current("{prefix}：{error}", { prefix: tRef.current("删除临时会话失败"), error: toErrorMessage(err) }));
    }
  }, []);
  const dismissMediaTask = useCallback((taskId: string) => {
    setMediaTasks((prev) => prev.filter((item) => item.task.taskId !== taskId));
  }, []);
  return {
    state, subtitles, interims, level, error,
    segmentCount: totals.segmentCount, averageLatency: totals.segmentCount === 0 ? null : Math.round(totals.totalLatencyMs / totals.segmentCount),
    elapsedSec, summary, droppedSegments, openSession,
    mediaTasks, importingMedia,
    start, resumeLastSession, dismissOpenSession, stop, pause, resume, retrySegment, clearError, dismissSummary,
    importMedia, cancelImport, exportMediaTask, deleteMediaTask, dismissMediaTask,
  };
}
const PipelineContext = createContext<UsePipelineResult | null>(null);
interface PipelineProviderProps { children: ReactNode }
/** 把管线状态提升到页面之上：切换侧栏页面时字幕、错误与统计不丢失。 */
export function PipelineProvider({ children }: PipelineProviderProps) {
  const pipeline = usePipelineState();
  return createElement(PipelineContext.Provider, { value: pipeline }, children);
}
export function usePipeline(): UsePipelineResult {
  const pipeline = useContext(PipelineContext);
  if (pipeline === null) throw new Error("usePipeline 必须在 PipelineProvider 内使用");
  return pipeline;
}
