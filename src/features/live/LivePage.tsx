import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { listAudioDevices } from "@/lib/api/session";
import { getSettings, saveSettings } from "@/lib/api/settings";
import type { AudioSettings, AudioSourceKind, Settings } from "@/types";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { SessionDeck } from "./SessionDeck";
import { SubtitleFeed } from "./SubtitleFeed";
import { usePipeline } from "./usePipeline";

export interface LivePageProps {
  /** 空闲预检发现问题时点击「去检查设置」的回调；未提供时不显示该按钮。 */
  onOpenSettings?: () => void;
}

export function LivePage({ onOpenSettings }: LivePageProps = {}) {
  const queryClient = useQueryClient();
  const {
    state,
    subtitles,
    interims,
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
  const readinessQuery = useQuery({
    queryKey: ["engine-readiness", settings],
    queryFn: engineReadiness,
    enabled: settings !== undefined && !running,
  });
  const readinessIssues = !running && settings ? (readinessQuery.data?.issues ?? []) : [];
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
        description="捕获系统声音或麦克风，实时生成双语字幕；识别与翻译结果同步写入历史记录。"
      />

      <div className="flex min-h-0 flex-1 flex-col gap-4 px-6 pb-5">
        <SessionDeck
          state={state}
          hasError={hasError}
          running={running}
          level={level}
          segmentCount={segmentCount}
          averageLatency={averageLatency}
          elapsedSec={elapsedSec}
          settings={settings}
          audio={settings?.audio}
          devices={devicesQuery.data ?? []}
          devicesLoading={devicesQuery.isLoading}
          settingsError={settingsQuery.isError}
          controlsDisabled={controlsDisabled}
          disabledHint={disabledHint}
          pending={pending}
          buttonLabel={buttonLabel}
          onSourceChange={handleSourceChange}
          onDeviceChange={handleDeviceChange}
          onToggle={() => void handleToggle()}
        />

        {readinessIssues.length > 0 ? (
          <div
            data-testid="readiness-issues"
            className="flex shrink-0 items-start gap-3 rounded-xl border border-warning/25 bg-warning/[0.07] px-4 py-3"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning/12 text-warning-text">
              <TriangleAlert className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-warning-text">开始前请先修复以下配置</p>
              <ul className="mt-1 space-y-0.5 text-xs leading-relaxed text-ink-muted">
                {readinessIssues.map((issue) => (
                  <li key={issue} className="break-words">
                    {issue}
                  </li>
                ))}
              </ul>
            </div>
            {onOpenSettings ? (
              <Button variant="outline" size="sm" className="shrink-0" onClick={onOpenSettings}>
                去检查设置
              </Button>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="flex shrink-0 items-start gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-4 py-3"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-destructive/12 text-destructive-text">
              <TriangleAlert className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-destructive-text">
                {error.phase ? `${error.phase}阶段出错` : "管线出错"}
              </p>
              <p className="mt-0.5 break-words text-xs leading-relaxed text-ink-muted">
                {error.message}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              className="-mr-1 -mt-1 shrink-0"
              aria-label="关闭错误提示"
              onClick={clearError}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        ) : null}

        <SubtitleFeed subtitles={subtitles} interims={interims} running={running} />
      </div>
    </div>
  );
}
