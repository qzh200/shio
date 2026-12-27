import { useEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Activity, ArrowDown, AudioLines, Bookmark, Captions, ChevronLeft, ChevronRight, FileAudio, History, Info, LoaderCircle, Lock, Mic, MicOff, MoreHorizontal, Pause, Play, Search, Square, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { applyScenePreset, cancelMediaImport, importMediaFile, listAudioDevices, providerStatus, toggleMicMute } from "@/lib/api/session";
import { runtimeStats } from "@/lib/api/app";
import { onMediaProgress, type UnlistenFn } from "@/lib/api/events";
import { addBookmark, deleteSession, exportSession } from "@/lib/api/history";
import { getSettings } from "@/lib/api/settings";
import { copyToClipboard, formatSegmentForCopy } from "@/lib/clipboard";
import { formatClock, formatElapsed } from "@/lib/format";
import { AUDIO_SOURCE_OPTIONS, PHASE_ICONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { localizeReadiness } from "@/lib/i18n-parts/live-extras";
import type { SettingsSectionId } from "@/lib/navigation";
import { ACTIVE_PHASES, PHASE_META } from "@/lib/pipeline-status";
import { ASR_LABELS, TRANSLATION_LABELS } from "@/lib/providers";
import { cn } from "@/lib/utils";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "@/features/settings/useSettings";
import type { AudioDeviceInfo, AudioSettings, AudioSourceKind, EngineReadiness, InterimSubtitle, MediaImportTask, MediaProgressPayload, PipelineState, ProviderStatus, RuntimeStatsSnapshot, Settings, SubtitleSegment } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AudioProcessMultiSelect } from "@/components/settings/AudioSourceFields";
import { TranscriptItem } from "@/components/transcript/TranscriptItem";
import { MAX_SUBTITLES, usePipeline } from "./usePipeline";
import { activePresetId } from "./presets";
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
  for (const issue of readiness.issues) {
    if (issue.section === "asr" || issue.section === "translation") return issue.section;
  }
  return undefined;
}
/** 会话统计三宫格：大号等宽数字，单位弱化。 */
function SessionStats({ segmentCount, averageLatency, elapsedSec, averageAsrMs = null, averageTranslateMs = null, className }: { segmentCount: number; averageLatency: number | null; elapsedSec: number; averageAsrMs?: number | null; averageTranslateMs?: number | null; className?: string }) {
  const { t } = useI18n();
  const hasBreakdown = averageAsrMs !== null || averageTranslateMs !== null;
  const stats: Array<{ id: string; label: string; value: ReactNode }> = [
    { id: "stat-segments", label: t("字幕段数"), value: segmentCount },
    { id: "stat-latency", label: t("平均延迟"), value: averageLatency === null ? <span className="text-ink-faint">—</span> : <><span>{averageLatency}{" "}<span className="text-[10.5px] font-medium text-ink-faint">ms</span></span>{hasBreakdown ? <span data-testid="latency-breakdown" className="mt-0.5 block font-sans text-[10px] font-normal leading-3 text-ink-faint">{t("识别 {asr} · 翻译 {translate}", { asr: averageAsrMs === null ? "—" : `${averageAsrMs} ms`, translate: averageTranslateMs === null ? "—" : `${averageTranslateMs} ms` })}</span> : null}</> },
    { id: "stat-duration", label: t("会话时长"), value: formatElapsed(elapsedSec) },
  ];
  return <dl className={cn("grid grid-cols-3 gap-2", className)}>{stats.map((stat) => <div key={stat.id} data-testid={stat.id} className="min-w-0 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_80%,transparent)] px-3 py-2.5"><dt className="text-[11px] font-medium text-ink-faint">{stat.label}</dt><dd className="mt-1 whitespace-nowrap font-mono text-[20px] font-semibold leading-6 tracking-tight text-ink">{stat.value}</dd></div>)}</dl>;
}
/** 输入电平：32 根波形条随 RMS 起伏，运行时右侧高电平转为琥珀色。 */
function LevelMeter({ level, active = false, threshold, className }: { level: number; active?: boolean; threshold?: number; className?: string }) {
  const { t } = useI18n();
  const safeLevel = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  const percent = Math.round(safeLevel * 100);
  const thresholdPercent = threshold !== undefined && Number.isFinite(threshold) ? Math.min(100, Math.sqrt(Math.min(1, Math.max(0, threshold))) * 100) : null;
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-medium text-ink-muted"><Activity className="h-3.5 w-3.5 text-ink-faint" aria-hidden="true" />{t("输入电平")}</span>
        <span className="flex items-center gap-2">{thresholdPercent !== null ? <span title={t("语音检测阈值 {percent}%", { percent: thresholdPercent.toFixed(2) })} className="flex items-center gap-1 text-[10.5px] tabular-nums text-ink-faint"><span aria-hidden="true" className="inline-block h-0 w-3 border-t border-dashed border-warning/80" />{t("语音检测阈值 {percent}%", { percent: Math.round(thresholdPercent) })}</span> : null}<span className="font-mono text-[11px] tabular-nums text-ink-faint">{t("当前 {percent}%", { percent })}</span></span>
      </div>
      <div role="meter" aria-label={t("音频电平")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${percent}%`} className="relative flex h-10 items-center gap-[3px] overflow-hidden rounded-lg border border-line bg-[var(--surface-2)] px-3">
        {thresholdPercent !== null ? <span data-testid="vad-threshold-line" role="img" aria-label={t("语音检测阈值")} title={t("语音检测阈值 {percent}%", { percent: thresholdPercent.toFixed(2) })} className="pointer-events-none absolute inset-x-0 z-10 border-t border-dashed border-warning/80" style={{ bottom: `${thresholdPercent}%` }} /> : null}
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
interface DeviceSelectProps {
  label: string; value: string | null; devices: AudioDeviceInfo[]; loading: boolean; disabled: boolean; emptyPlaceholder: string;
  onValueChange: (deviceId: string) => void;
}
function DeviceSelect({ label, value, devices, loading, disabled, emptyPlaceholder, onValueChange }: DeviceSelectProps) {
  const { t } = useI18n();
  const configuredDevice = value ? (devices.find((device) => device.id === value) ?? null) : null;
  const missingConfiguredDevice = Boolean(value) && configuredDevice === null && !loading && devices.length > 0;
  const selectedDevice = missingConfiguredDevice ? null : (configuredDevice ?? devices.find((device) => device.isDefault) ?? devices[0] ?? null);
  const selectedId = selectedDevice?.id ?? "";
  const placeholder = loading ? t("正在加载设备…") : missingConfiguredDevice ? t("原设备不可用，请重新选择") : devices.length === 0 ? emptyPlaceholder : t("选择设备");
  return (
    <Select value={selectedId} disabled={disabled || loading || devices.length === 0} onValueChange={(next) => { if (next && next !== selectedId) onValueChange(next); }}>
      <SelectTrigger aria-label={label} className="min-w-[180px] max-w-[320px] flex-1"><SelectValue placeholder={placeholder}>{selectedDevice?.name}</SelectValue></SelectTrigger>
      <SelectContent>{devices.map((device) => <SelectItem key={device.id} value={device.id}>{device.name}{device.isDefault ? t("（默认）") : ""}</SelectItem>)}</SelectContent>
    </Select>
  );
}
interface SourceControlProps {
  audio?: AudioSettings; loopbackDevices: AudioDeviceInfo[]; loopbackLoading: boolean; micDevices: AudioDeviceInfo[]; micLoading: boolean;
  disabled: boolean; disabledHint?: string; settingsError?: boolean;
  onSourceChange: (source: AudioSourceKind) => void; onDeviceChange: (deviceId: string) => void; onMicDeviceChange: (deviceId: string) => void;
  onProcessChange: (processNames: string[]) => void; onExcludeProcessChange: (processNames: string[]) => void; className?: string;
}
/** 音频来源分段开关 + 对应设备/应用选择 + 运行中提示。 */
function SourceControl({ audio, loopbackDevices, loopbackLoading, micDevices, micLoading, disabled, disabledHint, settingsError = false, onSourceChange, onDeviceChange, onMicDeviceChange, onProcessChange, onExcludeProcessChange, className }: SourceControlProps) {
  const { t } = useI18n();
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2", className)}>
      <div role="group" aria-label={t("音频来源")} className="segmented shrink-0">{AUDIO_SOURCE_OPTIONS.map(({ value, label, icon: Icon }) => <button key={value} type="button" aria-pressed={audio?.source === value} disabled={disabled || !audio} onClick={() => onSourceChange(value)} className="segmented-item"><Icon className="h-3.5 w-3.5" aria-hidden="true" />{t(label)}</button>)}</div>
      {!audio ? (
        <Select value="" disabled>
          <SelectTrigger aria-label={t("输入设备")} className="min-w-[200px] max-w-[340px] flex-1"><SelectValue placeholder={settingsError ? t("设置加载失败") : t("加载设置…")} /></SelectTrigger>
          <SelectContent />
        </Select>
      ) : audio.source === "mix" ? (
        <>
          <DeviceSelect label={t("系统声音设备")} value={audio.deviceId} devices={loopbackDevices} loading={loopbackLoading} disabled={disabled} emptyPlaceholder={t("未检测到可用设备")} onValueChange={onDeviceChange} />
          <DeviceSelect label={t("麦克风设备")} value={audio.micDeviceId} devices={micDevices} loading={micLoading} disabled={disabled} emptyPlaceholder={t("未检测到可用设备")} onValueChange={onMicDeviceChange} />
        </>
      ) : audio.source === "process" ? (
        <AudioProcessMultiSelect id="live-audio-process" label={t("目标应用")} value={audio.processNames} exclude={audio.excludeProcesses} disabled={disabled} compact onChange={onProcessChange} onExcludeChange={onExcludeProcessChange} />
      ) : (
        <DeviceSelect label={t("输入设备")} value={audio.deviceId} devices={audio.source === "microphone" ? micDevices : loopbackDevices} loading={audio.source === "microphone" ? micLoading : loopbackLoading} disabled={disabled} emptyPlaceholder={t("未检测到可用设备")} onValueChange={onDeviceChange} />
      )}
      {disabledHint ? <span className="truncate text-[11px] text-ink-faint">{disabledHint}</span> : null}
    </div>
  );
}
/** 识别完成、翻译返回前的临时字幕行：原文 + 脉动的「翻译中…」占位。 */
function InterimItem({ interim }: { interim: InterimSubtitle }) {
  const { t } = useI18n();
  return (
    <li data-testid={`interim-line-${interim.interimId}`} className="grid grid-cols-[54px_minmax(0,1fr)] gap-4 px-5 py-4 transition-colors sm:grid-cols-[62px_minmax(0,1fr)]">
      <div className="flex flex-col gap-1 pt-0.5 font-mono text-[11px] leading-4 tabular-nums text-ink-faint"><span>{formatClock(interim.tsMs)}</span></div>
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">{interim.detectedLang ? <span className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] leading-4 text-ink-muted">{interim.detectedLang.toUpperCase()}</span> : null}{interim.translated ? <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[10.5px] leading-4 text-primary">{t("部分译文")}</span> : <span className="motion-safe:animate-pulse rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] leading-4 text-primary">{t("翻译中…")}</span>}</div>
        <p className="text-[13px] leading-relaxed text-ink-muted">{interim.original}</p>
        {interim.translated ? <p data-testid={`interim-translation-${interim.interimId}`} className="text-[13px] leading-relaxed text-ink">{interim.translated}</p> : null}
      </div>
    </li>
  );
}
function EmptyFeed({ running }: { running: boolean }) {
  const { t } = useI18n();
  return (
    <div className="relative flex h-full min-h-[220px] flex-col items-center justify-center gap-4 px-6 text-center">
      <div aria-hidden="true" className="grid-noise pointer-events-none absolute inset-0 opacity-50" />
      <div className="relative flex h-16 w-16 items-center justify-center rounded-2xl border border-line-strong bg-[var(--surface-2)] shadow-panel">{running ? <span aria-hidden="true" className="absolute inset-0 rounded-2xl border border-primary/40 motion-safe:animate-tide-ring" /> : null}<AudioLines className={cn("h-6 w-6", running ? "text-primary" : "text-ink-faint")} aria-hidden="true" /></div>
      <div className="relative"><p className="text-sm font-semibold text-ink">{t("等待音频")}</p><p className="mx-auto mt-1.5 max-w-[360px] text-balance text-xs leading-relaxed text-ink-muted">{running ? t("正在聆听，检测到语音后会自动生成双语字幕。") : t("选择音频来源并点击「开始翻译」，识别与译文会实时出现在这里。")}</p>{running ? <p className="mx-auto mt-2 max-w-[400px] text-balance text-[11.5px] leading-relaxed text-ink-faint">{t("首段识别通常需要几秒；长句可等待分段完成，或改用 Sherpa 流式识别降低延迟。")}</p> : null}</div>
    </div>
  );
}
function SubtitleFeed({ subtitles, interims, running, segmentCount, onRetry, retryingIds, onCopy, onOpenHistory, className }: { subtitles: SubtitleSegment[]; interims: InterimSubtitle[]; running: boolean; segmentCount?: number; onRetry?: (segmentId: number) => void; retryingIds?: ReadonlySet<number>; onCopy?: (segment: SubtitleSegment) => void; onOpenHistory?: () => void; className?: string }) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastSearchNeedleRef = useRef("");
  const [stickToBottom, setStickToBottom] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const isEmpty = subtitles.length === 0 && interims.length === 0;
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLLIElement>({
    count: subtitles.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 84,
    overscan: 6,
  });
  const virtualItems = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const needle = query.trim().toLowerCase();
  const searching = searchOpen && needle.length > 0;
  const matches = useMemo(() => {
    if (!needle) return [];
    const indices: number[] = [];
    subtitles.forEach((segment, index) => {
      const fields = [segment.original, segment.translated ?? "", segment.translatedSecondary ?? "", ...segment.translatedExtra];
      if (fields.some((text) => text.toLowerCase().includes(needle))) indices.push(index);
    });
    return indices;
  }, [subtitles, needle]);
  const closeSearch = () => { setSearchOpen(false); setQuery(""); setMatchIndex(0); };
  const jumpToMatch = (index: number) => {
    if (matches.length === 0) return;
    const next = ((index % matches.length) + matches.length) % matches.length;
    setMatchIndex(next);
    virtualizer.scrollToIndex(matches[next], { align: "center" });
  };
  const currentMatchIndex = matches.length > 0 ? Math.min(matchIndex, matches.length - 1) : 0;
  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setSearchOpen(false);
      setQuery("");
      setMatchIndex(0);
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [searchOpen]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "f") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      event.preventDefault();
      setSearchOpen(true);
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
  useEffect(() => {
    if (!searchOpen || needle === lastSearchNeedleRef.current) return;
    lastSearchNeedleRef.current = needle;
    setMatchIndex(0);
    if (needle && matches.length > 0) virtualizer.scrollToIndex(matches[0], { align: "center" });
  }, [needle, matches, searchOpen, virtualizer]);
  useEffect(() => { if (isEmpty) setStickToBottom(true); }, [isEmpty]);
  useEffect(() => {
    if (!stickToBottom || searching) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [subtitles, interims, stickToBottom, searching, totalSize]);
  const handleScroll = (event: UIEvent<HTMLDivElement>) => setStickToBottom(event.currentTarget.scrollHeight - event.currentTarget.scrollTop - event.currentTarget.clientHeight < 24);
  const handleJumpToLatest = () => {
    setStickToBottom(true);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    if (subtitles.length > 0) virtualizer.scrollToIndex(subtitles.length - 1, { align: "end" });
  };
  return (
    <section className={cn("panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", className)}>
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line px-4">
        <div className="flex items-center gap-2.5"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent-soft text-primary"><Captions className="h-3.5 w-3.5" aria-hidden="true" /></span><h2 className="text-[13px] font-semibold text-ink">{t("实时字幕")}</h2><span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-ink-faint">{t("{count} 条", { count: subtitles.length })}</span></div>
        <Button variant="ghost" size="icon-sm" aria-label={t("搜索字幕")} aria-expanded={searchOpen} aria-pressed={searchOpen} onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}><Search aria-hidden="true" /></Button>
      </header>
      {searchOpen ? (
        <div data-testid="subtitle-search" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-[var(--surface-2)] px-4 py-2">
          <div className="relative min-w-[160px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(event) => { setQuery(event.target.value); setMatchIndex(0); }}
              onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); jumpToMatch(event.shiftKey ? currentMatchIndex - 1 : currentMatchIndex + 1); }
                else if (event.key === "Escape") { event.preventDefault(); closeSearch(); }
              }}
              aria-label={t("搜索关键字")}
              placeholder={t("输入关键字…")}
              className="h-8 w-full rounded-lg border border-line bg-[var(--surface-1)] pl-8 pr-3 text-[12.5px] text-ink placeholder:text-ink-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            />
          </div>
          <span data-testid="subtitle-search-count" className="min-w-[52px] text-center font-mono text-[11.5px] tabular-nums text-ink-muted">{needle ? (matches.length === 0 ? t("无匹配") : `${currentMatchIndex + 1}/${matches.length}`) : "—"}</span>
          <Button variant="outline" size="icon-sm" aria-label={t("上一个匹配")} disabled={matches.length === 0} onClick={() => jumpToMatch(currentMatchIndex - 1)}><ChevronLeft aria-hidden="true" /></Button>
          <Button variant="outline" size="icon-sm" aria-label={t("下一个匹配")} disabled={matches.length === 0} onClick={() => jumpToMatch(currentMatchIndex + 1)}><ChevronRight aria-hidden="true" /></Button>
          <Button variant="ghost" size="icon-sm" aria-label={t("关闭搜索")} onClick={closeSearch}><X aria-hidden="true" /></Button>
        </div>
      ) : null}
      {segmentCount !== undefined && segmentCount > subtitles.length ? <div data-testid="truncation-notice" className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-[var(--surface-2)] px-4 py-2 text-[11.5px] text-ink-muted"><span>{t("仅显示最近 {count} 条字幕，完整记录已保存到历史记录", { count: MAX_SUBTITLES })}</span>{onOpenHistory ? <Button variant="outline" size="sm" className="shrink-0" onClick={onOpenHistory}>{t("查看历史记录")}</Button> : null}</div> : null}
      <div className="relative min-h-0 flex-1">
        <div ref={scrollRef} role="log" aria-label={t("字幕流")} aria-live="polite" aria-relevant="additions" onScroll={handleScroll} className="h-full overflow-y-auto">
          {isEmpty ? <EmptyFeed running={running} /> : (
            <>
              <ul role="list" className="relative w-full divide-y divide-line" style={{ height: `${totalSize}px` }}>
                {virtualItems.map((virtualRow) => {
                  const segment = subtitles[virtualRow.index];
                  return (
                    <TranscriptItem
                      key={`${segment.sessionId}-${segment.id}`}
                      segment={segment}
                      virtualized
                      showLang={virtualRow.index === 0 || segment.detectedLang !== subtitles[virtualRow.index - 1]?.detectedLang}
                      measureRef={virtualizer.measureElement}
                      virtualIndex={virtualRow.index}
                      highlightQuery={searching ? query.trim() : undefined}
                      style={{ position: "absolute", top: virtualRow.start, left: 0, width: "100%" }}
                      onCopy={onCopy ? () => onCopy(segment) : undefined}
                      onRetry={onRetry ? () => onRetry(segment.id) : undefined}
                      retrying={retryingIds?.has(segment.id) ?? false}
                    />
                  );
                })}
              </ul>
              {interims.length > 0 ? <ul role="list" className="divide-y divide-line border-t border-line">{interims.map((interim) => <InterimItem key={`interim-${interim.sessionId}-${interim.interimId}`} interim={interim} />)}</ul> : null}
            </>
          )}
        </div>
        {!stickToBottom && !isEmpty ? <button type="button" aria-label={t("回到最新")} onClick={handleJumpToLatest} className="absolute bottom-4 right-5 z-10 inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-[var(--surface-1)] px-3 py-1.5 text-[11.5px] font-medium text-ink shadow-panel transition-colors hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />{t("回到最新")}</button> : null}
      </div>
    </section>
  );
}
interface SessionDeckProps {
  state: PipelineState; hasError: boolean; running: boolean; level: number; segmentCount: number; averageLatency: number | null; elapsedSec: number;
  droppedSegments: number; settings?: Settings; audio?: AudioSettings;
  loopbackDevices: AudioDeviceInfo[]; loopbackLoading: boolean; micDevices: AudioDeviceInfo[]; micLoading: boolean;
  settingsError: boolean; controlsDisabled: boolean; disabledHint?: string; pending: PipelinePending; buttonLabel: string;
  micVisible: boolean; micMuted: boolean; micPending: boolean; onToggleMicMute: () => void;
  presets: ReadonlyArray<Settings["general"]["presets"][number]>; activePreset: string; presetPending: boolean; onPresetChange: (id: string) => void;
  onSourceChange: (source: AudioSourceKind) => void; onDeviceChange: (deviceId: string) => void; onMicDeviceChange: (deviceId: string) => void;
  onProcessChange: (processNames: string[]) => void; onExcludeProcessChange: (processNames: string[]) => void;
  onToggle: () => void; onPause: () => void; onResume: () => void;
  provider?: ProviderStatus; transcriptionOnly: boolean; privacyMode: boolean; averageAsrMs: number | null; averageTranslateMs: number | null;
  canBookmark: boolean; onBookmark: () => void;
  mediaTasks: ReadonlyArray<{ task: MediaImportTask; progress: MediaProgressPayload | null; error: string | null; ephemeral: boolean }>;
  importingMedia: boolean; onImportMedia: () => void; onCancelImport: (taskId: string) => void;
  onExportMediaTask: (sessionId: number) => void; onDeleteMediaTask: (taskId: string, sessionId: number) => void;
}
/** 实时页核心控制台：相位环、引擎链路、音频输入、主操作与会话统计。 */
function SessionDeck({ state, hasError, running, level, segmentCount, averageLatency, elapsedSec, droppedSegments, settings, audio, loopbackDevices, loopbackLoading, micDevices, micLoading, settingsError, controlsDisabled, disabledHint, pending, buttonLabel, micVisible, micMuted, micPending, onToggleMicMute, presets, activePreset, presetPending, onPresetChange, onSourceChange, onDeviceChange, onMicDeviceChange, onProcessChange, onExcludeProcessChange, onToggle, onPause, onResume, provider, transcriptionOnly, privacyMode, averageAsrMs, averageTranslateMs, canBookmark, onBookmark, mediaTasks, importingMedia, onImportMedia, onCancelImport, onExportMediaTask, onDeleteMediaTask }: SessionDeckProps) {
  const { t } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const handlePointerDown = (event: PointerEvent) => { if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false); };
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setMoreOpen(false); };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => { document.removeEventListener("pointerdown", handlePointerDown); document.removeEventListener("keydown", handleKeyDown); };
  }, [moreOpen]);
  const meta = PHASE_META[state.phase];
  const PhaseIcon = PHASE_ICONS[state.phase];
  const active = running && ACTIVE_PHASES[state.phase];
  const paused = running && state.phase === "paused";
  const controlsLocked = pending !== null || settings === undefined;
  const chain = settings ? `${t(ASR_LABELS[settings.asr.provider])} → ${settings.translation.enabled ? t(TRANSLATION_LABELS[settings.translation.provider]) : t("仅识别")}` : t("正在读取引擎配置…");
  const providerDegraded = provider !== undefined && (provider.fallbacks > 0 || provider.failures > 0);
  return (
    <section aria-label={t("会话控制")} className="panel relative shrink-0 overflow-hidden p-4 md:p-5">
      <div aria-hidden="true" className={cn("pointer-events-none absolute -left-20 -top-28 h-64 w-64 rounded-full bg-[var(--accent-soft-strong)] blur-3xl transition-opacity duration-500", running ? "opacity-100" : "opacity-0")} />
      <div className="relative flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="relative flex h-11 w-11 shrink-0 items-center justify-center">{active ? <span aria-hidden="true" className="absolute inset-0 rounded-full border border-primary/50 motion-safe:animate-tide-ring" /> : null}<span className="relative flex h-11 w-11 items-center justify-center rounded-full border border-line-strong bg-[var(--surface-2)]"><PhaseIcon className={cn("h-5 w-5", running ? "text-primary" : "text-ink-faint", state.phase === "reconnecting" && "motion-safe:animate-spin")} aria-hidden="true" /></span><span aria-hidden="true" className={cn("absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-[var(--surface-1)]", meta.dot)} /></span>
            <div className="min-w-0"><span role="status" aria-live="polite" className="flex items-center gap-2 text-[15px] font-semibold leading-5 text-ink">{t(meta.label)}{hasError && state.phase !== "error" ? <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-destructive" /> : null}</span><p className="mt-0.5 truncate text-[11.5px] text-ink-muted">{chain}</p></div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {running ? <Button size="lg" className="min-w-[108px] rounded-full" variant="outline" onClick={paused ? onResume : onPause} disabled={controlsLocked} aria-busy={pending === "pause" || pending === "resume"}>{pending === "pause" || pending === "resume" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : paused ? <Play className="h-3 w-3 fill-current" aria-hidden="true" /> : <Pause className="h-3 w-3 fill-current" aria-hidden="true" />}{paused ? t("继续翻译") : t("暂停")}</Button> : null}
            <Button size="lg" className={cn("min-w-[118px] shrink-0 rounded-full", running && "hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive-text")} variant={running ? "outline" : "default"} onClick={onToggle} disabled={controlsLocked} aria-busy={pending === "start" || pending === "stop"}>{pending === "start" || pending === "stop" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : running ? <Square className="h-3 w-3 fill-current" aria-hidden="true" /> : <Play className="h-3 w-3 fill-current" aria-hidden="true" />}{buttonLabel}</Button>
          </div>
        </div>
        {droppedSegments > 0 || transcriptionOnly || privacyMode || providerDegraded ? (
          <div className="flex flex-wrap items-center gap-2">
            {transcriptionOnly ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span data-testid="transcription-only-badge" tabIndex={0} className="inline-flex items-center gap-1 rounded-full border border-line-strong bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-medium text-ink-muted">
                    <Captions className="h-3 w-3" aria-hidden="true" />
                    {t("仅识别 · 不翻译")}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-[280px]">{t("翻译功能已在设置中关闭，当前只输出识别原文；历史记录中可稍后批量补译。")}</TooltipContent>
              </Tooltip>
            ) : null}
            {privacyMode ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span data-testid="privacy-mode-badge" tabIndex={0} className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-primary-text">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    {t("隐私模式 · 不保存历史")}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-[280px]">{t("历史记录已关闭，本次会话的字幕、录音与用量不会写入本地数据库。")}</TooltipContent>
              </Tooltip>
            ) : null}
            {providerDegraded && provider ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span data-testid="provider-health-badge" tabIndex={0} className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning-text">
                    <TriangleAlert className="h-3 w-3" aria-hidden="true" />
                    {t("服务商降级 {count} 次", { count: provider.fallbacks })}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-[300px]">{t("最近成功服务商：{provider} · 请求失败 {failures} 次", { provider: provider.lastProvider ?? "—", failures: provider.failures })}</TooltipContent>
              </Tooltip>
            ) : null}
            {droppedSegments > 0 ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span data-testid="dropped-segments-badge" tabIndex={0} className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning-text">
                    <TriangleAlert className="h-3 w-3" aria-hidden="true" />
                    {t("已跳过 {count} 段", { count: droppedSegments })}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-[280px]">{t("音频处理过载，部分片段因来不及识别而被跳过；可关闭占用资源的程序或更换更轻量的识别模型。")}</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2"><span className="mr-1 text-[11px] font-medium text-ink-faint">{t("音频输入")}</span><SourceControl audio={audio} loopbackDevices={loopbackDevices} loopbackLoading={loopbackLoading} micDevices={micDevices} micLoading={micLoading} disabled={controlsDisabled} disabledHint={disabledHint} settingsError={settingsError} onSourceChange={onSourceChange} onDeviceChange={onDeviceChange} onMicDeviceChange={onMicDeviceChange} onProcessChange={onProcessChange} onExcludeProcessChange={onExcludeProcessChange} /></div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[11px] font-medium text-ink-faint">{t("场景预设")}</span>
          <Select value={activePreset} disabled={controlsDisabled || presets.length === 0 || presetPending} onValueChange={onPresetChange}>
            <SelectTrigger aria-label={t("场景预设")} className="h-8 w-[200px] text-[12.5px]"><SelectValue placeholder={presets.length === 0 ? t("暂无预设") : t("自定义")} /></SelectTrigger>
            <SelectContent>{presets.map((preset) => <SelectItem key={preset.id} value={preset.id}>{preset.name}</SelectItem>)}</SelectContent>
          </Select>
          {micVisible ? <Button variant="outline" size="sm" className="h-8 gap-1.5 rounded-lg" aria-pressed={micMuted} data-testid="mic-mute-toggle" disabled={micPending} onClick={onToggleMicMute}>{micPending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : micMuted ? <Mic className="h-3.5 w-3.5" aria-hidden="true" /> : <MicOff className="h-3.5 w-3.5" aria-hidden="true" />}{micMuted ? t("取消静音") : t("静音麦克风")}</Button> : null}
          <div ref={moreRef} className="relative">
            <Button variant="outline" size="sm" className="h-8 gap-1.5 rounded-lg" aria-expanded={moreOpen} data-testid="more-actions-button" onClick={() => setMoreOpen((open) => !open)}><MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />{t("更多")}</Button>
            {moreOpen ? (
              <div aria-label={t("更多操作")} className="absolute left-0 top-full z-30 mt-1.5 flex w-52 flex-col gap-1.5 rounded-xl border border-line bg-[var(--surface-1)] p-2 shadow-panel">
                {canBookmark ? <Button variant="ghost" size="sm" className="h-8 justify-start gap-1.5 rounded-lg" data-testid="bookmark-button" onClick={() => { setMoreOpen(false); onBookmark(); }}><Bookmark className="h-3.5 w-3.5" aria-hidden="true" />{t("标记当前")}</Button> : null}
                <Button variant="ghost" size="sm" className="h-8 justify-start gap-1.5 rounded-lg" data-testid="import-media-button" disabled={controlsLocked || importingMedia} aria-busy={importingMedia} onClick={() => { setMoreOpen(false); onImportMedia(); }}>{importingMedia ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <FileAudio className="h-3.5 w-3.5" aria-hidden="true" />}{t("导入音视频")}</Button>
                {privacyMode ? <span className="px-2 text-[11px] leading-relaxed text-ink-faint">{t("隐私模式：导入为临时会话，不写入历史，完成后可导出后删除。")}</span> : null}
              </div>
            ) : null}
          </div>
        </div>
        {mediaTasks.length > 0 ? (
          <ul data-testid="media-import-tasks" aria-label={t("媒体导入任务")} className="flex flex-col gap-1.5">
            {mediaTasks.map(({ task, progress, error, ephemeral }) => {
              const total = progress?.total ?? 0;
              const done = progress?.done ?? 0;
              const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : progress?.stage === "decode" ? 15 : 0;
              const stageLabel = error ?? (progress?.stage === "decode" ? t("正在解码…") : progress?.stage === "recognize" ? t("正在识别 {done}/{total}", { done, total }) : progress?.stage === "translate" ? t("正在翻译 {done}/{total}", { done, total }) : progress?.stage === "done" ? t("已完成") : t("等待开始…"));
              return (
                <li key={task.taskId} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-[var(--surface-2)] px-3 py-2 text-[11.5px] text-ink-muted">
                  <FileAudio className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-ink">{task.fileName}</span>
                  <span className="tabular-nums">{stageLabel}</span>
                  <span role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t("导入进度")} className="h-1.5 w-24 overflow-hidden rounded-full bg-[var(--border-strong)]"><span className="block h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${percent}%` }} /></span>
                  {progress?.finished && progress.stage === "done" && ephemeral ? (
                    <>
                      <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]" onClick={() => onExportMediaTask(task.sessionId)}>{t("导出字幕")}</Button>
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => onDeleteMediaTask(task.taskId, task.sessionId)}>{t("删除临时会话")}</Button>
                    </>
                  ) : progress && !progress.finished ? <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => onCancelImport(task.taskId)}>{t("取消")}</Button> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        <div className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-end"><SessionStats segmentCount={segmentCount} averageLatency={averageLatency} elapsedSec={elapsedSec} averageAsrMs={averageAsrMs} averageTranslateMs={averageTranslateMs} className="w-full sm:w-[310px] sm:shrink-0" /><LevelMeter level={level} active={running} threshold={audio?.threshold} className="min-w-0 flex-1" /></div>
        {running ? <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-ink-faint"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("翻译服务、分段参数与术语表即时生效，识别引擎/音频来源/模型在下次会话生效")}</p> : null}
      </div>
    </section>
  );
}
export function LivePage({ onOpenSettings, onOpenHistory }: LivePageProps = {}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { state, subtitles, interims, level, error, segmentCount, averageLatency, elapsedSec, summary, droppedSegments, openSession, start, stop, pause, resume, resumeLastSession, dismissOpenSession, retrySegment, clearError, dismissSummary } = usePipeline();
  const patchSettings = usePatchSettings();
  const [pending, setPending] = useState<PipelinePending>(null);
  const [saving, setSaving] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<Partial<AudioSettings> | null>(null);
  const [retryingIds, setRetryingIds] = useState<ReadonlySet<number>>(() => new Set());
  const [micMuted, setMicMuted] = useState(false);
  const [micPending, setMicPending] = useState(false);
  const [presetPending, setPresetPending] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [mediaTasks, setMediaTasks] = useState<Array<{ task: MediaImportTask; progress: MediaProgressPayload | null; error: string | null; ephemeral: boolean }>>([]);
  const [importingMedia, setImportingMedia] = useState(false);
  const dropToastSessionRef = useRef<number | null | undefined>(undefined);
  const settingsQuery = useQuery({ queryKey: ["settings"], queryFn: getSettings });
  const settings = settingsQuery.data;
  const source = settings?.audio.source;
  const running = state.running;
  const loopbackQuery = useQuery({ queryKey: ["audio-devices", "loopback"], queryFn: () => listAudioDevices("loopback"), enabled: source === "loopback" || source === "mix" });
  const micQuery = useQuery({ queryKey: ["audio-devices", "microphone"], queryFn: () => listAudioDevices("microphone"), enabled: source === "microphone" || source === "mix" });
  const micCapable = source === "mix" || source === "microphone";
  const runtimeQuery = useQuery({ queryKey: ["runtime-stats"], queryFn: runtimeStats, enabled: micCapable && running });
  const readinessQuery = useQuery({ queryKey: ["engine-readiness"], queryFn: () => engineReadiness(), enabled: settings !== undefined && !running });
  const providerQuery = useQuery({ queryKey: ["provider-status"], queryFn: providerStatus, enabled: settings !== undefined, refetchInterval: running ? 5000 : false });
  const readinessIssues = !running && settings ? (readinessQuery.data?.issues ?? []) : [];
  const hasError = error !== null || state.error !== null;
  const controlsDisabled = saving || pending !== null || !settings;
  const disabledHint = saving ? t("正在保存设置…") : pending !== null ? t("正在切换会话状态…") : undefined;
  const presets = settings?.general.presets ?? [];
  const activePreset = settings ? activePresetId(settings) : "";
  const transcriptionOnly = settings !== undefined && !settings.translation.enabled;
  const privacyMode = settings !== undefined && !settings.history.enabled;
  const asrSamples = subtitles.filter((segment) => segment.asrMs > 0);
  const translateSamples = subtitles.filter((segment) => segment.translateMs > 0);
  const averageAsrMs = asrSamples.length > 0 ? Math.round(asrSamples.reduce((sum, segment) => sum + segment.asrMs, 0) / asrSamples.length) : null;
  const averageTranslateMs = translateSamples.length > 0 ? Math.round(translateSamples.reduce((sum, segment) => sum + segment.translateMs, 0) / translateSamples.length) : null;
  const canBookmark = running && !privacyMode && state.sessionId !== null && state.sessionId >= 0 && subtitles.length > 0;
  useEffect(() => { if (runtimeQuery.data) setMicMuted(runtimeQuery.data.micMuted); }, [runtimeQuery.data]);
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];
    const add = (subscription: Promise<UnlistenFn>) => subscription.then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten))).catch((error: unknown) => console.error("订阅媒体导入事件失败", error));
    add(onMediaProgress((payload) => {
      setMediaTasks((prev) => prev.map((item) => (item.task.taskId === payload.taskId ? { ...item, progress: payload } : item)));
      if (payload.finished && payload.stage === "done") {
        const historyEnabled = queryClient.getQueryData<Settings>(SETTINGS_QUERY_KEY)?.history.enabled ?? true;
        if (historyEnabled) {
          toast.success(t("媒体导入完成，可在历史记录中查看"));
          void queryClient.invalidateQueries({ queryKey: ["sessions"] });
          void queryClient.invalidateQueries({ queryKey: ["history-search"] });
          window.setTimeout(() => setMediaTasks((prev) => prev.filter((item) => item.task.taskId !== payload.taskId)), 2500);
        } else {
          toast.success(t("媒体导入完成（临时会话，可导出后删除）"));
        }
      }
      if (payload.finished && payload.stage === "error") {
        setMediaTasks((prev) => prev.map((item) => (item.task.taskId === payload.taskId ? { ...item, error: t("导入失败") } : item)));
        window.setTimeout(() => setMediaTasks((prev) => prev.filter((item) => item.task.taskId !== payload.taskId)), 4000);
      }
    }));
    return () => { disposed = true; for (const unlisten of unlisteners) unlisten(); };
  }, [queryClient, t]);
  const handleImportMedia = async () => {
    if (importingMedia) return;
    setImportingMedia(true);
    try {
      const task = await importMediaFile();
      if (task) setMediaTasks((prev) => [...prev.filter((item) => item.task.taskId !== task.taskId), { task, progress: null, error: null, ephemeral: privacyMode }]);
    } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("导入媒体失败"), error: toErrorMessage(err) }));
    } finally { setImportingMedia(false); }
  };
  const handleExportMediaTask = async (sessionId: number) => {
    try {
      const savedPath = await exportSession(sessionId, "srt");
      if (savedPath === null) toast.message(t("已取消"));
      else toast.success(t("已导出到 {path}", { path: savedPath }));
    } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("导出字幕失败"), error: toErrorMessage(err) }));
    }
  };
  const handleDeleteMediaTask = async (taskId: string, sessionId: number) => {
    try {
      await deleteSession(sessionId);
      setMediaTasks((prev) => prev.filter((item) => item.task.taskId !== taskId));
      toast.success(t("已删除临时会话"));
    } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("删除临时会话失败"), error: toErrorMessage(err) }));
    }
  };
  const handleCancelImport = async (taskId: string) => {
    try {
      const cancelled = await cancelMediaImport(taskId);
      if (!cancelled) toast.message(t("任务已结束"));
    } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("取消导入失败"), error: toErrorMessage(err) }));
    }
  };
  const handleBookmark = async () => {
    const last = subtitles[subtitles.length - 1];
    if (!last || state.sessionId === null || state.sessionId < 0) return;
    try {
      await addBookmark(state.sessionId, last.tsMs, last.original.trim().slice(0, 40) || t("书签"));
      toast.success(t("已添加书签"));
      void queryClient.invalidateQueries({ queryKey: ["bookmarks", state.sessionId] });
    } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("添加书签失败"), error: toErrorMessage(err) }));
    }
  };
  // 每个会话首次出现丢段时提示一次，避免连续丢段时刷屏。
  useEffect(() => {
    if (droppedSegments <= 0) { dropToastSessionRef.current = undefined; return; }
    if (dropToastSessionRef.current === state.sessionId) return;
    dropToastSessionRef.current = state.sessionId;
    toast.warning(t("音频处理过载，已跳过 {count} 段字幕", { count: droppedSegments }));
  }, [droppedSegments, state.sessionId, t]);
  const applyAudioPatch = (patch: Partial<AudioSettings>, unchanged: boolean) => {
    if (!settings || unchanged || saving || pending !== null) return;
    if (running) return setPendingSwitch(patch);
    setSaving(true);
    void patchSettings({ audio: patch }).finally(() => setSaving(false));
  };
  const handleSourceChange = (nextSource: AudioSourceKind) => applyAudioPatch({ source: nextSource }, settings?.audio.source === nextSource);
  const handleDeviceChange = (deviceId: string) => applyAudioPatch({ deviceId }, settings?.audio.deviceId === deviceId);
  const handleMicDeviceChange = (micDeviceId: string) => applyAudioPatch({ micDeviceId }, settings?.audio.micDeviceId === micDeviceId);
  const handleProcessChange = (processNames: string[]) => applyAudioPatch({ processNames }, settings?.audio.processNames.join("\u0000") === processNames.join("\u0000"));
  const handleExcludeProcessChange = (excludeProcesses: string[]) => applyAudioPatch({ excludeProcesses }, settings?.audio.excludeProcesses.join("\u0000") === excludeProcesses.join("\u0000"));
  const handleToggleMicMute = async () => {
    if (micPending) return;
    setMicPending(true);
    try {
      const muted = await toggleMicMute();
      setMicMuted(muted);
      queryClient.setQueryData<RuntimeStatsSnapshot>(["runtime-stats"], (previous) => previous ? { ...previous, micMuted: muted } : previous);
      toast.message(muted ? t("麦克风已静音") : t("麦克风已取消静音"));
    } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("切换麦克风静音失败"), error: toErrorMessage(err) }));
    } finally { setMicPending(false); }
  };
  const handlePresetChange = async (id: string) => {
    if (presetPending || !id || id === activePreset) return;
    setPresetPending(true);
    try {
      const saved = await applyScenePreset(id);
      queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
      void queryClient.invalidateQueries({ queryKey: ["engine-readiness"] });
      const preset = saved.general.presets.find((item) => item.id === id);
      toast.success(t("已切换预设：{name}", { name: preset?.name ?? id }));
    } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("切换预设失败"), error: toErrorMessage(err) }));
    } finally { setPresetPending(false); }
  };
  const handleDismissOpenSession = async () => {
    if (dismissing) return;
    setDismissing(true);
    try { await dismissOpenSession(); } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("结束会话失败"), error: toErrorMessage(err) }));
    } finally { setDismissing(false); }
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
      toast.error(t("{prefix}：{error}", { prefix: t(stage === "stop" ? "停止当前会话失败" : "启动新会话失败"), error: toErrorMessage(err) }));
    } finally { setPending(null); }
  };
  const run = async (kind: Exclude<PipelinePending, null>, action: () => Promise<void>, failLabel: string) => {
    if (pending) return;
    setPending(kind);
    try { await action(); } catch (err) { toast.error(t("{prefix}：{error}", { prefix: t(failLabel), error: toErrorMessage(err) })); } finally { setPending(null); }
  };
  const handleRetry = async (segmentId: number) => {
    if (retryingIds.has(segmentId)) return;
    setRetryingIds((prev) => new Set(prev).add(segmentId));
    try { await retrySegment(segmentId); } catch (err) { toast.error(t("重试翻译失败：{error}", { error: toErrorMessage(err) })); } finally { setRetryingIds((prev) => { const next = new Set(prev); next.delete(segmentId); return next; }); }
  };
  const errorIsAudio = error?.phase === "音频";
  const errorTitle = error ? ({ 音频: t("音频采集出错"), 识别: t("语音识别出错"), 翻译: t("翻译出错"), 存储: t("保存记录失败") }[error.phase] ?? t("处理出错")) : "";
  const readinessSection = readinessSettingsSection(readinessQuery.data);
  const buttonLabel = pending === "start" ? t("正在启动…") : pending === "stop" ? t("正在停止…") : running ? t("停止翻译") : t("开始翻译");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 px-6 pb-5 pt-4">
        <SessionDeck
          state={state} hasError={hasError} running={running} level={level} segmentCount={segmentCount} averageLatency={averageLatency} elapsedSec={elapsedSec} droppedSegments={droppedSegments}
          settings={settings} audio={settings?.audio}
          loopbackDevices={loopbackQuery.data ?? []} loopbackLoading={loopbackQuery.isLoading} micDevices={micQuery.data ?? []} micLoading={micQuery.isLoading}
          settingsError={settingsQuery.isError} controlsDisabled={controlsDisabled} disabledHint={disabledHint} pending={pending} buttonLabel={buttonLabel}
          micVisible={running && micCapable} micMuted={micMuted} micPending={micPending} onToggleMicMute={() => void handleToggleMicMute()}
          presets={presets} activePreset={activePreset} presetPending={presetPending} onPresetChange={(id) => void handlePresetChange(id)}
          onSourceChange={handleSourceChange} onDeviceChange={handleDeviceChange} onMicDeviceChange={handleMicDeviceChange} onProcessChange={handleProcessChange} onExcludeProcessChange={handleExcludeProcessChange}
          onToggle={() => void run(running ? "stop" : "start", running ? stop : start, running ? "停止翻译失败" : "启动翻译失败")}
          onPause={() => void run("pause", pause, "暂停翻译失败")} onResume={() => void run("resume", resume, "继续翻译失败")}
          provider={providerQuery.data} transcriptionOnly={transcriptionOnly} privacyMode={privacyMode} averageAsrMs={averageAsrMs} averageTranslateMs={averageTranslateMs}
          canBookmark={canBookmark} onBookmark={() => void handleBookmark()}
          mediaTasks={mediaTasks} importingMedia={importingMedia} onImportMedia={() => void handleImportMedia()} onCancelImport={(taskId) => void handleCancelImport(taskId)}
          onExportMediaTask={(sessionId) => void handleExportMediaTask(sessionId)} onDeleteMediaTask={(taskId, sessionId) => void handleDeleteMediaTask(taskId, sessionId)}
        />
        {!running && openSession ? (
          <div data-testid="open-session-banner" className="flex shrink-0 flex-wrap items-center gap-3 rounded-xl border border-primary/25 bg-accent-soft/40 px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-primary"><History className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-ink">{openSession.title?.trim() || t("未命名会话")}</p>
              {openSession.preview ? <p className="mt-0.5 line-clamp-1 break-words text-xs leading-relaxed text-ink-muted">{openSession.preview}</p> : null}
              <p className="mt-0.5 text-[11px] text-ink-faint">{t("上次会话尚未结束 · {count} 段字幕", { count: openSession.segmentCount })}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="outline" size="sm" disabled={pending !== null || saving || dismissing} aria-busy={pending === "start"} onClick={() => void run("start", resumeLastSession, "启动翻译失败")}>{pending === "start" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Play className="h-3 w-3 fill-current" aria-hidden="true" />}{t("继续上次会话")}</Button>
              <Button variant="ghost" size="sm" disabled={dismissing || pending !== null} aria-busy={dismissing} onClick={() => void handleDismissOpenSession()}>{dismissing ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("结束该会话")}</Button>
            </div>
          </div>
        ) : null}
        {readinessIssues.length > 0 ? (
          <div data-testid="readiness-issues" className="flex shrink-0 items-start gap-3 rounded-xl border border-warning/25 bg-warning/[0.07] px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning/12 text-warning-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1"><p className="text-[13px] font-medium text-warning-text">{t("开始前请先修复以下配置")}</p><ul className="mt-1 space-y-0.5 text-xs leading-relaxed text-ink-muted">{readinessIssues.map((issue, index) => <li key={`${index}-${issue.code}`} className="break-words">{localizeReadiness(issue, t)}</li>)}</ul></div>
            {onOpenSettings ? <Button variant="outline" size="sm" className="shrink-0" onClick={() => onOpenSettings(readinessSection)}>{t("去检查设置")}</Button> : null}
          </div>
        ) : null}
        {error ? (
          <div role="alert" className="flex shrink-0 items-start gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-destructive/12 text-destructive-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1"><p className="text-[13px] font-medium text-destructive-text">{errorTitle}</p><p className="mt-0.5 break-words text-xs leading-relaxed text-ink-muted">{error.message}</p></div>
            {errorIsAudio ? <Button variant="outline" size="sm" className="shrink-0" disabled={pending !== null} onClick={() => void run("start", start, "启动翻译失败")}>{t("重新开始")}</Button> : onOpenSettings ? <Button variant="outline" size="sm" className="shrink-0" onClick={() => onOpenSettings(errorSettingsSection(error.phase))}>{t("检查设置")}</Button> : null}
            <Button variant="ghost" size="icon-sm" className="-mr-1 -mt-1 shrink-0" aria-label={t("关闭错误提示")} onClick={clearError}><X aria-hidden="true" /></Button>
          </div>
        ) : null}
        {summary ? (
          <div data-testid="session-summary" className="flex shrink-0 flex-wrap items-center gap-3 rounded-xl border border-line bg-[var(--surface-2)] px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-primary"><History className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-ink">{t("会话已结束")}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{t("共 {segments} 段字幕 · 平均延迟 {latency} · 时长 {duration} · 失败 {failed} 段", { segments: summary.segmentCount, latency: summary.averageLatency === null ? "—" : `${summary.averageLatency} ms`, duration: formatElapsed(summary.elapsedSec), failed: summary.failedCount })}</p>
              {summary.droppedCount > 0 ? <p data-testid="summary-dropped" className="mt-0.5 text-xs leading-relaxed text-warning-text">{t("已跳过 {count} 段音频", { count: summary.droppedCount })}</p> : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">{onOpenHistory ? <Button variant="outline" size="sm" onClick={onOpenHistory}>{t("查看历史记录")}</Button> : null}<Button variant="ghost" size="sm" onClick={dismissSummary}>{t("关闭")}</Button></div>
          </div>
        ) : null}
        <SubtitleFeed subtitles={subtitles} interims={interims} running={running} segmentCount={segmentCount} onRetry={(segmentId) => void handleRetry(segmentId)} retryingIds={retryingIds} onCopy={(segment) => void copyToClipboard(formatSegmentForCopy(segment), t)} onOpenHistory={onOpenHistory} />
      </div>
      <Dialog open={pendingSwitch !== null} onOpenChange={(open) => { if (!open && pending === null) setPendingSwitch(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t("切换音频来源")}</DialogTitle><DialogDescription>{t("切换音频来源会结束当前的翻译会话，并使用新的音频设置立即开始一个新的会话。")}</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingSwitch(null)} disabled={pending !== null}>{t("取消")}</Button>
            <Button onClick={() => void handleConfirmSwitch()} disabled={pending !== null} aria-busy={pending !== null}>{pending !== null ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("确认切换")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
