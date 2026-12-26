import { useCallback, useEffect, useRef, useState } from "react";
import {
  onAudioLevel,
  onPipelineError,
  onPipelineState,
  onSubtitle,
  type UnlistenFn,
} from "@/lib/api/events";
import { getPipelineState, startSession, stopSession } from "@/lib/api/session";
import type { PipelineErrorPayload, PipelineState, SubtitleSegment } from "@/types";

/** 字幕流最多保留的条目数；超出时丢弃最早的条目。 */
const MAX_SUBTITLES = 200;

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

export interface UsePipelineResult {
  state: PipelineState;
  subtitles: SubtitleSegment[];
  /** 最近一次音频电平 rms，范围 0..1。 */
  level: number;
  error: PipelineErrorPayload | null;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  clearError: () => void;
}

/**
 * 实时翻译管线的前端状态：订阅 `subtitle` / `pipeline-state` / `pipeline-error` /
 * `audio-level` 事件，并提供开始/停止动作。事件处理只依赖函数式更新，避免闭包过期。
 */
export function usePipeline(): UsePipelineResult {
  const [state, setState] = useState<PipelineState>(IDLE_STATE);
  const [subtitles, setSubtitles] = useState<SubtitleSegment[]>([]);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<PipelineErrorPayload | null>(null);
  const receivedStateRef = useRef(false);
  const runningRef = useRef(false);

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
      }),
    );
    register(
      onPipelineState((next) => {
        receivedStateRef.current = true;
        runningRef.current = next.running;
        setState(next);
        if (!next.running) setLevel(0);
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
        runningRef.current = current.running;
        setState(current);
        if (!current.running) setLevel(0);
      })
      .catch((err: unknown) => {
        // 初始状态同步失败不阻塞界面，后续管线事件仍会更新状态。
        console.error("读取管线初始状态失败", err);
      });

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, []);

  const start = useCallback(async () => {
    const next = await startSession();
    receivedStateRef.current = true;
    runningRef.current = next.running;
    setSubtitles([]);
    setLevel(0);
    setError(null);
    setState(next);
  }, []);

  const stop = useCallback(async () => {
    const next = await stopSession();
    receivedStateRef.current = true;
    runningRef.current = next.running;
    setState(next);
    setLevel(0);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { state, subtitles, level, error, start, stop, clearError };
}
