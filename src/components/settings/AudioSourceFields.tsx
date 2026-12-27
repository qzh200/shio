import { useQuery } from "@tanstack/react-query";
import { LoaderCircle, RefreshCw, X } from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { listAudioDevices, listAudioProcesses } from "@/lib/api/session";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
const DEFAULT_DEVICE_VALUE = "default";
export interface AudioDeviceSelectProps {
  id: string; label: string; kind: "loopback" | "microphone"; value: string | null; disabled?: boolean;
  onChange: (deviceId: string | null) => void;
}
/** 音频设备下拉：读取指定类型设备，保留不可用的已选设备并支持重试。 */
export function AudioDeviceSelect({ id, label, kind, value, disabled = false, onChange }: AudioDeviceSelectProps) {
  const { t } = useI18n();
  const devicesQuery = useQuery({ queryKey: ["audio-devices", kind], queryFn: () => listAudioDevices(kind) });
  const devices = devicesQuery.data ?? [];
  const configuredMissing = value !== null && !devicesQuery.isLoading && !devicesQuery.isError && !devices.some((device) => device.id === value);
  const triggerDisabled = disabled || devicesQuery.isLoading || devicesQuery.isError;
  const handleChange = (next: string) => {
    const deviceId = next === DEFAULT_DEVICE_VALUE ? null : next;
    if (deviceId !== value) onChange(deviceId);
  };
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value ?? DEFAULT_DEVICE_VALUE} disabled={triggerDisabled} onValueChange={handleChange}>
        <SelectTrigger id={id} aria-label={label}><SelectValue placeholder={t("选择输入设备")} /></SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_DEVICE_VALUE}>{t("系统默认设备")}</SelectItem>
          {configuredMissing && value ? <SelectItem value={value} disabled>{t("原设备不可用")}</SelectItem> : null}
          {devices.map((device) => <SelectItem key={device.id} value={device.id}>{device.name}{device.isDefault ? t("（默认）") : ""}</SelectItem>)}
        </SelectContent>
      </Select>
      {devicesQuery.isLoading ? <p className="flex items-center gap-1.5 text-[11.5px] text-ink-faint"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("正在读取音频设备…")}</p> : devicesQuery.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text"><span>{t("读取音频设备失败：{error}", { error: toErrorMessage(devicesQuery.error) })}</span><Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => void devicesQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
      ) : devices.length === 0 ? <p className="text-[11.5px] text-ink-faint">{t("未检测到可用设备，将使用系统默认设备。")}</p> : null}
    </div>
  );
}
export interface AudioProcessMultiSelectProps {
  id: string; label: string; value: string[]; exclude: string[]; disabled?: boolean;
  /** 紧凑模式：隐藏标题与排除列表，用单行芯片组嵌入工具栏。 */
  compact?: boolean;
  onChange: (processNames: string[]) => void; onExcludeChange: (processNames: string[]) => void;
}
/** 应用进程多选：勾选多个目标应用并支持排除列表；同名多实例由后端按名称匹配全部进程。 */
export function AudioProcessMultiSelect({ id, label, value, exclude, disabled = false, compact = false, onChange, onExcludeChange }: AudioProcessMultiSelectProps) {
  const { t } = useI18n();
  const processesQuery = useQuery({ queryKey: ["audio-processes"], queryFn: listAudioProcesses });
  const byName = new Map<string, { name: string; pid: number; active: boolean }>();
  for (const process of processesQuery.data ?? []) {
    const existing = byName.get(process.name);
    if (!existing || (!existing.active && process.active)) byName.set(process.name, process);
  }
  const processes = [...byName.values()].sort((left, right) => Number(right.active) - Number(left.active) || left.name.localeCompare(right.name));
  const knownNames = new Set(processes.map((process) => process.name));
  const missingSelected = value.filter((name) => !knownNames.has(name));
  const candidates = processes.filter((process) => !value.includes(process.name) && !exclude.includes(process.name));
  const toggle = (name: string) => onChange(value.includes(name) ? value.filter((item) => item !== name) : [...value, name]);
  const removeExclude = (name: string) => onExcludeChange(exclude.filter((item) => item !== name));
  if (compact) return (
    <div className="flex min-w-0 items-center gap-2">
      <div id={id} role="group" aria-label={label} className="flex max-h-20 min-w-[200px] max-w-[420px] flex-1 flex-wrap items-center gap-1.5 overflow-y-auto rounded-lg border border-line bg-[var(--surface-2)] px-2 py-1.5">
        {value.map((name) => <span key={name} className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-accent-soft px-1.5 py-0.5 text-[11.5px] text-primary-text">{name}<button type="button" disabled={disabled} aria-label={t("移除 {name}", { name })} className="rounded p-0.5 text-ink-faint hover:text-ink disabled:opacity-50" onClick={() => toggle(name)}><X className="h-3 w-3" aria-hidden="true" /></button></span>)}
        {missingSelected.map((name) => <button key={name} type="button" disabled={disabled} aria-pressed className="rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11.5px] text-warning-text" title={t("原应用不可用，点击移除")} onClick={() => toggle(name)}>{name} · {t("不可用")}</button>)}
        {candidates.map((process) => <button key={process.name} type="button" disabled={disabled} aria-pressed={false} className="rounded-md border border-line-strong bg-[var(--surface-1)] px-2 py-0.5 text-[11.5px] text-ink-muted transition-colors hover:border-primary/40 hover:text-ink disabled:opacity-50" onClick={() => toggle(process.name)}>{process.name}{process.active ? t("（正在播放）") : ""}</button>)}
        {processesQuery.isLoading ? <span className="flex items-center gap-1.5 text-[11.5px] text-ink-faint"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("正在读取应用列表…")}</span>
          : processesQuery.isError ? <span className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text">{t("读取应用列表失败：{error}", { error: toErrorMessage(processesQuery.error) })}<Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => void processesQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></span>
            : candidates.length === 0 && missingSelected.length === 0 ? <span className="text-[11.5px] text-ink-faint">{processes.length === 0 ? t("未检测到正在播放声音的应用。") : t("已选择全部应用")}</span> : null}
      </div>
      <Button type="button" variant="outline" size="icon-sm" aria-label={t("刷新应用列表")} title={t("刷新应用列表")} disabled={disabled} onClick={() => void processesQuery.refetch()} aria-busy={processesQuery.isFetching}><RefreshCw className={processesQuery.isFetching ? "animate-spin" : undefined} aria-hidden="true" /></Button>
    </div>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] text-ink-muted" aria-label={t("刷新应用列表")} onClick={() => void processesQuery.refetch()} disabled={processesQuery.isFetching} aria-busy={processesQuery.isFetching}><RefreshCw className={processesQuery.isFetching ? "animate-spin" : undefined} aria-hidden="true" />{t("刷新")}</Button>
      </div>
      {value.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" aria-label={t("已选应用")}>
          {value.map((name) => <span key={name} className="inline-flex items-center gap-1 rounded-md border border-line-strong bg-[var(--surface-2)] px-2 py-0.5 text-[11.5px] text-ink">{name}<button type="button" disabled={disabled} aria-label={t("移除 {name}", { name })} className="rounded p-0.5 text-ink-faint hover:text-ink disabled:opacity-50" onClick={() => toggle(name)}><X className="h-3 w-3" aria-hidden="true" /></button></span>)}
        </div>
      ) : null}
      <div id={id} role="group" aria-label={label} className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-line bg-[var(--surface-2)] p-2">
        {missingSelected.map((name) => <button key={name} type="button" disabled={disabled} aria-pressed className="rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11.5px] text-warning-text" title={t("原应用不可用，点击移除")} onClick={() => toggle(name)}>{name} · {t("不可用")}</button>)}
        {candidates.map((process) => <button key={process.name} type="button" disabled={disabled} aria-pressed={false} className="rounded-md border border-line-strong bg-[var(--surface-1)] px-2 py-0.5 text-[11.5px] text-ink-muted transition-colors hover:border-primary/40 hover:text-ink disabled:opacity-50" onClick={() => toggle(process.name)}>{process.name}{process.active ? t("（正在播放）") : ""}</button>)}
        {!processesQuery.isLoading && !processesQuery.isError && candidates.length === 0 && missingSelected.length === 0 ? <span className="text-[11.5px] text-ink-faint">{processes.length === 0 ? t("未检测到正在播放声音的应用。") : t("已选择全部应用")}</span> : null}
      </div>
      {processesQuery.isLoading ? <p className="flex items-center gap-1.5 text-[11.5px] text-ink-faint"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("正在读取应用列表…")}</p> : processesQuery.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text"><span>{t("读取应用列表失败：{error}", { error: toErrorMessage(processesQuery.error) })}</span><Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => void processesQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-medium text-ink-muted">{t("排除应用")}</span>
        {exclude.length > 0 ? <div className="flex flex-wrap gap-1.5">{exclude.map((name) => <span key={name} className="inline-flex items-center gap-1 rounded-md border border-line-strong bg-[var(--surface-2)] px-2 py-0.5 text-[11.5px] text-ink-muted">{name}<button type="button" disabled={disabled} aria-label={t("取消排除 {name}", { name })} className="rounded p-0.5 text-ink-faint hover:text-ink disabled:opacity-50" onClick={() => removeExclude(name)}><X className="h-3 w-3" aria-hidden="true" /></button></span>)}</div> : null}
        <Select value="" disabled={disabled || processesQuery.isLoading || processes.length === 0} onValueChange={(name) => { if (name && !exclude.includes(name)) onExcludeChange([...exclude, name]); }}>
          <SelectTrigger aria-label={t("添加排除应用")} className="h-8 w-full max-w-[260px] text-[12px]"><SelectValue placeholder={t("选择要排除的应用")} /></SelectTrigger>
          <SelectContent>{processes.filter((process) => !exclude.includes(process.name)).map((process) => <SelectItem key={process.name} value={process.name}>{process.name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
    </div>
  );
}
export interface AudioProcessSelectProps {
  id: string; label: string; value: string | null; disabled?: boolean; onChange: (processName: string | null) => void;
}
/** 应用进程下拉：列出带音频会话的进程，支持手动刷新。 */
export function AudioProcessSelect({ id, label, value, disabled = false, onChange }: AudioProcessSelectProps) {
  const { t } = useI18n();
  const processesQuery = useQuery({ queryKey: ["audio-processes"], queryFn: listAudioProcesses });
  const byName = new Map<string, { name: string; pid: number; active: boolean }>();
  for (const process of processesQuery.data ?? []) {
    const existing = byName.get(process.name);
    if (!existing || (!existing.active && process.active)) byName.set(process.name, process);
  }
  const processes = [...byName.values()].sort((left, right) => Number(right.active) - Number(left.active) || left.name.localeCompare(right.name));
  const configuredMissing = value !== null && value !== "" && !processesQuery.isLoading && !processesQuery.isError && !byName.has(value);
  const triggerDisabled = disabled || processesQuery.isLoading || processesQuery.isError;
  const handleChange = (next: string) => {
    const processName = next === "" ? null : next;
    if (processName !== value) onChange(processName);
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] text-ink-muted" aria-label={t("刷新应用列表")} onClick={() => void processesQuery.refetch()} disabled={processesQuery.isFetching} aria-busy={processesQuery.isFetching}><RefreshCw className={processesQuery.isFetching ? "animate-spin" : undefined} aria-hidden="true" />{t("刷新")}</Button>
      </div>
      <Select value={value ?? ""} disabled={triggerDisabled} onValueChange={handleChange}>
        <SelectTrigger id={id} aria-label={label}><SelectValue placeholder={t("选择应用")} /></SelectTrigger>
        <SelectContent>
          {configuredMissing && value ? <SelectItem value={value} disabled>{t("原应用不可用")}</SelectItem> : null}
          {processes.map((process) => <SelectItem key={process.name} value={process.name}>{process.name}{process.active ? t("（正在播放）") : ""}</SelectItem>)}
        </SelectContent>
      </Select>
      {processesQuery.isLoading ? <p className="flex items-center gap-1.5 text-[11.5px] text-ink-faint"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("正在读取应用列表…")}</p> : processesQuery.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text"><span>{t("读取应用列表失败：{error}", { error: toErrorMessage(processesQuery.error) })}</span><Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => void processesQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
      ) : processes.length === 0 ? <p className="text-[11.5px] text-ink-faint">{t("未检测到正在播放声音的应用。")}</p> : null}
    </div>
  );
}
