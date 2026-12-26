import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Play, Square, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { listAudioDevices } from "@/lib/api/session";
import { getSettings, saveSettings } from "@/lib/api/settings";
import { ACTIVE_PHASES, PHASE_META } from "@/lib/pipeline-status";
import { cn } from "@/lib/utils";
import type {
  AudioSettings,
  AudioSourceKind,
  PipelineState,
  Settings,
} from "@/types";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { LevelMeter } from "./LevelMeter";
import { SessionStats } from "./SessionStats";
import { SourceControl } from "./SourceControl";
import { SubtitleFeed } from "./SubtitleFeed";
import { usePipeline } from "./usePipeline";

function StatusPill({ state, hasError }: { state: PipelineState; hasError: boolean }) {
  const meta = PHASE_META[state.phase];
  return (
    <span
      role="status"
      aria-live="polite"
      className="inline-flex h-8 shrink-0 items-center gap-2 text-[13px] font-medium text-foreground"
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
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="实时翻译"
        description="捕获系统声音或麦克风，实时生成双语字幕。"
      />

      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-[var(--background)] px-5 py-2.5">
        <StatusPill state={state} hasError={hasError} />
        <span aria-hidden="true" className="h-4 w-px bg-border" />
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
        <Button
          className="ml-auto min-w-[112px]"
          variant={running ? "outline" : "default"}
          onClick={() => void handleToggle()}
          disabled={pending !== null || settings === undefined}
          aria-busy={pending !== null}
        >
          {pending !== null ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : running ? (
            <Square className="h-3 w-3 fill-current" aria-hidden="true" />
          ) : (
            <Play className="h-3 w-3 fill-current" aria-hidden="true" />
          )}
          {buttonLabel}
        </Button>
      </div>

      {error ? (
        <div
          role="alert"
          className="mx-5 mt-3 flex shrink-0 items-start gap-2.5 rounded-md border border-destructive/30 bg-destructive/[0.06] px-3 py-2.5 text-[13px]"
        >
          <TriangleAlert
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive-text"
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
            className="-mr-1 -mt-1 h-6 w-6 shrink-0"
            aria-label="关闭错误提示"
            onClick={clearError}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ) : null}

      <div className="grid min-h-0 flex-1 md:grid-cols-[236px_minmax(0,1fr)]">
        <aside className="flex min-h-0 flex-col gap-6 overflow-y-auto border-r border-border bg-[var(--sidebar)] p-4">
          <LevelMeter level={level} active={running} />
          <SessionStats
            segmentCount={segmentCount}
            averageLatency={averageLatency}
            elapsedSec={elapsedSec}
            running={running}
          />
        </aside>

        <section className="flex min-h-0 min-w-0 flex-col bg-[var(--app-bg)]">
          <SubtitleFeed subtitles={subtitles} running={running} />
        </section>
      </div>
    </div>
  );
}
