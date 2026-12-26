import { Mic, MonitorSpeaker, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AudioDeviceInfo, AudioSettings, AudioSourceKind } from "@/types";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const SOURCE_OPTIONS: ReadonlyArray<{
  value: AudioSourceKind;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "loopback", label: "系统声音", icon: MonitorSpeaker },
  { value: "microphone", label: "麦克风", icon: Mic },
];

export interface SourceControlProps {
  audio?: AudioSettings;
  devices: AudioDeviceInfo[];
  devicesLoading: boolean;
  disabled: boolean;
  disabledHint?: string;
  settingsError?: boolean;
  onSourceChange: (source: AudioSourceKind) => void;
  onDeviceChange: (deviceId: string) => void;
  className?: string;
}

/** 实时页工具栏内的音频来源与输入设备选择器。 */
export function SourceControl({
  audio,
  devices,
  devicesLoading,
  disabled,
  disabledHint,
  settingsError = false,
  onSourceChange,
  onDeviceChange,
  className,
}: SourceControlProps) {
  const configuredDevice = audio?.deviceId
    ? (devices.find((device) => device.id === audio.deviceId) ?? null)
    : null;
  // 已保存的设备不在当前枚举结果中（例如设备被拔出）：不静默回退到默认设备，
  // 而是显示占位提示并允许用户从下拉列表重新选择以修复配置。
  const missingConfiguredDevice =
    Boolean(audio?.deviceId) && configuredDevice === null && !devicesLoading && devices.length > 0;
  const selectedDevice = missingConfiguredDevice
    ? null
    : (configuredDevice ?? devices.find((device) => device.isDefault) ?? devices[0] ?? null);
  const selectedId = selectedDevice?.id ?? "";

  const placeholder = !audio
    ? settingsError
      ? "设置加载失败"
      : "加载设置…"
    : devicesLoading
      ? "正在加载设备…"
      : missingConfiguredDevice
        ? "原设备不可用，请重新选择"
        : devices.length === 0
          ? "未检测到可用设备"
          : "选择设备";

  const selectDisabled = disabled || !audio || devicesLoading || devices.length === 0;

  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2", className)}>
      <div role="group" aria-label="音频来源" className="segmented shrink-0">
        {SOURCE_OPTIONS.map((option) => {
          const active = audio?.source === option.value;
          const Icon = option.icon;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              disabled={disabled || !audio}
              onClick={() => onSourceChange(option.value)}
              className="segmented-item"
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {option.label}
            </button>
          );
        })}
      </div>

      <Select
        value={selectedId}
        disabled={selectDisabled}
        onValueChange={(value) => {
          // 选中项缺省时 selectedId 为空，任何有效选项都应写回设置以修复配置。
          if (audio && value && value !== selectedId) onDeviceChange(value);
        }}
      >
        <SelectTrigger aria-label="输入设备" className="h-8 min-w-[200px] max-w-[340px] flex-1">
          <SelectValue placeholder={placeholder}>{selectedDevice?.name}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {devices.map((device) => (
            <SelectItem key={device.id} value={device.id}>
              {device.name}
              {device.isDefault ? "（默认）" : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {disabledHint ? (
        <span className="truncate text-[11px] text-muted-foreground/80">{disabledHint}</span>
      ) : null}
    </div>
  );
}
