import { useQuery } from "@tanstack/react-query";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { listAudioDevices } from "@/lib/api/session";
import { AUDIO_SOURCE_OPTIONS } from "@/lib/icons";
import type { AudioSourceKind, AudioSettings } from "@/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { NumberSliderField } from "@/components/settings/NumberSliderField";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { usePatchSettings } from "../useSettings";

const DEFAULT_DEVICE_VALUE = "default";

export interface AudioSectionProps {
  value: AudioSettings;
}

/** 音频来源、输入设备与 VAD 分段参数：所有修改经防抖/即时补丁自动保存。 */
export function AudioSection({ value }: AudioSectionProps) {
  const patch = usePatchSettings();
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

  const handleSourceChange = (source: AudioSourceKind) => {
    void patch({ audio: { source, deviceId: null } });
  };

  const handleDeviceChange = (next: string) => {
    const deviceId = next === DEFAULT_DEVICE_VALUE ? null : next;
    if (deviceId === value.deviceId) return;
    void patch({ audio: { deviceId } });
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <SegmentedField
          label="音频来源"
          labelId="settings-audio-source-label"
          value={value.source}
          options={AUDIO_SOURCE_OPTIONS}
          onChange={handleSourceChange}
        />

        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-audio-device">输入设备</Label>
          <Select
            value={selectedDeviceValue}
            disabled={deviceSelectDisabled}
            onValueChange={handleDeviceChange}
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
            <p className="flex items-center gap-1.5 text-[11.5px] text-ink-faint">
              <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
              正在读取音频设备…
            </p>
          ) : devicesQuery.isError ? (
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text">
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
            <p className="text-[11.5px] text-ink-faint">未检测到可用设备，将使用系统默认设备。</p>
          ) : null}
        </div>
      </div>

      <div className="grid gap-x-8 gap-y-5 border-t border-line pt-5 sm:grid-cols-2">
        <NumberSliderField
          label="静音结束时长"
          value={value.silenceMs}
          min={150}
          max={3000}
          step={50}
          unit="ms"
          hint="静音持续超过该时长后，判定一段语音结束。"
          onCommit={(silenceMs) => patch({ audio: { silenceMs } })}
        />
        <NumberSliderField
          label="最短语音时长"
          value={value.minSpeechMs}
          min={100}
          max={3000}
          step={50}
          unit="ms"
          hint="短于该时长的语音片段会被忽略，用于过滤噪声。"
          onCommit={(minSpeechMs) => patch({ audio: { minSpeechMs } })}
        />
        <NumberSliderField
          label="最长分段时长"
          value={value.maxSegmentMs}
          min={1000}
          max={15000}
          step={100}
          unit="ms"
          hint="连续语音达到该时长会强制切分，避免字幕延迟过大。"
          onCommit={(maxSegmentMs) => patch({ audio: { maxSegmentMs } })}
        />
        <NumberSliderField
          label="语音检测阈值"
          value={value.threshold}
          min={0.001}
          max={0.2}
          step={0.001}
          decimals={3}
          hint="音量低于该阈值视为静音；环境噪声较大时可适当调高。"
          onCommit={(threshold) => patch({ audio: { threshold } })}
        />
      </div>
    </div>
  );
}
