import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { History, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { listAudioDevices } from "@/lib/api/session";
import { getSettings } from "@/lib/api/settings";
import { copyToClipboard, formatSegmentForCopy } from "@/lib/clipboard";
import { formatElapsed } from "@/lib/format";
import type { SettingsSectionId } from "@/lib/navigation";
import { usePatchSettings } from "@/features/settings/useSettings";
import type {
  AudioSettings,
  AudioSourceKind,
  EngineReadiness,
  SubtitleSegment,
} from "@/types";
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
  /** 预检问题或错误横幅中点击「去检查设置 / 检查设置」的回调；未提供时不显示对应按钮。 */
  onOpenSettings?: (section?: SettingsSectionId) => void;
  /** 会话结束汇总或截断提示中点击「查看历史记录」的回调；未提供时不显示对应按钮。 */
  onOpenHistory?: () => void;
}

/** 错误阶段对应的设置分区：识别 → 语音识别，翻译 → 翻译服务，其余打开设置默认页。 */
function errorSettingsSection(phase: string): SettingsSectionId | undefined {
  if (phase === "识别") return "asr";
  if (phase === "翻译") return "translation";
  return undefined;
}

/** 根据就绪检查结果定位需要检查的设置分区。 */
function readinessSettingsSection(readiness: EngineReadiness | undefined): SettingsSectionId | undefined {
  if (!readiness) return undefined;
  if (!readiness.asr.ready) return "asr";
  if (!readiness.translation.ready) return "translation";
  const issueText = readiness.issues.join("\n");
  if (issueText.includes("翻译")) return "translation";
  if (/语音识别|识别|Whisper|模型|麦克风|音频/.test(issueText)) return "asr";
  return undefined;
}

export function LivePage({ onOpenSettings, onOpenHistory }: LivePageProps = {}) {
  const {
    state,
    subtitles,
    interims,
    level,
    error,
    segmentCount,
    averageLatency,
    elapsedSec,
    summary,
    start,
    stop,
    pause,
    resume,
    retrySegment,
    clearError,
    dismissSummary,
  } = usePipeline();
  const patchSettings = usePatchSettings();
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
    queryKey: ["engine-readiness"],
    queryFn: () => engineReadiness(),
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
    setSaving(true);
    try {
      await patchSettings({ audio: patch });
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
    let stage: "stop" | "start" = "stop";
    try {
      setPending("stop");
      await stop();
      const saved = await patchSettings({ audio: patch });
      if (!saved) return;
      stage = "start";
      setPending("start");
      await start();
      setPendingSwitch(null);
    } catch (err) {
      const label = stage === "stop" ? "停止当前会话失败" : "启动新会话失败";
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

  const handleRestart = async () => {
    if (pending) return;
    setPending("start");
    try {
      await start();
    } catch (err) {
      toast.error(`启动翻译失败：${toErrorMessage(err)}`);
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

  const handleCopy = (segment: SubtitleSegment) => {
    void copyToClipboard(formatSegmentForCopy(segment));
  };

  const errorIsAudio = error?.phase === "音频";
  const readinessSection = readinessSettingsSection(readinessQuery.data);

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
      <div className="flex min-h-0 flex-1 flex-col gap-4 px-6 pb-5 pt-4">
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
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => onOpenSettings(readinessSection)}
              >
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
            {errorIsAudio ? (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={pending !== null}
                onClick={() => void handleRestart()}
              >
                重新开始
              </Button>
            ) : onOpenSettings ? (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => onOpenSettings(errorSettingsSection(error.phase))}
              >
                检查设置
              </Button>
            ) : null}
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

        {summary ? (
          <div
            data-testid="session-summary"
            className="flex shrink-0 flex-wrap items-center gap-3 rounded-xl border border-line bg-[var(--surface-2)] px-4 py-3"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-primary">
              <History className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-ink">会话已结束</p>
              <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">
                {`共 ${summary.segmentCount} 段字幕 · 平均延迟 ${
                  summary.averageLatency === null ? "—" : `${summary.averageLatency} ms`
                } · 时长 ${formatElapsed(summary.elapsedSec)} · 失败 ${summary.failedCount} 段`}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {onOpenHistory ? (
                <Button variant="outline" size="sm" onClick={onOpenHistory}>
                  查看历史记录
                </Button>
              ) : null}
              <Button variant="ghost" size="sm" onClick={dismissSummary}>
                关闭
              </Button>
            </div>
          </div>
        ) : null}

        <SubtitleFeed
          subtitles={subtitles}
          interims={interims}
          running={running}
          segmentCount={segmentCount}
          onRetry={(segmentId) => void handleRetry(segmentId)}
          retryingIds={retryingIds}
          onCopy={handleCopy}
          onOpenHistory={onOpenHistory}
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
