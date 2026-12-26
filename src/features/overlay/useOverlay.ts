import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  onAudioLevel,
  onPipelineState,
  onSettingsChanged,
  onSubtitle,
  onSubtitleInterim,
  type UnlistenFn,
} from "@/lib/api/events";
import { toErrorMessage } from "@/lib/api/errors";
import { hideOverlay, showMainWindow, toggleOverlayShowOriginal } from "@/lib/api/overlay";
import { getPipelineState, startSession, stopSession } from "@/lib/api/session";
import { getSettings } from "@/lib/api/settings";
import type { InterimSubtitle, PipelineState, Settings, SubtitleSegment } from "@/types";

/** 悬浮窗本地保留的字幕条数上限；超出时丢弃最早的条目。 */
const MAX_LINES = 50;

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

export interface UseOverlayResult {
  settings: Settings | null;
  lines: SubtitleSegment[];
  /** 最新一条已识别、翻译未返回的临时字幕；最终字幕抵达、停止或开始时清除。 */
  interim: InterimSubtitle | null;
  state: PipelineState;
  /** 最近一次音频电平 rms，范围 0..1。 */
  level: number;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  hide: () => Promise<void>;
  openMain: () => Promise<void>;
  /** 切换是否显示原文；后端持久化并返回新设置。 */
  toggleShowOriginal: () => Promise<void>;
}

/**
 * 悬浮字幕窗状态：初始化设置与管线状态，订阅 `subtitle` / `subtitle-interim` /
 * `pipeline-state` / `settings-changed` / `audio-level`，并提供开始/停止/隐藏/打开主窗口动作。
 */
export function useOverlay(): UseOverlayResult {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [lines, setLines] = useState<SubtitleSegment[]>([]);
  const [interim, setInterim] = useState<InterimSubtitle | null>(null);
  const [state, setState] = useState<PipelineState>(IDLE_STATE);
  const [level, setLevel] = useState(0);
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
          console.error("订阅悬浮窗事件失败", err);
        });
    };

    register(
      onSubtitle((segment) => {
        setLines((prev) => {
          const next = [...prev, segment];
          return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
        });
        // 最终字幕到达：只有匹配当前临时字幕的会话与原文时才清除。
        setInterim((prev) =>
          prev && prev.sessionId === segment.sessionId && prev.original === segment.original
            ? null
            : prev,
        );
      }),
    );
    register(
      onSubtitleInterim((payload) => {
        setInterim(payload);
      }),
    );
    register(
      onPipelineState((next) => {
        receivedStateRef.current = true;
        runningRef.current = next.running;
        setState(next);
        if (!next.running) {
          setLevel(0);
          setInterim(null);
        }
      }),
    );
    register(
      onSettingsChanged((next) => {
        setSettings(next);
      }),
    );
    register(
      onAudioLevel((payload) => {
        if (!runningRef.current) return;
        setLevel(clampLevel(payload.rms));
      }),
    );

    getSettings()
      .then((current) => {
        if (!disposed) setSettings(current);
      })
      .catch((err: unknown) => {
        if (!disposed) toast.error(toErrorMessage(err));
      });

    getPipelineState()
      .then((current) => {
        if (disposed || receivedStateRef.current) return;
        runningRef.current = current.running;
        setState(current);
        if (!current.running) setLevel(0);
      })
      .catch((err: unknown) => {
        console.error("读取管线状态失败", err);
      });

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  const start = useCallback(async () => {
    try {
      const next = await startSession();
      runningRef.current = next.running;
      setInterim(null);
      setState(next);
      if (!next.running) setLevel(0);
    } catch (err) {
      toast.error(toErrorMessage(err));
    }
  }, []);

  const stop = useCallback(async () => {
    try {
      const next = await stopSession();
      runningRef.current = next.running;
      setInterim(null);
      setState(next);
      if (!next.running) setLevel(0);
    } catch (err) {
      toast.error(toErrorMessage(err));
    }
  }, []);

  const hide = useCallback(async () => {
    try {
      await hideOverlay();
    } catch (err) {
      toast.error(toErrorMessage(err));
    }
  }, []);

  const openMain = useCallback(async () => {
    try {
      await showMainWindow();
    } catch (err) {
      toast.error(toErrorMessage(err));
    }
  }, []);

  const toggleShowOriginal = useCallback(async () => {
    try {
      const next = await toggleOverlayShowOriginal();
      setSettings(next);
    } catch (err) {
      toast.error(toErrorMessage(err));
    }
  }, []);

  return {
    settings,
    lines,
    interim,
    state,
    level,
    start,
    stop,
    hide,
    openMain,
    toggleShowOriginal,
  };
}
