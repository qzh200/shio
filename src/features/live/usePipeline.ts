import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  onAudioLevel,
  onPipelineError,
  onPipelineState,
  onSubtitle,
  onSubtitleInterim,
  type UnlistenFn,
} from "@/lib/api/events";
import { retranslateSegment } from "@/lib/api/history";
import {
  getPipelineState,
  pauseSession,
  resumeSession,
  startSession,
  stopSession,
} from "@/lib/api/session";
import type {
  InterimSubtitle,
  PipelineErrorPayload,
  PipelineState,
  SubtitleSegment,
} from "@/types";

/** 字幕流最多保留的条目数；超出时丢弃最早的条目。会话统计不受此上限影响。 */
export const MAX_SUBTITLES = 200;

const IDLE_STATE: PipelineState = {
  running: false,
  sessionId: null,
  phase: "idle",
  error: null,
};

function clampLevel(rms: number): number {
  if (!Number.isFinite(rms)) return 0;
  return Math.min(1, Math.max(0, rms));
}

/** 刚结束会话的汇总数据：运行 → 空闲且至少有 1 段字幕时生成。 */
export interface PipelineSessionSummary {
  segmentCount: number;
  averageLatency: number | null;
  elapsedSec: number;
  /** 翻译失败（translated === null）的字幕段数。 */
  failedCount: number;
}

export interface UsePipelineResult {
  state: PipelineState;
  subtitles: SubtitleSegment[];
  /** 已识别、翻译未返回的临时字幕；最终字幕到达后按会话与原文替换移除。 */
  interims: InterimSubtitle[];
  /** 最近一次音频电平 rms，范围 0..1。 */
  level: number;
  error: PipelineErrorPayload | null;
  /** 当前会话累计字幕段数（不受 200 条字幕流上限影响）。 */
  segmentCount: number;
  /** 当前会话全部字幕的平均延迟（毫秒），无字幕时为 null。 */
  averageLatency: number | null;
  /** 当前会话翻译失败的字幕段数。 */
  failedCount: number;
  /** 当前运行会话的开始时间戳（毫秒）；未运行时为 null。 */
  sessionStartedAt: number | null;
  /** 当前（或刚结束的）会话已持续秒数；新会话开始时归零，停止后保持最终值。 */
  elapsedSec: number;
  /** 最近一次运行→空闲且产生字幕的会话汇总；下次开始或关闭后清空。 */
  summary: PipelineSessionSummary | null;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  /** 重新翻译一条失败字幕；成功后按 id 就地替换字幕流中的条目并返回新字幕。 */
  retrySegment: (segmentId: number) => Promise<SubtitleSegment>;
  clearError: () => void;
  dismissSummary: () => void;
}

interface SessionTotals {
  segmentCount: number;
  totalLatencyMs: number;
  failedCount: number;
}

const EMPTY_TOTALS: SessionTotals = { segmentCount: 0, totalLatencyMs: 0, failedCount: 0 };

/**
 * 实时翻译管线的前端状态：订阅 `subtitle` / `subtitle-interim` / `pipeline-state` /
 * `pipeline-error` / `audio-level` 事件，并提供开始/停止动作。事件处理只依赖函数式更新，避免闭包过期。
 */
