import { useEffect, useRef, useState, type ReactNode, type UIEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowDown, AudioLines, Captions, History, LoaderCircle, Pause, Play, Square, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { listAudioDevices } from "@/lib/api/session";
import { getSettings } from "@/lib/api/settings";
import { copyToClipboard, formatSegmentForCopy } from "@/lib/clipboard";
import { formatClock, formatElapsed } from "@/lib/format";
import { AUDIO_SOURCE_OPTIONS, PHASE_ICONS } from "@/lib/icons";
import type { SettingsSectionId } from "@/lib/navigation";
import { ACTIVE_PHASES, PHASE_META } from "@/lib/pipeline-status";
import { ASR_LABELS, TRANSLATION_LABELS } from "@/lib/providers";
import { cn } from "@/lib/utils";
import { usePatchSettings } from "@/features/settings/useSettings";
import type { AudioDeviceInfo, AudioSettings, AudioSourceKind, EngineReadiness, InterimSubtitle, PipelineState, Settings, SubtitleSegment } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TranscriptItem } from "@/components/transcript/TranscriptItem";
import { MAX_SUBTITLES, usePipeline } from "./usePipeline";
export interface LivePageProps { onOpenSettings?: (section?: SettingsSectionId) => void; onOpenHistory?: () => void }
type PipelinePending = "start" | "stop" | "pause" | "resume" | null;
/** 错误阶段对应的设置分区：识别 → 语音识别，翻译 → 翻译服务，其余打开设置默认页。 */
function errorSettingsSection(phase: string): SettingsSectionId | undefined {
  return phase === "识别" ? "asr" : phase === "翻译" ? "translation" : undefined;
}
/** 根据就绪检查结果定位需要检查的设置分区。 */
function readinessSettingsSection(readiness: EngineReadiness | undefined): SettingsSectionId | undefined {
  if (!readiness) return undefined;
  if (!readiness.asr.ready) return "asr";
  if (!readiness.translation.ready) return "translation";
  const issueText = readiness.issues.join("\n");
  if (issueText.includes("翻译")) return "translation";
  return /语音识别|识别|Whisper|模型|麦克风|音频/.test(issueText) ? "asr" : undefined;
}
/** 会话统计三宫格：大号等宽数字，单位弱化。 */
function SessionStats({ segmentCount, averageLatency, elapsedSec, className }: { segmentCount: number; averageLatency: number | null; elapsedSec: number; className?: string }) {
  const stats: Array<{ id: string; label: string; value: ReactNode }> = [
    { id: "stat-segments", label: "字幕段数", value: segmentCount },
    { id: "stat-latency", label: "平均延迟", value: averageLatency === null ? <span className="text-ink-faint">—</span> : <>{averageLatency}{" "}<span className="text-[10.5px] font-medium text-ink-faint">ms</span></> },
    { id: "stat-duration", label: "会话时长", value: formatElapsed(elapsedSec) },
  ];
  return <dl className={cn("grid grid-cols-3 gap-2", className)}>{stats.map((stat) => <div key={stat.id} data-testid={stat.id} className="min-w-0 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_80%,transparent)] px-3 py-2.5"><dt className="text-[11px] font-medium text-ink-faint">{stat.label}</dt><dd className="mt-1 whitespace-nowrap font-mono text-[20px] font-semibold leading-6 tracking-tight text-ink">{stat.value}</dd></div>)}</dl>;
}
/** 输入电平：32 根波形条随 RMS 起伏，运行时右侧高电平转为琥珀色。 */
function LevelMeter({ level, active = false, threshold, className }: { level: number; active?: boolean; threshold?: number; className?: string }) {
  const safeLevel = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  const percent = Math.round(safeLevel * 100);
  const thresholdPercent = threshold !== undefined && Number.isFinite(threshold) ? Math.min(100, Math.sqrt(Math.min(1, Math.max(0, threshold))) * 100) : null;
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-medium text-ink-muted"><Activity className="h-3.5 w-3.5 text-ink-faint" aria-hidden="true" />输入电平</span>
        <span className="flex items-center gap-2">{thresholdPercent !== null ? <span title={`语音检测阈值 ${thresholdPercent.toFixed(2)}%`} className="flex items-center gap-1 text-[10.5px] tabular-nums text-ink-faint"><span aria-hidden="true" className="inline-block h-0 w-3 border-t border-dashed border-warning/80" />{`语音检测阈值 ${Math.round(thresholdPercent)}%`}</span> : null}<span className="font-mono text-[11px] tabular-nums text-ink-faint">{`当前 ${percent}%`}</span></span>
      </div>
      <div role="meter" aria-label="音频电平" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${percent}%`} className="relative flex h-10 items-center gap-[3px] overflow-hidden rounded-lg border border-line bg-[var(--surface-2)] px-3">
        {thresholdPercent !== null ? <span data-testid="vad-threshold-line" role="img" aria-label="语音检测阈值" title={`语音检测阈值 ${thresholdPercent.toFixed(2)}%`} className="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-warning/80" style={{ bottom: `${thresholdPercent}%` }} /> : null}
        {Array.from({ length: 32 }, (_, index) => {
          const position = (index + 1) / 32;
          const shape = 0.28 + 0.72 * Math.abs(Math.sin(position * 13.5) * Math.cos(position * 5.6));
          const height = active ? Math.max(3, Math.round(Math.sqrt(safeLevel) * shape * 32) + 3) : 4;
          const hot = active && position > 0.82 && height > 20;
          return <span key={index} aria-hidden="true" className={cn("flex-1 rounded-full transition-[height,background-color] duration-150 ease-out", !active ? "bg-[var(--border-strong)]" : hot ? "bg-warning/85" : "bg-primary/80")} style={{ height: `${height}px` }} />;
        })}
      </div>
    </div>
  );
}
/** 音频来源分段开关 + 输入设备下拉 + 运行中提示。 */
function SourceControl({ audio, devices, devicesLoading, disabled, disabledHint, settingsError = false, onSourceChange, onDeviceChange, className }: { audio?: AudioSettings; devices: AudioDeviceInfo[]; devicesLoading: boolean; disabled: boolean; disabledHint?: string; settingsError?: boolean; onSourceChange: (source: AudioSourceKind) => void; onDeviceChange: (deviceId: string) => void; className?: string }) {
  const configuredDevice = audio?.deviceId ? (devices.find((device) => device.id === audio.deviceId) ?? null) : null;
  const missingConfiguredDevice = Boolean(audio?.deviceId) && configuredDevice === null && !devicesLoading && devices.length > 0;
  const selectedDevice = missingConfiguredDevice ? null : (configuredDevice ?? devices.find((device) => device.isDefault) ?? devices[0] ?? null);
  const selectedId = selectedDevice?.id ?? "";
  const placeholder = !audio ? (settingsError ? "设置加载失败" : "加载设置…") : devicesLoading ? "正在加载设备…" : missingConfiguredDevice ? "原设备不可用，请重新选择" : devices.length === 0 ? "未检测到可用设备" : "选择设备";
  const selectDisabled = disabled || !audio || devicesLoading || devices.length === 0;
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2", className)}>
      <div role="group" aria-label="音频来源" className="segmented shrink-0">{AUDIO_SOURCE_OPTIONS.map(({ value, label, icon: Icon }) => <button key={value} type="button" aria-pressed={audio?.source === value} disabled={disabled || !audio} onClick={() => onSourceChange(value)} className="segmented-item"><Icon className="h-3.5 w-3.5" aria-hidden="true" />{label}</button>)}</div>
      <Select value={selectedId} disabled={selectDisabled} onValueChange={(value) => { if (audio && value && value !== selectedId) onDeviceChange(value); }}>
        <SelectTrigger aria-label="输入设备" className="min-w-[200px] max-w-[340px] flex-1"><SelectValue placeholder={placeholder}>{selectedDevice?.name}</SelectValue></SelectTrigger>
        <SelectContent>{devices.map((device) => <SelectItem key={device.id} value={device.id}>{device.name}{device.isDefault ? "（默认）" : ""}</SelectItem>)}</SelectContent>
      </Select>
      {disabledHint ? <span className="truncate text-[11px] text-ink-faint">{disabledHint}</span> : null}
    </div>
  );
}
/** 识别完成、翻译返回前的临时字幕行：原文 + 脉动的「翻译中…」占位。 */
function InterimItem({ interim }: { interim: InterimSubtitle }) {
  return (
    <li data-testid={`interim-line-${interim.interimId}`} className="grid grid-cols-[54px_minmax(0,1fr)] gap-4 px-5 py-4 transition-colors sm:grid-cols-[62px_minmax(0,1fr)]">
      <div className="flex flex-col gap-1 pt-0.5 font-mono text-[11px] leading-4 tabular-nums text-ink-faint"><span>{formatClock(interim.tsMs)}</span></div>
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">{interim.detectedLang ? <span className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] leading-4 text-ink-muted">{interim.detectedLang.toUpperCase()}</span> : null}<span className="motion-safe:animate-pulse rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] leading-4 text-primary">翻译中…</span></div>
        <p className="text-[13px] leading-relaxed text-ink-muted">{interim.original}</p>
      </div>
    </li>
  );
}
function EmptyFeed({ running }: { running: boolean }) {
  return (
    <div className="relative flex h-full min-h-[220px] flex-col items-center justify-center gap-4 px-6 text-center">
      <div aria-hidden="true" className="grid-noise pointer-events-none absolute inset-0 opacity-50" />
      <div className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-line-strong bg-[var(--surface-2)] shadow-panel">{running ? <span aria-hidden="true" className="absolute inset-0 rounded-2xl border border-primary/40 motion-safe:animate-tide-ring" /> : null}<AudioLines className={cn("h-6 w-6", running ? "text-primary" : "text-ink-faint")} aria-hidden="true" /></div>
      <div className="relative"><p className="text-sm font-semibold text-ink">等待音频</p><p className="mx-auto mt-1.5 max-w-[360px] text-balance text-xs leading-relaxed text-ink-muted">{running ? "正在聆听，检测到语音后会自动生成双语字幕。" : "选择音频来源并点击「开始翻译」，识别与译文会实时出现在这里。"}</p></div>
    </div>
  );
}
function SubtitleFeed({ subtitles, interims, running, segmentCount, onRetry, retryingIds, onCopy, onOpenHistory, className }: { subtitles: SubtitleSegment[]; interims: InterimSubtitle[]; running: boolean; segmentCount?: number; onRetry?: (segmentId: number) => void; retryingIds?: ReadonlySet<number>; onCopy?: (segment: SubtitleSegment) => void; onOpenHistory?: () => void; className?: string }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [stickToBottom, setStickToBottom] = useState(true);
  const isEmpty = subtitles.length === 0 && interims.length === 0;
  useEffect(() => { if (isEmpty) setStickToBottom(true); }, [isEmpty]);
  useEffect(() => {
    if (!stickToBottom) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [subtitles, interims, stickToBottom]);
  const handleScroll = (event: UIEvent<HTMLDivElement>) => setStickToBottom(event.currentTarget.scrollHeight - event.currentTarget.scrollTop - event.currentTarget.clientHeight < 24);
  const handleJumpToLatest = () => {
    setStickToBottom(true);
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  };
  return (
    <section className={cn("panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", className)}>
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line px-4"><div className="flex items-center gap-2.5"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent-soft text-primary"><Captions className="h-3.5 w-3.5" aria-hidden="true" /></span><h2 className="text-[13px] font-semibold text-ink">实时字幕</h2><span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-faint">{subtitles.length} 条</span></div></header>
      {segmentCount !== undefined && segmentCount > subtitles.length ? <div data-testid="truncation-notice" className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-[var(--surface-2)] px-4 py-2 text-[11.5px] text-ink-muted"><span>仅显示最近 {MAX_SUBTITLES} 条字幕，完整记录已保存到历史记录</span>{onOpenHistory ? <Button variant="outline" size="sm" className="shrink-0" onClick={onOpenHistory}>查看历史记录</Button> : null}</div> : null}
      <div className="relative min-h-0 flex-1">
        <div ref={scrollRef} role="log" aria-label="字幕流" aria-live="polite" aria-relevant="additions" onScroll={handleScroll} className="h-full overflow-y-auto">
          {isEmpty ? <EmptyFeed running={running} /> : <ul className="divide-y divide-line">{subtitles.map((segment, index) => <TranscriptItem key={`${segment.sessionId}-${segment.id}`} segment={segment} showLang={index === 0 || segment.detectedLang !== subtitles[index - 1]?.detectedLang} onCopy={onCopy ? () => onCopy(segment) : undefined} onRetry={onRetry ? () => onRetry(segment.id) : undefined} retrying={retryingIds?.has(segment.id) ?? false} />)}{interims.map((interim) => <InterimItem key={`interim-${interim.sessionId}-${interim.interimId}`} interim={interim} />)}</ul>}
        </div>
        {!stickToBottom && !isEmpty ? <button type="button" aria-label="回到最新" onClick={handleJumpToLatest} className="absolute bottom-4 right-5 z-10 inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-[var(--surface-1)] px-3 py-1.5 text-[11.5px] font-medium text-ink shadow-panel transition-colors hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />回到最新</button> : null}
      </div>
    </section>
  );
}
/** 实时页核心控制台：相位环、引擎链路、音频输入、主操作与会话统计。 */
function SessionDeck({ state, hasError, running, level, segmentCount, averageLatency, elapsedSec, settings, devices, devicesLoading, settingsError, controlsDisabled, disabledHint, pending, buttonLabel, onSourceChange, onDeviceChange, onToggle, onPause, onResume, audio }: { state: PipelineState; hasError: boolean; running: boolean; level: number; segmentCount: number; averageLatency: number | null; elapsedSec: number; settings?: Settings; devices: AudioDeviceInfo[]; devicesLoading: boolean; settingsError: boolean; controlsDisabled: boolean; disabledHint?: string; pending: PipelinePending; buttonLabel: string; onSourceChange: (source: AudioSourceKind) => void; onDeviceChange: (deviceId: string) => void; onToggle: () => void; onPause: () => void; onResume: () => void; audio?: AudioSettings }) {
  const meta = PHASE_META[state.phase];
  const PhaseIcon = PHASE_ICONS[state.phase];
  const active = running && ACTIVE_PHASES[state.phase];
  const paused = running && state.phase === "paused";
  const controlsLocked = pending !== null || settings === undefined;
  const chain = settings ? `${ASR_LABELS[settings.asr.provider]} → ${TRANSLATION_LABELS[settings.translation.provider]}` : "正在读取引擎配置…";
  return (
    <section aria-label="会话控制" className="panel relative shrink-0 overflow-hidden p-4 md:p-5">
      <div aria-hidden="true" className={cn("pointer-events-none absolute -left-20 -top-28 h-64 w-64 rounded-full bg-[var(--accent-soft-strong)] blur-3xl transition-opacity duration-500", running ? "opacity-100" : "opacity-0")} />
      <div className="relative flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="relative flex h-11 w-11 shrink-0 items-center justify-center">{active ? <span aria-hidden="true" className="absolute inset-0 rounded-full border border-primary/50 motion-safe:animate-tide-ring" /> : null}<span className="relative flex h-11 w-11 items-center justify-center rounded-full border border-line-strong bg-[var(--surface-2)]"><PhaseIcon className={cn("h-5 w-5", running ? "text-primary" : "text-ink-faint")} aria-hidden="true" /></span><span aria-hidden="true" className={cn("absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-[var(--surface-1)]", meta.dot)} /></span>
            <div className="min-w-0"><span role="status" aria-live="polite" className="flex items-center gap-2 text-[15px] font-semibold leading-5 text-ink">{meta.label}{hasError && state.phase !== "error" ? <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-destructive" /> : null}</span><p className="mt-0.5 truncate text-[11.5px] text-ink-muted">{chain}</p></div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {running ? <Button size="lg" className="min-w-[108px] rounded-full" variant="outline" onClick={paused ? onResume : onPause} disabled={controlsLocked} aria-busy={pending === "pause" || pending === "resume"}>{pending === "pause" || pending === "resume" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : paused ? <Play className="h-3 w-3 fill-current" aria-hidden="true" /> : <Pause className="h-3 w-3 fill-current" aria-hidden="true" />}{paused ? "继续翻译" : "暂停"}</Button> : null}
            <Button size="lg" className={cn("min-w-[118px] shrink-0 rounded-full", running && "hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive-text")} variant={running ? "outline" : "default"} onClick={onToggle} disabled={controlsLocked} aria-busy={pending === "start" || pending === "stop"}>{pending === "start" || pending === "stop" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : running ? <Square className="h-3 w-3 fill-current" aria-hidden="true" /> : <Play className="h-3 w-3 fill-current" aria-hidden="true" />}{buttonLabel}</Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2"><span className="mr-1 text-[11px] font-medium text-ink-faint">音频输入</span><SourceControl audio={audio} devices={devices} devicesLoading={devicesLoading} disabled={controlsDisabled} disabledHint={disabledHint} settingsError={settingsError} onSourceChange={onSourceChange} onDeviceChange={onDeviceChange} /></div>
        <div className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-end"><SessionStats segmentCount={segmentCount} averageLatency={averageLatency} elapsedSec={elapsedSec} className="w-full sm:w-[310px] sm:shrink-0" /><LevelMeter level={level} active={running} threshold={audio?.threshold} className="min-w-0 flex-1" /></div>
      </div>
    </section>
  );
}
export function LivePage({ onOpenSettings, onOpenHistory }: LivePageProps = {}) {
  const { state, subtitles, interims, level, error, segmentCount, averageLatency, elapsedSec, summary, start, stop, pause, resume, retrySegment, clearError, dismissSummary } = usePipeline();
  const patchSettings = usePatchSettings();
  const [pending, setPending] = useState<PipelinePending>(null);
  const [saving, setSaving] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<Partial<AudioSettings> | null>(null);
  const [retryingIds, setRetryingIds] = useState<ReadonlySet<number>>(() => new Set());
  const settingsQuery = useQuery({ queryKey: ["settings"], queryFn: getSettings });
  const settings = settingsQuery.data;
  const source = settings?.audio.source;
  const devicesQuery = useQuery({ queryKey: ["audio-devices", source], queryFn: () => listAudioDevices(source ?? "loopback"), enabled: source !== undefined });
  const running = state.running;
  const readinessQuery = useQuery({ queryKey: ["engine-readiness"], queryFn: () => engineReadiness(), enabled: settings !== undefined && !running });
  const readinessIssues = !running && settings ? (readinessQuery.data?.issues ?? []) : [];
  const hasError = error !== null || state.error !== null;
  const controlsDisabled = saving || pending !== null || !settings;
  const disabledHint = saving ? "正在保存设置…" : pending !== null ? "正在切换会话状态…" : undefined;
  const applyAudioPatch = (patch: Partial<AudioSettings>, unchanged: boolean) => {
    if (!settings || unchanged || saving || pending !== null) return;
    if (running) return setPendingSwitch(patch);
    setSaving(true);
    void patchSettings({ audio: patch }).finally(() => setSaving(false));
  };
  const handleSourceChange = (nextSource: AudioSourceKind) => applyAudioPatch({ source: nextSource, deviceId: null }, settings?.audio.source === nextSource);
  const handleDeviceChange = (deviceId: string) => applyAudioPatch({ deviceId }, settings?.audio.deviceId === deviceId);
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
      toast.error(`${stage === "stop" ? "停止当前会话失败" : "启动新会话失败"}：${toErrorMessage(err)}`);
    } finally { setPending(null); }
  };
  const run = async (kind: Exclude<PipelinePending, null>, action: () => Promise<void>, failLabel: string) => {
    if (pending) return;
    setPending(kind);
    try { await action(); } catch (err) { toast.error(`${failLabel}：${toErrorMessage(err)}`); } finally { setPending(null); }
  };
  const handleRetry = async (segmentId: number) => {
    if (retryingIds.has(segmentId)) return;
    setRetryingIds((prev) => new Set(prev).add(segmentId));
    try { await retrySegment(segmentId); } catch (err) { toast.error(`重试翻译失败：${toErrorMessage(err)}`); } finally { setRetryingIds((prev) => { const next = new Set(prev); next.delete(segmentId); return next; }); }
  };
  const errorIsAudio = error?.phase === "音频";
  const errorTitle = error ? ({ 音频: "音频采集出错", 识别: "语音识别出错", 翻译: "翻译出错", 存储: "保存记录失败" }[error.phase] ?? "处理出错") : "";
  const readinessSection = readinessSettingsSection(readinessQuery.data);
  const buttonLabel = pending === "start" ? "正在启动…" : pending === "stop" ? "正在停止…" : running ? "停止翻译" : "开始翻译";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 px-6 pb-5 pt-4">
        <SessionDeck state={state} hasError={hasError} running={running} level={level} segmentCount={segmentCount} averageLatency={averageLatency} elapsedSec={elapsedSec} settings={settings} audio={settings?.audio} devices={devicesQuery.data ?? []} devicesLoading={devicesQuery.isLoading} settingsError={settingsQuery.isError} controlsDisabled={controlsDisabled} disabledHint={disabledHint} pending={pending} buttonLabel={buttonLabel} onSourceChange={handleSourceChange} onDeviceChange={handleDeviceChange} onToggle={() => void run(running ? "stop" : "start", running ? stop : start, running ? "停止翻译失败" : "启动翻译失败")} onPause={() => void run("pause", pause, "暂停翻译失败")} onResume={() => void run("resume", resume, "继续翻译失败")} />
        {readinessIssues.length > 0 ? (
          <div data-testid="readiness-issues" className="flex shrink-0 items-start gap-3 rounded-xl border border-warning/25 bg-warning/[0.07] px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning/12 text-warning-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1"><p className="text-[13px] font-medium text-warning-text">开始前请先修复以下配置</p><ul className="mt-1 space-y-0.5 text-xs leading-relaxed text-ink-muted">{readinessIssues.map((issue) => <li key={issue} className="break-words">{issue}</li>)}</ul></div>
            {onOpenSettings ? <Button variant="outline" size="sm" className="shrink-0" onClick={() => onOpenSettings(readinessSection)}>去检查设置</Button> : null}
          </div>
        ) : null}
        {error ? (
          <div role="alert" className="flex shrink-0 items-start gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-destructive/12 text-destructive-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1"><p className="text-[13px] font-medium text-destructive-text">{errorTitle}</p><p className="mt-0.5 break-words text-xs leading-relaxed text-ink-muted">{error.message}</p></div>
            {errorIsAudio ? <Button variant="outline" size="sm" className="shrink-0" disabled={pending !== null} onClick={() => void run("start", start, "启动翻译失败")}>重新开始</Button> : onOpenSettings ? <Button variant="outline" size="sm" className="shrink-0" onClick={() => onOpenSettings(errorSettingsSection(error.phase))}>检查设置</Button> : null}
            <Button variant="ghost" size="icon-sm" className="-mr-1 -mt-1 shrink-0" aria-label="关闭错误提示" onClick={clearError}><X aria-hidden="true" /></Button>
          </div>
        ) : null}
        {summary ? (
          <div data-testid="session-summary" className="flex shrink-0 flex-wrap items-center gap-3 rounded-xl border border-line bg-[var(--surface-2)] px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-primary"><History className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1"><p className="text-[13px] font-medium text-ink">会话已结束</p><p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{`共 ${summary.segmentCount} 段字幕 · 平均延迟 ${summary.averageLatency === null ? "—" : `${summary.averageLatency} ms`} · 时长 ${formatElapsed(summary.elapsedSec)} · 失败 ${summary.failedCount} 段`}</p></div>
            <div className="flex shrink-0 items-center gap-2">{onOpenHistory ? <Button variant="outline" size="sm" onClick={onOpenHistory}>查看历史记录</Button> : null}<Button variant="ghost" size="sm" onClick={dismissSummary}>关闭</Button></div>
          </div>
        ) : null}
        <SubtitleFeed subtitles={subtitles} interims={interims} running={running} segmentCount={segmentCount} onRetry={(segmentId) => void handleRetry(segmentId)} retryingIds={retryingIds} onCopy={(segment) => void copyToClipboard(formatSegmentForCopy(segment))} onOpenHistory={onOpenHistory} />
      </div>
      <Dialog open={pendingSwitch !== null} onOpenChange={(open) => { if (!open && pending === null) setPendingSwitch(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>切换音频来源</DialogTitle><DialogDescription>切换音频来源会结束当前的翻译会话，并使用新的音频设置立即开始一个新的会话。</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingSwitch(null)} disabled={pending !== null}>取消</Button>
            <Button onClick={() => void handleConfirmSwitch()} disabled={pending !== null} aria-busy={pending !== null}>{pending !== null ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}确认切换</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
