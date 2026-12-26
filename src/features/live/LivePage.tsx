import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Play, Square, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { listAudioDevices } from "@/lib/api/session";
import { getSettings, saveSettings } from "@/lib/api/settings";
import { cn } from "@/lib/utils";
import type {
  AudioSettings,
  AudioSourceKind,
  PipelinePhase,
  PipelineState,
  Settings,
} from "@/types";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LevelMeter } from "./LevelMeter";
import { SessionStats } from "./SessionStats";
import { SourceControl } from "./SourceControl";
import { SubtitleFeed } from "./SubtitleFeed";
import { usePipeline } from "./usePipeline";

interface StatusMeta {
  label: string;
  dot: string;
}

const PHASE_META: Record<PipelinePhase, StatusMeta> = {
  idle: { label: "待机", dot: "bg-muted-foreground/60" },
  listening: { label: "监听中", dot: "bg-success" },
  recognizing: { label: "识别中", dot: "bg-warning" },
  translating: { label: "翻译中", dot: "bg-primary" },
  error: { label: "错误", dot: "bg-destructive" },
};

const ACTIVE_PHASES: Record<PipelinePhase, boolean> = {
  idle: false,
  listening: true,
  recognizing: true,
  translating: true,
  error: false,
};

function StatusPill({ state, hasError }: { state: PipelineState; hasError: boolean }) {
  const meta = PHASE_META[state.phase];
  return (
    <span
      role="status"
      aria-live="polite"
      className="inline-flex h-9 items-center gap-2 text-[13px] font-medium text-foreground"
    >
      <span
        aria-hidden="true"
        className={cn(
          "h-2 w-2 rounded-full",
          meta.dot,
          state.running && ACTIVE_PHASES[state.phase] && "motion-safe:animate-pulse",
        )}
      />
      {meta.label}
      {hasError && state.phase !== "error" ? (
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-destructive" />
      ) : null}
    </span>
  );
}

export function LivePage() {
  const queryClient = useQueryClient();
  const {
    state,
    subtitles,
    level,
    error,
    segmentCount,
    averageLatency,
    elapsedSec,
    start,
    stop,
    clearError,
  } = usePipeline();
  const [pending, setPending] = useState<"start" | "stop" | null>(null);
  const [saving, setSaving] = useState(false);

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: getSettings,
  });
  const settings = settingsQuery.data;
  const source = settings?.audio.source;

  const devicesQuery = useQuery({
    queryKey: ["audio-devices", source],
    queryFn: () => listAudioDevices(source ?? "loopback"),
    enabled: source !== undefined,
  });

  const running = state.running;
  const hasError = error !== null || state.error !== null;
  const controlsDisabled = running || saving || pending !== null || !settings;
  const disabledHint = running
    ? "停止后可切换"
    : saving
      ? "正在保存设置…"
      : pending !== null
        ? "正在切换会话状态…"
        : undefined;

  const persistAudio = async (patch: Partial<AudioSettings>) => {
    if (!settings) return;
    const next: Settings = { ...settings, audio: { ...settings.audio, ...patch } };
    setSaving(true);
    try {
      const saved = await saveSettings(next);
      queryClient.setQueryData(["settings"], saved);
    } catch (err) {
      toast.error(`保存设置失败：${toErrorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSourceChange = (nextSource: AudioSourceKind) => {
    if (!settings || settings.audio.source === nextSource || running || saving) return;
    void persistAudio({ source: nextSource, deviceId: null });
  };

  const handleDeviceChange = (deviceId: string) => {
    if (!settings || settings.audio.deviceId === deviceId || running || saving) return;
    void persistAudio({ deviceId });
  };

  const handleToggle = async () => {
    if (pending) return;
    const action = running ? "stop" : "start";
    setPending(action);
    try {
      if (action === "stop") await stop();
      else await start();
    } catch (err) {
      const label = action === "start" ? "启动翻译失败" : "停止翻译失败";
      toast.error(`${label}：${toErrorMessage(err)}`);
    } finally {
      setPending(null);
    }
  };

  const buttonLabel =
    pending === "start"
      ? "正在启动…"
      : pending === "stop"
        ? "正在停止…"
        : running
          ? "停止翻译"
          : "开始翻译";

  return (
    <div className="flex min-h-full flex-col gap-5">
      <PageHeader
        title="实时翻译"
        description="捕获系统声音或麦克风，实时生成双语字幕。"
      />

      <Card className="p-4">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end sm:gap-6">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">状态</span>
              <StatusPill state={state} hasError={hasError} />
            </div>
            <SourceControl
              audio={settings?.audio}
              devices={devicesQuery.data ?? []}
              devicesLoading={devicesQuery.isLoading}
              disabled={controlsDisabled}
              disabledHint={disabledHint}
              settingsError={settingsQuery.isError}
              onSourceChange={handleSourceChange}
              onDeviceChange={handleDeviceChange}
            />
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              size="lg"
              variant={running ? "outline" : "default"}
              onClick={() => void handleToggle()}
              disabled={pending !== null || settings === undefined}
              aria-busy={pending !== null}
              className="min-w-[124px]"
            >
              {pending !== null ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : running ? (
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              )}
              {buttonLabel}
            </Button>
          </div>
        </div>
      </Card>

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-4 py-3 text-[13px]"
        >
          <TriangleAlert
            className="mt-0.5 h-4 w-4 shrink-0 text-destructive-text"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-destructive-text">
              {error.phase ? `${error.phase}阶段出错` : "管线出错"}
            </p>
            <p className="mt-0.5 break-words text-muted-foreground">{error.message}</p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            aria-label="关闭错误提示"
            onClick={clearError}
          >
            <X />
          </Button>
        </div>
      ) : null}

      <div className="grid flex-1 gap-4 md:grid-cols-[minmax(240px,280px)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="p-4">
            <LevelMeter level={level} active={running} />
          </Card>
          <Card className="p-4">
            <SessionStats
              segmentCount={segmentCount}
              averageLatency={averageLatency}
              elapsedSec={elapsedSec}
              running={running}
            />
          </Card>
        </div>

        <Card className="flex min-h-[360px] max-h-[calc(100vh-300px)] min-w-0 flex-col overflow-hidden p-0">
          <SubtitleFeed subtitles={subtitles} running={running} />
        </Card>
      </div>
    </div>
  );
}
