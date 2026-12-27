import { useQuery } from "@tanstack/react-query";
import { LoaderCircle, RefreshCw, X } from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors"; import { listAudioDevices, listAudioProcesses } from "@/lib/api/session"; import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button"; import { Label } from "@/components/ui/label"; import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
const DEFAULT_DEVICE_VALUE = "default";
function useAudioProcesses() {
  const query = useQuery({ queryKey: ["audio-processes"], queryFn: listAudioProcesses }), byName = new Map<string, { name: string; pid: number; active: boolean }>();
  for (const process of query.data ?? []) { const existing = byName.get(process.name); if (!existing || (!existing.active && process.active)) byName.set(process.name, process); }
  return { query, processes: [...byName.values()].sort((left, right) => Number(right.active) - Number(left.active) || left.name.localeCompare(right.name)) };
}
function RefreshButton({ fetching, disabled, iconOnly, onRefresh }: { fetching: boolean; disabled?: boolean; iconOnly?: boolean; onRefresh: () => void }) {
  const { t } = useI18n(), icon = <RefreshCw className={fetching ? "animate-spin" : undefined} aria-hidden="true" />;
  return iconOnly ? <Button type="button" variant="outline" size="icon-sm" aria-label={t("刷新应用列表")} title={t("刷新应用列表")} disabled={disabled} onClick={onRefresh} aria-busy={fetching}>{icon}</Button> : <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] text-ink-muted" aria-label={t("刷新应用列表")} onClick={onRefresh} disabled={fetching} aria-busy={fetching}>{icon}{t("刷新")}</Button>;
}
function RetryButton({ onRetry }: { onRetry: () => void }) { const { t } = useI18n(); return <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={onRetry}><RefreshCw aria-hidden="true" />{t("重试")}</Button>; }
function LoadingLine({ text, inline }: { text: string; inline?: boolean }) { const content = <><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{text}</>; return inline ? <span className="flex items-center gap-1.5 text-[11.5px] text-ink-faint">{content}</span> : <p className="flex items-center gap-1.5 text-[11.5px] text-ink-faint">{content}</p>; }
function LoadError({ message, onRetry, inline }: { message: string; onRetry: () => void; inline?: boolean }) { const content = <>{inline ? message : <span>{message}</span>}<RetryButton onRetry={onRetry} /></>; return inline ? <span className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text">{content}</span> : <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text">{content}</div>; }
function RemoveChip({ name, accent, muted, disabled, onRemove, removeLabel = "移除 {name}" }: { name: string; accent?: boolean; muted?: boolean; disabled: boolean; onRemove: () => void; removeLabel?: string }) {
  const { t } = useI18n();
  return <span className={`inline-flex items-center gap-1 rounded-md border py-0.5 text-[11.5px] ${accent ? "border-primary/30 bg-accent-soft px-1.5 text-primary-text" : muted ? "border-line-strong bg-[var(--surface-2)] px-2 text-ink-muted" : "border-line-strong bg-[var(--surface-2)] px-2 text-ink"}`}>{name}<button type="button" disabled={disabled} aria-label={t(removeLabel, { name })} className="rounded p-0.5 text-ink-faint hover:text-ink disabled:opacity-50" onClick={onRemove}><X className="h-3 w-3" aria-hidden="true" /></button></span>;
}
function MissingProcessChip({ name, disabled, onRemove }: { name: string; disabled: boolean; onRemove: () => void }) { const { t } = useI18n(); return <button type="button" disabled={disabled} aria-pressed className="rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11.5px] text-warning-text" title={t("原应用不可用，点击移除")} onClick={onRemove}>{name} · {t("不可用")}</button>; }
function CandidateProcessChip({ name, active, disabled, onSelect }: { name: string; active: boolean; disabled: boolean; onSelect: () => void }) { const { t } = useI18n(); return <button type="button" disabled={disabled} aria-pressed={false} className="rounded-md border border-line-strong bg-[var(--surface-1)] px-2 py-0.5 text-[11.5px] text-ink-muted transition-colors hover:border-primary/40 hover:text-ink disabled:opacity-50" onClick={onSelect}>{name}{active ? t("（正在播放）") : ""}</button>; }
export interface AudioDeviceSelectProps { id: string; label: string; kind: "loopback" | "microphone"; value: string | null; disabled?: boolean; /** 行内模式：标签与下拉同一基线，供实时页工具栏嵌入。 */ inline?: boolean; onChange: (deviceId: string | null) => void; }
/** 音频设备下拉：读取指定类型设备，保留不可用的已选设备并支持重试。 */
export function AudioDeviceSelect({ id, label, kind, value, disabled = false, inline = false, onChange }: AudioDeviceSelectProps) {
  const { t } = useI18n(), devicesQuery = useQuery({ queryKey: ["audio-devices", kind], queryFn: () => listAudioDevices(kind) }), devices = devicesQuery.data ?? [];
  const configuredMissing = value !== null && !devicesQuery.isLoading && !devicesQuery.isError && !devices.some((device) => device.id === value);
  const select = <Select value={value ?? DEFAULT_DEVICE_VALUE} disabled={disabled || devicesQuery.isLoading || devicesQuery.isError} onValueChange={(next) => { const deviceId = next === DEFAULT_DEVICE_VALUE ? null : next; if (deviceId !== value) onChange(deviceId); }}><SelectTrigger id={id} aria-label={label} className={inline ? "h-8 w-[180px] max-w-full text-[12.5px]" : undefined}><SelectValue placeholder={t("选择输入设备")} /></SelectTrigger><SelectContent><SelectItem value={DEFAULT_DEVICE_VALUE}>{t("系统默认设备")}</SelectItem>{configuredMissing && value ? <SelectItem value={value} disabled>{t("原设备不可用")}</SelectItem> : null}{devices.map((device) => <SelectItem key={device.id} value={device.id}>{device.name}{device.isDefault ? t("（默认）") : ""}</SelectItem>)}</SelectContent></Select>;
  if (inline) return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Label htmlFor={id} className="text-[11.5px] text-ink-muted">{label}</Label>
      {select}
      {devicesQuery.isLoading ? <span className="flex items-center gap-1.5 text-[11.5px] text-ink-muted"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("正在读取音频设备…")}</span> : devicesQuery.isError ? <span className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-muted"><span>{t("读取音频设备失败：{error}", { error: toErrorMessage(devicesQuery.error) })}</span><RetryButton onRetry={() => void devicesQuery.refetch()} /></span> : devices.length === 0 ? <span className="text-[11.5px] text-ink-muted">{t("未检测到可用设备，将使用系统默认设备。")}</span> : null}
    </div>
  );
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {select}
      {devicesQuery.isLoading ? <LoadingLine inline text={t("正在读取音频设备…")} /> : devicesQuery.isError ? <LoadError message={t("读取音频设备失败：{error}", { error: toErrorMessage(devicesQuery.error) })} onRetry={() => void devicesQuery.refetch()} /> : devices.length === 0 ? <p className="text-[11.5px] text-ink-faint">{t("未检测到可用设备，将使用系统默认设备。")}</p> : null}
    </div>
  );
}
export interface AudioProcessMultiSelectProps { id: string; label: string; value: string[]; exclude: string[]; disabled?: boolean; /** 紧凑模式：隐藏标题与排除列表，用单行芯片组嵌入工具栏。 */ compact?: boolean; onChange: (processNames: string[]) => void; onExcludeChange: (processNames: string[]) => void; }
/** 应用进程多选：勾选多个目标应用并支持排除列表；同名多实例由后端按名称匹配全部进程。 */
export function AudioProcessMultiSelect({ id, label, value, exclude, disabled = false, compact = false, onChange, onExcludeChange }: AudioProcessMultiSelectProps) {
  const { t } = useI18n(), { query, processes } = useAudioProcesses(), knownNames = new Set(processes.map((process) => process.name)), missingSelected = value.filter((name) => !knownNames.has(name)), candidates = processes.filter((process) => !value.includes(process.name) && !exclude.includes(process.name));
  const toggle = (name: string) => onChange(value.includes(name) ? value.filter((item) => item !== name) : [...value, name]), removeExclude = (name: string) => onExcludeChange(exclude.filter((item) => item !== name)), emptyText = processes.length === 0 ? t("未检测到正在播放声音的应用。") : t("已选择全部应用");
  const chips = <>{missingSelected.map((name) => <MissingProcessChip key={name} name={name} disabled={disabled} onRemove={() => toggle(name)} />)}{candidates.map((process) => <CandidateProcessChip key={process.name} name={process.name} active={process.active} disabled={disabled} onSelect={() => toggle(process.name)} />)}</>;
  if (compact) return (
    <div className="flex min-w-0 items-start gap-2">
      <div id={id} role="group" aria-label={label} className="flex min-w-[200px] max-w-[420px] flex-1 flex-wrap items-center gap-1.5 rounded-lg border border-line bg-[var(--surface-2)] px-2 py-1.5">{value.map((name) => <RemoveChip key={name} name={name} accent disabled={disabled} onRemove={() => toggle(name)} />)}{chips}{query.isLoading ? <LoadingLine inline text={t("正在读取应用列表…")} /> : query.isError ? <LoadError inline message={t("读取应用列表失败：{error}", { error: toErrorMessage(query.error) })} onRetry={() => void query.refetch()} /> : candidates.length === 0 && missingSelected.length === 0 ? <span className="text-[11.5px] text-ink-faint">{emptyText}</span> : null}</div>
      <RefreshButton fetching={query.isFetching} disabled={disabled} iconOnly onRefresh={() => void query.refetch()} />
    </div>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2"><Label htmlFor={id}>{label}</Label><RefreshButton fetching={query.isFetching} onRefresh={() => void query.refetch()} /></div>
      {value.length > 0 ? <div className="flex flex-wrap gap-1.5" aria-label={t("已选应用")}>{value.map((name) => <RemoveChip key={name} name={name} disabled={disabled} onRemove={() => toggle(name)} />)}</div> : null}
      <div id={id} role="group" aria-label={label} className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-line bg-[var(--surface-2)] p-2">{chips}{!query.isLoading && !query.isError && candidates.length === 0 && missingSelected.length === 0 ? <span className="text-[11.5px] text-ink-faint">{emptyText}</span> : null}</div>
      {query.isLoading ? <LoadingLine text={t("正在读取应用列表…")} /> : query.isError ? <LoadError message={t("读取应用列表失败：{error}", { error: toErrorMessage(query.error) })} onRetry={() => void query.refetch()} /> : null}
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-medium text-ink-muted">{t("排除应用")}</span>
        {exclude.length > 0 ? <div className="flex flex-wrap gap-1.5">{exclude.map((name) => <RemoveChip key={name} name={name} muted removeLabel="取消排除 {name}" disabled={disabled} onRemove={() => removeExclude(name)} />)}</div> : null}
        <Select value="" disabled={disabled || query.isLoading || processes.length === 0} onValueChange={(name) => { if (name && !exclude.includes(name)) onExcludeChange([...exclude, name]); }}><SelectTrigger aria-label={t("添加排除应用")} className="h-8 w-full max-w-[260px] text-[12px]"><SelectValue placeholder={t("选择要排除的应用")} /></SelectTrigger><SelectContent>{processes.filter((process) => !exclude.includes(process.name)).map((process) => <SelectItem key={process.name} value={process.name}>{process.name}</SelectItem>)}</SelectContent></Select>
      </div>
    </div>
  );
}
export interface AudioProcessSelectProps { id: string; label: string; value: string | null; disabled?: boolean; onChange: (processName: string | null) => void; }
/** 应用进程下拉：列出带音频会话的进程，支持手动刷新。 */
export function AudioProcessSelect({ id, label, value, disabled = false, onChange }: AudioProcessSelectProps) {
  const { t } = useI18n(), { query, processes } = useAudioProcesses(), configuredMissing = value !== null && value !== "" && !query.isLoading && !query.isError && !processes.some((process) => process.name === value);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2"><Label htmlFor={id}>{label}</Label><RefreshButton fetching={query.isFetching} onRefresh={() => void query.refetch()} /></div>
      <Select value={value ?? ""} disabled={disabled || query.isLoading || query.isError} onValueChange={(next) => { const processName = next === "" ? null : next; if (processName !== value) onChange(processName); }}><SelectTrigger id={id} aria-label={label}><SelectValue placeholder={t("选择应用")} /></SelectTrigger><SelectContent>{configuredMissing && value ? <SelectItem value={value} disabled>{t("原应用不可用")}</SelectItem> : null}{processes.map((process) => <SelectItem key={process.name} value={process.name}>{process.name}{process.active ? t("（正在播放）") : ""}</SelectItem>)}</SelectContent></Select>
      {query.isLoading ? <LoadingLine text={t("正在读取应用列表…")} /> : query.isError ? <LoadError message={t("读取应用列表失败：{error}", { error: toErrorMessage(query.error) })} onRetry={() => void query.refetch()} /> : processes.length === 0 ? <p className="text-[11.5px] text-ink-faint">{t("未检测到正在播放声音的应用。")}</p> : null}
    </div>
  );
}
