import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { onAudioLevel, onMediaProgress, onPipelineDropped, onPipelineError, onPipelineState, onSubtitle, onSubtitleInterim, type UnlistenFn } from "@/lib/api/events";
import { deleteSession, endOpenSession, exportLiveSubtitles, exportSession, lastOpenSession, retryLiveSegments } from "@/lib/api/history";
import { notifyUser } from "@/lib/api/overlay";
import { cancelMediaImport, getPipelineState, importMediaFile, pauseSession, resumeSession, startSession, stopSession } from "@/lib/api/session";
import { useI18n } from "@/lib/i18n";
import type { InterimSubtitle, LiveSessionOptions, MediaImportTask, MediaProgressPayload, PipelineErrorPayload, PipelineState, SessionSummary, Settings, SubtitleSegment } from "@/types";
/** 字幕流最多保留的条目数；超出时丢弃最早的条目。会话统计不受此上限影响。 */
export const MAX_SUBTITLES = 1000;
const ERROR_NOTIFY_THROTTLE_MS = 30_000;
const IDLE_STATE: PipelineState = { running: false, sessionId: null, phase: "idle", error: null };
const EMPTY_TOTALS = { segmentCount: 0, totalLatencyMs: 0, failedCount: 0 };
/** 媒体导入任务行：任务信息、最近进度、失败信息与是否临时会话。 */
export interface MediaImportTaskState { task: MediaImportTask; progress: MediaProgressPayload | null; error: string | null; ephemeral: boolean }
/** 刚结束会话的汇总数据：运行 → 空闲且至少有 1 段字幕时生成。 */
interface PipelineSessionSummary { segmentCount: number; averageLatency: number | null; elapsedSec: number; failedCount: number; droppedCount: number }
export interface SubtitleGap { at: number; ordinal: number; kind: "reconnect" | "dropped"; count: number }
const isFailed = (segment: SubtitleSegment) => segment.translated === null && !segment.translationSkipped && !segment.edited;
interface UsePipelineResult {
  state: PipelineState; subtitles: SubtitleSegment[]; interims: InterimSubtitle[]; level: number; error: PipelineErrorPayload | null; segmentCount: number; averageLatency: number | null; elapsedSec: number; summary: PipelineSessionSummary | null; droppedSegments: number; openSession: SessionSummary | null;
  resumePromptDismissed: boolean; dismissResumePrompt: () => void; reopenResumePrompt: () => void;
  mediaTasks: MediaImportTaskState[]; importingMedia: boolean; start: (resume?: boolean, options?: LiveSessionOptions) => Promise<void>; resumeLastSession: () => Promise<void>; dismissOpenSession: () => Promise<void>; stop: () => Promise<void>; pause: () => Promise<void>; resume: () => Promise<void>;
  gaps: SubtitleGap[]; retryFailed: () => Promise<number>; exportLast: (format: "srt" | "txt") => Promise<string | null>;
  retrySegment: (segmentId: number) => Promise<SubtitleSegment>; clearError: () => void; dismissSummary: () => void; importMedia: () => Promise<void>; cancelImport: (taskId: string) => Promise<void>; exportMediaTask: (sessionId: number) => Promise<void>; deleteMediaTask: (taskId: string, sessionId: number) => Promise<void>; dismissMediaTask: (taskId: string) => void;
}
/** 统一管理一组事件订阅：组件卸载后到达的 unlisten 会立即释放。 */
function createSubscriptions(label: string) {
  let disposed = false;
  const unlisteners: UnlistenFn[] = [];
  return { get disposed() { return disposed; }, add: (subscription: Promise<UnlistenFn>) => { subscription.then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten))).catch((error: unknown) => console.error(label, error)); }, dispose: () => { disposed = true; for (const unlisten of unlisteners) unlisten(); } };
}
/** 实时翻译管线的前端状态：订阅管线事件，并提供开始/停止动作。 */
function usePipelineState(): UsePipelineResult {
  const queryClient = useQueryClient(), { t } = useI18n(), tRef = useRef(t);
  const [state, setState] = useState<PipelineState>(IDLE_STATE), [subtitles, setSubtitles] = useState<SubtitleSegment[]>([]), [interims, setInterims] = useState<InterimSubtitle[]>([]);
  const [totals, setTotals] = useState(EMPTY_TOTALS), [sessionStartedAt, setSessionStartedAt] = useState<number | null>(null), [elapsedSec, setElapsedSec] = useState(0), [level, setLevel] = useState(0);
  const [error, setError] = useState<PipelineErrorPayload | null>(null), [summary, setSummary] = useState<PipelineSessionSummary | null>(null), [droppedSegments, setDroppedSegments] = useState(0);
  const [openSession, setOpenSession] = useState<SessionSummary | null>(null), [resumePromptDismissed, setResumePromptDismissed] = useState(false), [mediaTasks, setMediaTasks] = useState<MediaImportTaskState[]>([]), [importingMedia, setImportingMedia] = useState(false);
  const importingMediaRef = useRef(false), mediaTimeoutsRef = useRef<number[]>([]), receivedStateRef = useRef(false), runningRef = useRef(false), wasRunningRef = useRef(false), subtitlesRef = useRef<SubtitleSegment[]>([]);
  const [gaps, setGaps] = useState<SubtitleGap[]>([]);
  const sessionClockRef = useRef<{ sessionId: number | null; startedAt: number } | null>(null), notifyAtRef = useRef<Record<string, number>>({});
  const runRef = useRef<{ state: PipelineState; startedAt: number; ordinal: number; dropped: number } | null>(null);
  const initialSubtitles = useRef<SubtitleSegment[]>([]);
  useEffect(() => { tRef.current = t; }, [t]);
  useEffect(() => { subtitlesRef.current = subtitles; }, [subtitles]);
  // 运行 → 空闲且产生过字幕时生成会话汇总；下一次开始（running → true）时清空。
  useEffect(() => { const wasRunning = wasRunningRef.current; wasRunningRef.current = state.running; if (state.running) return setSummary(null); if (wasRunning && totals.segmentCount > 0) setSummary({ segmentCount: totals.segmentCount, averageLatency: Math.round(totals.totalLatencyMs / totals.segmentCount), elapsedSec, failedCount: totals.failedCount, droppedCount: droppedSegments }); else if (totals.segmentCount > 0) setSummary((current) => current ? { ...current, failedCount: totals.failedCount } : null); }, [state.running, totals, elapsedSec, droppedSegments]);
  // 会话时钟保存在 Provider 内：切换页面导致 LivePage 卸载后计时仍持续。
  const syncSession = useCallback((next: PipelineState) => {
    if (!next.running) { sessionClockRef.current = null; setSessionStartedAt(null); return; }
    const current = sessionClockRef.current;
    if (current !== null && current.sessionId === next.sessionId) return;
    const startedAt = Date.now(); sessionClockRef.current = { sessionId: next.sessionId, startedAt }; setSessionStartedAt(startedAt); setElapsedSec(0);
  }, []);
  useEffect(() => { if (sessionStartedAt === null) return; const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - sessionStartedAt) / 1000))); update(); const timer = window.setInterval(update, 1000); return () => window.clearInterval(timer); }, [sessionStartedAt]);
  const scheduleMediaRemoval = useCallback((taskId: string, delay: number) => { const timeout = window.setTimeout(() => { mediaTimeoutsRef.current = mediaTimeoutsRef.current.filter((item) => item !== timeout); setMediaTasks((prev) => prev.filter((item) => item.task.taskId !== taskId)); }, delay); mediaTimeoutsRef.current.push(timeout); }, []);
  useEffect(() => () => { for (const timeout of mediaTimeoutsRef.current) window.clearTimeout(timeout); mediaTimeoutsRef.current = []; }, []);
  const applyNext = useCallback((next: PipelineState) => {
    receivedStateRef.current = true;
    const previous = runRef.current, buffered = initialSubtitles.current;
    if (buffered.length > 0) initialSubtitles.current = [];
    if (next.running && (!previous?.state.running || previous.state.sessionId !== next.sessionId)) {
      const retained = buffered.filter((row) => row.sessionId === next.sessionId);
      const totals = retained.length > 0 ? { segmentCount: retained.length, totalLatencyMs: 0, failedCount: 0 } : EMPTY_TOTALS;
      for (const row of retained) {
        totals.totalLatencyMs += row.latencyMs;
        if (isFailed(row)) totals.failedCount++;
      }
      runRef.current = { state: next, startedAt: retained[0]?.tsMs ?? Date.now(), ordinal: retained.length, dropped: 0 };
      subtitlesRef.current = retained;
      setSubtitles(retained); setTotals(totals); setDroppedSegments(0); setGaps([]); setError(null); setSummary(null); setOpenSession(null);
    } else if (previous) {
      if (next.running && next.phase === "reconnecting" && previous.state.phase !== "reconnecting") {
        const gap: SubtitleGap = { at: Date.now(), ordinal: previous.ordinal, kind: "reconnect", count: 0 };
        setGaps((list) => [...list, gap].slice(-MAX_SUBTITLES));
      }
      previous.state = { ...next, sessionId: next.sessionId ?? previous.state.sessionId, effective: next.effective ?? previous.state.effective };
    }
    runningRef.current = next.running && next.phase !== "paused" && next.phase !== "reconnecting";
    syncSession(next); setState(next);
    if (!runningRef.current) { setLevel(0); setInterims([]); }
  }, [syncSession]);
  // 媒体导入任务与进度事件提升到 Provider：切换页面后任务行与监听仍保留。
  useEffect(() => {
    const subs = createSubscriptions("订阅媒体导入事件失败");
    const patchTask = (taskId: string, patch: Partial<MediaImportTaskState>) => setMediaTasks((prev) => prev.map((item) => (item.task.taskId === taskId ? { ...item, ...patch } : item)));
    subs.add(onMediaProgress((payload) => {
      patchTask(payload.taskId, { progress: payload });
      if (payload.finished && payload.stage === "done") {
        if (queryClient.getQueryData<Settings>(["settings"])?.history.enabled ?? true) { toast.success(tRef.current("媒体导入完成，可在历史记录中查看")); void queryClient.invalidateQueries({ queryKey: ["sessions"] }); void queryClient.invalidateQueries({ queryKey: ["history-search"] }); scheduleMediaRemoval(payload.taskId, 2500); } else toast.success(tRef.current("媒体导入完成（临时会话，可导出后删除）"));
      }
      if (payload.finished && payload.stage === "error") { patchTask(payload.taskId, { error: tRef.current("导入失败") }); toast.error(tRef.current("导入失败")); }
    }));
    return subs.dispose;
  }, [queryClient, scheduleMediaRemoval]);
  useEffect(() => {
    const subs = createSubscriptions("订阅管线事件失败");
    const notifyError = (payload: PipelineErrorPayload) => {
      if (!queryClient.getQueryData<Settings>(["settings"])?.general.notifyOnError) return;
      const now = Date.now();
      if (now - (notifyAtRef.current[payload.phase] ?? 0) < ERROR_NOTIFY_THROTTLE_MS) return;
      notifyAtRef.current[payload.phase] = now; void notifyUser(tRef.current("翻译出错"), `${payload.phase}：${payload.message}`).catch((error: unknown) => console.error("发送错误通知失败", error));
    };
    // 统计在切片前累计，避免超过上限后段数与平均延迟被截断。
    subs.add(onSubtitle((segment) => {
      if (!receivedStateRef.current) {
        const buffered = initialSubtitles.current;
        if (buffered.length === MAX_SUBTITLES) buffered.shift();
        buffered.push(segment);
        return;
      }
      if (runRef.current?.state.sessionId !== segment.sessionId) return;
      runRef.current.ordinal++;
      setSubtitles((prev) => [...prev, segment].slice(-MAX_SUBTITLES));
      setError((current) => current?.phase === "识别" || current?.phase === "翻译" && segment.translated !== null ? null : current);
      setTotals((prev) => ({ segmentCount: prev.segmentCount + 1, totalLatencyMs: prev.totalLatencyMs + segment.latencyMs, failedCount: prev.failedCount + (isFailed(segment) ? 1 : 0) }));
      setInterims((prev) => prev.some((item) => item.sessionId === segment.sessionId) ? prev.filter((item) => item.sessionId !== segment.sessionId) : prev);
    }));
    subs.add(onSubtitleInterim((interim) => setInterims((prev) => { const index = prev.findIndex((item) => item.sessionId === interim.sessionId && item.interimId === interim.interimId); return index >= 0 ? [...prev.slice(0, index), interim, ...prev.slice(index + 1)] : [...prev, interim].slice(-MAX_SUBTITLES); })));
    subs.add(onPipelineState(applyNext));
    subs.add(onPipelineDropped(({ sessionId, dropped }) => {
      const run = runRef.current;
      if (!run || run.state.sessionId !== sessionId) return;
      if (dropped > run.dropped) {
        const gap: SubtitleGap = { at: Date.now(), ordinal: run.ordinal, kind: "dropped", count: dropped - run.dropped };
        run.dropped = dropped;
        setGaps((list) => {
          const tail = list[list.length - 1];
          return tail?.kind === "dropped" && tail.ordinal === gap.ordinal ? [...list.slice(0, -1), { ...tail, count: tail.count + gap.count }] : [...list, gap].slice(-MAX_SUBTITLES);
        });
      }
      setDroppedSegments(dropped);
    }));
    // 媒体导入失败已由任务行与 toast 展示，不再重复进入全局错误横幅。
    subs.add(onPipelineError((payload) => {
      if (payload.phase === "media") return;
      const run = runRef.current;
      if (payload.phase === "音频" && run?.state.running && run.state.phase !== "reconnecting") {
        const gap: SubtitleGap = { at: Date.now(), ordinal: run.ordinal, kind: "reconnect", count: 0 };
        setGaps((list) => [...list, gap].slice(-MAX_SUBTITLES));
      }
      setError(payload);
      notifyError(payload);
    }));
    subs.add(onAudioLevel((payload) => { if (runningRef.current) setLevel(Number.isFinite(payload.rms) ? Math.min(1, Math.max(0, payload.rms)) : 0); }));
    // 页面切换到实时页时后端可能已在运行，先同步一次真实状态；空闲时检查是否有上次未结束的会话。
    getPipelineState().then((current) => {
      if (subs.disposed) return;
      if (!receivedStateRef.current) applyNext(current);
      if (current.running || runRef.current?.state.running) return;
      lastOpenSession().then((session) => { if (!subs.disposed && !runRef.current?.state.running) { setOpenSession(session); setResumePromptDismissed(false); } }).catch((error: unknown) => console.error("读取未结束会话失败", error));
    }).catch((error: unknown) => console.error("读取管线初始状态失败", error));
    return subs.dispose;
  }, [queryClient, applyNext]);
  const start = useCallback(async (resume = false, options?: LiveSessionOptions) => {
    const previous = runRef.current;
    const next = await startSession(resume, options);
    if (runRef.current === previous) applyNext(next);
  }, [applyNext]);
  const resumeLastSession = useCallback(() => start(true), [start]);
  const dismissOpenSession = useCallback(async () => { await endOpenSession(); setOpenSession(null); void queryClient.invalidateQueries({ queryKey: ["sessions"] }); }, [queryClient]);
  const dismissResumePrompt = useCallback(() => setResumePromptDismissed(true), []);
  const reopenResumePrompt = useCallback(() => setResumePromptDismissed(false), []);
  const stop = useCallback(async () => applyNext(await stopSession()), [applyNext]);
  const pause = useCallback(async () => applyNext(await pauseSession()), [applyNext]);
  const resume = useCallback(async () => applyNext(await resumeSession()), [applyNext]);
  const retry = useCallback(async (segmentId?: number) => {
    const run = runRef.current;
    if (!run || run.state.sessionId === null) return [];
    const visible = subtitlesRef.current;
    const sessionId = run.state.sessionId;
    const selection = run.state.effective?.saveHistory === false
      ? { segments: visible.filter((row) => isFailed(row) && (segmentId === undefined || row.id === segmentId)) }
      : segmentId === undefined ? undefined : { segmentIds: [segmentId] };
    const updated = await retryLiveSegments(sessionId, selection);
    if (runRef.current !== run || updated.length === 0) return updated;
    const replacements = new Map(updated.map((row) => [row.id, row]));
    setSubtitles((prev) => prev.map((row) => replacements.get(row.id) ?? row));
    setTotals((prev) => ({ ...prev, failedCount: Math.max(0, prev.failedCount - updated.length) }));
    if (run.state.effective?.saveHistory) void queryClient.invalidateQueries({ queryKey: ["session-segments", sessionId] });
    setError((current) => current?.phase === "翻译" ? null : current);
    return updated;
  }, [queryClient]);
  const retrySegment = useCallback(async (segmentId: number) => {
    const [updated] = await retry(segmentId);
    if (!updated) throw new Error(tRef.current("未能补译该字幕，请重试。"));
    return updated;
  }, [retry]);
  const retryFailed = useCallback(async () => (await retry()).length, [retry]);
  const exportLast = useCallback(async (format: "srt" | "txt") => {
    const run = runRef.current;
    if (!run || run.state.running || run.state.sessionId === null) return null;
    return run.state.effective?.saveHistory === false ? exportLiveSubtitles(run.startedAt, subtitlesRef.current, format) : exportSession(run.state.sessionId, format);
  }, []);
  const clearError = useCallback(() => { setError(null); setState((prev) => (prev.error === null ? prev : { ...prev, error: null })); }, []);
  const dismissSummary = useCallback(() => setSummary(null), []);
  const fail = useCallback((prefix: string, err: unknown) => toast.error(tRef.current("{prefix}：{error}", { prefix: tRef.current(prefix), error: toErrorMessage(err) })), []);
  const importMedia = useCallback(async () => {
    if (importingMediaRef.current) return;
    importingMediaRef.current = true; setImportingMedia(true);
    try { const task = await importMediaFile(); if (task) setMediaTasks((prev) => [...prev.filter((item) => item.task.taskId !== task.taskId), { task, progress: null, error: null, ephemeral: !(queryClient.getQueryData<Settings>(["settings"])?.history.enabled ?? true) }]); } catch (err) { fail("导入媒体失败", err); } finally { importingMediaRef.current = false; setImportingMedia(false); }
  }, [fail, queryClient]);
  const cancelImport = useCallback(async (taskId: string) => { try { if (!(await cancelMediaImport(taskId))) toast.message(tRef.current("任务已结束")); } catch (err) { fail("取消导入失败", err); } }, [fail]);
  const exportMediaTask = useCallback(async (sessionId: number) => { try { const savedPath = await exportSession(sessionId, "srt"); if (savedPath === null) toast.message(tRef.current("已取消")); else toast.success(tRef.current("已导出到 {path}", { path: savedPath })); } catch (err) { fail("导出字幕失败", err); } }, [fail]);
  const deleteMediaTask = useCallback(async (taskId: string, sessionId: number) => { try { await deleteSession(sessionId); setMediaTasks((prev) => prev.filter((item) => item.task.taskId !== taskId)); toast.success(tRef.current("已删除临时会话")); } catch (err) { fail("删除临时会话失败", err); } }, [fail]);
  const dismissMediaTask = useCallback((taskId: string) => setMediaTasks((prev) => prev.filter((item) => item.task.taskId !== taskId)), []);
  return { state, subtitles, interims, level, error, segmentCount: totals.segmentCount, averageLatency: totals.segmentCount === 0 ? null : Math.round(totals.totalLatencyMs / totals.segmentCount), elapsedSec, summary, droppedSegments, openSession, resumePromptDismissed, dismissResumePrompt, reopenResumePrompt, mediaTasks, importingMedia, gaps, start, resumeLastSession, dismissOpenSession, stop, pause, resume, retrySegment, retryFailed, exportLast, clearError, dismissSummary, importMedia, cancelImport, exportMediaTask, deleteMediaTask, dismissMediaTask };
}
const PipelineContext = createContext<UsePipelineResult | null>(null);
/** 把管线状态提升到页面之上：切换侧栏页面时字幕、错误与统计不丢失。 */
export function PipelineProvider({ children }: { children: ReactNode }) {
  return createElement(PipelineContext.Provider, { value: usePipelineState() }, children);
}
export function usePipeline(): UsePipelineResult {
  const pipeline = useContext(PipelineContext);
  if (pipeline === null) throw new Error("usePipeline 必须在 PipelineProvider 内使用");
  return pipeline;
}
