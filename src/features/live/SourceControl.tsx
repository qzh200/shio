import { Lock, Mic, MonitorSpeaker, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AudioDeviceInfo, AudioSettings, AudioSourceKind } from "@/types";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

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
  const selectedDevice =
    devices.find((device) => device.id === audio?.deviceId) ??
    devices.find((device) => device.isDefault) ??
    devices[0] ??
    null;
  const selectedId = selectedDevice?.id ?? "";

  const placeholder = !audio
    ? settingsError
      ? "设置加载失败"
      : "加载设置…"
    : devicesLoading
      ? "正在加载设备…"
      : devices.length === 0
        ? "未检测到可用设备"
        : "选择设备";

  const selectDisabled = disabled || !audio || devicesLoading || devices.length === 0;
  const showHint = Boolean(disabled && disabledHint);

  const controls = (
    <div className="flex flex-wrap items-end gap-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-medium text-muted-foreground">音频来源</span>
        <div
          role="group"
          aria-label="音频来源"
          className="inline-flex rounded-[10px] border border-border/70 bg-foreground/5 p-1"
        >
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
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:cursor-not-allowed",
                  active
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                  disabled && !active && "opacity-55",
                  disabled && active && "opacity-75",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex min-w-[190px] flex-1 flex-col gap-1.5">
        <span className="text-[11px] font-medium text-muted-foreground">输入设备</span>
        <Select
          value={selectedId}
          disabled={selectDisabled}
          onValueChange={(value) => {
            if (audio && value && value !== selectedId) onDeviceChange(value);
          }}
        >
          <SelectTrigger aria-label="输入设备" className="h-10">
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
      </div>
    </div>
  );

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {showHint ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              tabIndex={0}
              aria-label={disabledHint}
              className="w-fit rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
            >
              {controls}
            </div>
          </TooltipTrigger>
          <TooltipContent>{disabledHint}</TooltipContent>
        </Tooltip>
      ) : (
        controls
      )}
      {showHint ? (
        <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Lock className="h-3 w-3" aria-hidden="true" />
          {disabledHint}
        </span>
      ) : null}
    </div>
  );
}
