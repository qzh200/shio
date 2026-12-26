import { useQuery } from "@tanstack/react-query";
import { LoaderCircle, RefreshCw } from "lucide-react";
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
