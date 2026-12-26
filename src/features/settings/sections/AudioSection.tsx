import { useQuery } from "@tanstack/react-query";
import {
  LoaderCircle,
  Mic,
  MonitorSpeaker,
  RefreshCw,
  type LucideIcon,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { listAudioDevices } from "@/lib/api/session";
import { cn } from "@/lib/utils";
import type { AudioSettings, AudioSourceKind } from "@/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SliderField } from "./SliderField";

const DEFAULT_DEVICE_VALUE = "default";

const SOURCE_OPTIONS: ReadonlyArray<{
  value: AudioSourceKind;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "loopback", label: "系统声音", icon: MonitorSpeaker },
  { value: "microphone", label: "麦克风", icon: Mic },
];

export interface AudioSectionProps {
  value: AudioSettings;
  onChange: (next: AudioSettings) => void;
}

export function AudioSection({ value, onChange }: AudioSectionProps) {
  const devicesQuery = useQuery({
    queryKey: ["audio-devices", value.source],
    queryFn: () => listAudioDevices(value.source),
  });
  const devices = devicesQuery.data ?? [];
  const configuredMissing =
    value.deviceId !== null &&
    !devicesQuery.isLoading &&
    !devicesQuery.isError &&
    !devices.some((device) => device.id === value.deviceId);
  const selectedDeviceValue = value.deviceId ?? DEFAULT_DEVICE_VALUE;
  const deviceSelectDisabled = devicesQuery.isLoading || devicesQuery.isError;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <span
            id="settings-audio-source-label"
            className="text-[11px] font-medium text-muted-foreground"
          >
            音频来源
          </span>
          <div
            role="group"
            aria-labelledby="settings-audio-source-label"
            className="inline-flex w-fit rounded-[10px] border border-border/70 bg-foreground/5 p-1"
          >
            {SOURCE_OPTIONS.map((option) => {
              const active = value.source === option.value;
              const Icon = option.icon;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    if (!active) {
                      onChange({ ...value, source: option.value, deviceId: null });
                    }
                  }}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                    active
                      ? "bg-card text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-audio-device">输入设备</Label>
          <Select
            value={selectedDeviceValue}
            disabled={deviceSelectDisabled}
            onValueChange={(next) => {
              const deviceId = next === DEFAULT_DEVICE_VALUE ? null : next;
              if (deviceId !== value.deviceId) onChange({ ...value, deviceId });
            }}
          >
            <SelectTrigger id="settings-audio-device" aria-label="输入设备">
              <SelectValue placeholder="选择输入设备" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_DEVICE_VALUE}>系统默认设备</SelectItem>
              {configuredMissing && value.deviceId ? (
                <SelectItem value={value.deviceId} disabled>
                  原设备不可用
                </SelectItem>
              ) : null}
              {devices.map((device) => (
                <SelectItem key={device.id} value={device.id}>
                  {device.name}
                  {device.isDefault ? "（默认）" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {devicesQuery.isLoading ? (
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
              正在读取音频设备…
            </p>
          ) : devicesQuery.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-destructive-text">
              <span>读取音频设备失败：{toErrorMessage(devicesQuery.error)}</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => void devicesQuery.refetch()}
              >
                <RefreshCw aria-hidden="true" />
                重试
              </Button>
            </div>
          ) : devices.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              未检测到可用设备，将使用系统默认设备。
            </p>
          ) : null}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <SliderField
          label="静音判定时长"
          value={value.silenceMs}
          min={150}
          max={3000}
          step={50}
          onChange={(silenceMs) => onChange({ ...value, silenceMs })}
          formatValue={(next) => `${next} ms`}
          hint="静音持续超过该时长后，判定一段语音结束。"
        />
        <SliderField
          label="最短语音时长"
          value={value.minSpeechMs}
          min={100}
          max={3000}
          step={50}
          onChange={(minSpeechMs) => onChange({ ...value, minSpeechMs })}
          formatValue={(next) => `${next} ms`}
          hint="短于该时长的语音片段会被忽略，用于过滤噪声。"
        />
        <SliderField
          label="最长分段时长"
          value={value.maxSegmentMs}
          min={1000}
          max={15000}
          step={100}
          onChange={(maxSegmentMs) => onChange({ ...value, maxSegmentMs })}
          formatValue={(next) => `${next} ms`}
          hint="连续语音达到该时长会强制切分，避免字幕延迟过大。"
        />
        <SliderField
          label="语音检测阈值"
          value={value.threshold}
          min={0.001}
          max={0.2}
          step={0.001}
          onChange={(threshold) => onChange({ ...value, threshold })}
          formatValue={(next) => next.toFixed(3)}
          hint="音量低于该阈值视为静音；环境噪声较大时可适当调高。"
        />
      </div>
    </div>
  );
}
