import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { listAudioDevices } from "@/lib/api/session";
import { getSettings, saveSettings } from "@/lib/api/settings";
import type { AudioSettings, AudioSourceKind, Settings } from "@/types";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SessionDeck, type PipelinePending } from "./SessionDeck";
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
    pause,
    resume,
    retrySegment,
    clearError,
  } = usePipeline();
  const [pending, setPending] = useState<PipelinePending>(null);
  const [saving, setSaving] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<Partial<AudioSettings> | null>(null);
  const [retryingIds, setRetryingIds] = useState<ReadonlySet<number>>(() => new Set());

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
  const controlsDisabled = saving || pending !== null || !settings;
  const disabledHint = saving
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
    if (!settings || settings.audio.source === nextSource || saving || pending !== null) return;
    const patch: Partial<AudioSettings> = { source: nextSource, deviceId: null };
    if (running) {
      setPendingSwitch(patch);
      return;
    }
    void persistAudio(patch);
  };

  const handleDeviceChange = (deviceId: string) => {
    if (!settings || settings.audio.deviceId === deviceId || saving || pending !== null) return;
    const patch: Partial<AudioSettings> = { deviceId };
    if (running) {
      setPendingSwitch(patch);
      return;
    }
    void persistAudio(patch);
  };

  const handleConfirmSwitch = async () => {
    if (!pendingSwitch || !settings || pending !== null || saving) return;
    const patch = pendingSwitch;
    let stage: "stop" | "save" | "start" = "stop";
    try {
      setPending("stop");
      await stop();
      stage = "save";
      const next: Settings = { ...settings, audio: { ...settings.audio, ...patch } };
      const saved = await saveSettings(next);
      queryClient.setQueryData(["settings"], saved);
      stage = "start";
      setPending("start");
      await start();
      setPendingSwitch(null);
    } catch (err) {
      const label =
        stage === "stop"
          ? "停止当前会话失败"
          : stage === "save"
            ? "保存设置失败"
            : "启动新会话失败";
      toast.error(`${label}：${toErrorMessage(err)}`);
    } finally {
      setPending(null);
    }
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

  const handlePause = async () => {
    if (pending) return;
    setPending("pause");
    try {
      await pause();
    } catch (err) {
      toast.error(`暂停翻译失败：${toErrorMessage(err)}`);
    } finally {
      setPending(null);
    }
  };

  const handleResume = async () => {
    if (pending) return;
    setPending("resume");
    try {
      await resume();
    } catch (err) {
      toast.error(`继续翻译失败：${toErrorMessage(err)}`);
    } finally {
      setPending(null);
    }
  };

  const handleRetry = async (segmentId: number) => {
    if (retryingIds.has(segmentId)) return;
    setRetryingIds((prev) => {
      const next = new Set(prev);
      next.add(segmentId);
      return next;
    });
    try {
      await retrySegment(segmentId);
    } catch (err) {
      toast.error(`重试翻译失败：${toErrorMessage(err)}`);
    } finally {
      setRetryingIds((prev) => {
        const next = new Set(prev);
        next.delete(segmentId);
        return next;
      });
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
          onPause={() => void handlePause()}
          onResume={() => void handleResume()}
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

        <SubtitleFeed
          subtitles={subtitles}
          interims={interims}
          running={running}
          onRetry={(segmentId) => void handleRetry(segmentId)}
          retryingIds={retryingIds}
        />
      </div>

      <Dialog
        open={pendingSwitch !== null}
        onOpenChange={(open) => {
          if (!open && pending === null) setPendingSwitch(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>切换音频来源</DialogTitle>
            <DialogDescription>
              切换音频来源会结束当前的翻译会话，并使用新的音频设置立即开始一个新的会话。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setPendingSwitch(null)}
              disabled={pending !== null}
            >
              取消
            </Button>
            <Button
              onClick={() => void handleConfirmSwitch()}
              disabled={pending !== null}
              aria-busy={pending !== null}
            >
              {pending !== null ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : null}
              确认切换
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