function usePipelineState(): UsePipelineResult {
  const [state, setState] = useState<PipelineState>(IDLE_STATE);
  const [subtitles, setSubtitles] = useState<SubtitleSegment[]>([]);
  const [interims, setInterims] = useState<InterimSubtitle[]>([]);
  const [totals, setTotals] = useState<SessionTotals>(EMPTY_TOTALS);
  const [sessionStartedAt, setSessionStartedAt] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<PipelineErrorPayload | null>(null);
  const [summary, setSummary] = useState<PipelineSessionSummary | null>(null);
  const receivedStateRef = useRef(false);
  const runningRef = useRef(false);
  const wasRunningRef = useRef(false);
  const subtitlesRef = useRef<SubtitleSegment[]>([]);
  const sessionClockRef = useRef<{ sessionId: number | null; startedAt: number } | null>(null);

  useEffect(() => {
    subtitlesRef.current = subtitles;
  }, [subtitles]);

  // 运行 → 空闲且产生过字幕时生成会话汇总；下一次开始（running → true）时清空。
  useEffect(() => {
    const wasRunning = wasRunningRef.current;
    wasRunningRef.current = state.running;
    if (state.running) {
      setSummary(null);
      return;
    }
    if (wasRunning && totals.segmentCount > 0) {
      setSummary({
        segmentCount: totals.segmentCount,
        averageLatency: Math.round(totals.totalLatencyMs / totals.segmentCount),
        elapsedSec,
        failedCount: totals.failedCount,
      });
    }
  }, [state.running, totals, elapsedSec]);

  // 会话时钟保存在 Provider 内：切换页面导致 LivePage 卸载后计时仍持续，
  // 切回时从原开始时间继续，而不是重新从 00:00 开始。
  const syncSession = useCallback((next: PipelineState) => {
    if (!next.running) {
      sessionClockRef.current = null;
      setSessionStartedAt(null);
      return;
    }
    const current = sessionClockRef.current;
    if (current === null || current.sessionId !== next.sessionId) {
      const startedAt = Date.now();
      sessionClockRef.current = { sessionId: next.sessionId, startedAt };
      setSessionStartedAt(startedAt);
      setElapsedSec(0);
    }
  }, []);

  useEffect(() => {
    if (sessionStartedAt === null) return;
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - sessionStartedAt) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [sessionStartedAt]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const register = (subscription: Promise<UnlistenFn>) => {
      subscription
        .then((unlisten) => {
          if (disposed) unlisten();
          else unlisteners.push(unlisten);
        })
        .catch((err: unknown) => {
          console.error("订阅管线事件失败", err);
        });
    };

    register(
      onSubtitle((segment) => {
        setSubtitles((prev) => {
          const next = [...prev, segment];
          return next.length > MAX_SUBTITLES ? next.slice(next.length - MAX_SUBTITLES) : next;
        });
        // 统计在切片前累计，避免超过上限后段数与平均延迟被截断。
        setTotals((prev) => ({
          segmentCount: prev.segmentCount + 1,
          totalLatencyMs: prev.totalLatencyMs + segment.latencyMs,
          failedCount: prev.failedCount + (segment.translated === null ? 1 : 0),
        }));
        // 最终字幕到达：移除同一会话、同一原文的临时字幕。
        setInterims((prev) =>
          prev.some(
            (item) => item.sessionId === segment.sessionId && item.original === segment.original,
          )
            ? prev.filter(
                (item) =>
                  !(item.sessionId === segment.sessionId && item.original === segment.original),
              )
            : prev,
        );
      }),
    );
    register(
      onSubtitleInterim((interim) => {
        setInterims((prev) => {
          const index = prev.findIndex(
            (item) => item.sessionId === interim.sessionId && item.interimId === interim.interimId,
          );
          if (index >= 0) {
            const next = [...prev];
            next[index] = interim;
            return next;
          }
          const next = [...prev, interim];
          return next.length > MAX_SUBTITLES ? next.slice(next.length - MAX_SUBTITLES) : next;
        });
      }),
    );
    register(
      onPipelineState((next) => {
        receivedStateRef.current = true;
        runningRef.current = next.running && next.phase !== "paused";
        syncSession(next);
        setState(next);
        if (!next.running || next.phase === "paused") {
          setLevel(0);
          setInterims([]);
        }
      }),
    );
    register(
      onPipelineError((payload) => {
        setError(payload);
      }),
    );
    register(
      onAudioLevel((payload) => {
        if (!runningRef.current) return;
        setLevel(clampLevel(payload.rms));
      }),
    );

    // 页面切换到实时页时后端可能已在运行，先同步一次真实状态。
    getPipelineState()
      .then((current) => {
        if (disposed || receivedStateRef.current) return;
        runningRef.current = current.running && current.phase !== "paused";
        syncSession(current);
        setState(current);
        if (!current.running || current.phase === "paused") {
          setLevel(0);
          setInterims([]);
        }
      })
      .catch((err: unknown) => {
        // 初始状态同步失败不阻塞界面，后续管线事件仍会更新状态。
        console.error("读取管线初始状态失败", err);
      });

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, [syncSession]);

  const start = useCallback(async () => {
    const next = await startSession();
    receivedStateRef.current = true;
    runningRef.current = next.running;
    // 新会话强制重置时钟（即使后端复用了会话 id）。
    sessionClockRef.current = null;
    syncSession(next);
    setSubtitles([]);
    setInterims([]);
    setTotals(EMPTY_TOTALS);
    setLevel(0);
    setError(null);
    setSummary(null);
    setState(next);
  }, [syncSession]);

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
    setSubtitles((prev) => {
      const index = prev.findIndex((item) => item.id === segmentId);
      if (index < 0) return prev;
      const next = [...prev];
      next[index] = updated;
      return next;
    });
    if (previous?.translated === null && updated.translated !== null) {
      setTotals((prev) => ({
        ...prev,
        failedCount: Math.max(0, prev.failedCount - 1),
      }));
    }
    return updated;
  }, []);

  const clearError = useCallback(() => setError(null), []);
  const dismissSummary = useCallback(() => setSummary(null), []);

  return {
    state,
    subtitles,
    interims,
    level,
    error,
    segmentCount: totals.segmentCount,
    averageLatency:
      totals.segmentCount === 0
        ? null
        : Math.round(totals.totalLatencyMs / totals.segmentCount),
    failedCount: totals.failedCount,
    sessionStartedAt,
    elapsedSec,
    summary,
    start,
    stop,
    pause,
    resume,
    retrySegment,
    clearError,
    dismissSummary,
  };
}

const PipelineContext = createContext<UsePipelineResult | null>(null);

export interface PipelineProviderProps {
  children: ReactNode;
}

/**
 * 把管线状态提升到页面之上：切换侧栏页面时 `LivePage` 会卸载，
 * 但会话字幕、错误与统计由该 Provider 持续持有，切回后不丢失。
 */
export function PipelineProvider({ children }: PipelineProviderProps) {
  const pipeline = usePipelineState();
  return createElement(PipelineContext.Provider, { value: pipeline }, children);
}

export function usePipeline(): UsePipelineResult {
  const pipeline = useContext(PipelineContext);
  if (pipeline === null) {
    throw new Error("usePipeline 必须在 PipelineProvider 内使用");
  }
  return pipeline;
}
