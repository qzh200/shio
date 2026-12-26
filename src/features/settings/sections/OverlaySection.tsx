import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Eye, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { setOverlayPreset, toggleOverlay } from "@/lib/api/overlay";
import type { OverlayContrast, OverlayPreset, OverlaySettings } from "@/types";
import { Button } from "@/components/ui/button";
import { NumberSliderField } from "@/components/settings/NumberSliderField";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { SwitchRow } from "@/components/settings/SwitchRow";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "../useSettings";

const CONTRAST_OPTIONS: ReadonlyArray<{ value: OverlayContrast; label: string }> = [
  { value: "normal", label: "标准" },
  { value: "high", label: "高对比" },
];

const PRESET_OPTIONS: ReadonlyArray<{ value: OverlayPreset; label: string }> = [
  { value: "top-center", label: "顶部居中" },
  { value: "bottom-center", label: "底部居中" },
  { value: "top-right", label: "右上角" },
];

export interface OverlaySectionProps {
  value: OverlaySettings;
}

/** 悬浮窗外观与交互：每次调整经防抖补丁自动保存，后端立即应用到悬浮窗预览。 */
export function OverlaySection({ value }: OverlaySectionProps) {
  const queryClient = useQueryClient();
  const patch = usePatchSettings();
  const [toggling, setToggling] = useState(false);
  const [presetting, setPresetting] = useState<OverlayPreset | null>(null);

  const handleToggle = async () => {
    if (toggling) return;
    setToggling(true);
    try {
      await toggleOverlay();
    } catch (error) {
      toast.error(`切换悬浮窗失败：${toErrorMessage(error)}`);
    } finally {
      setToggling(false);
    }
  };

  const handlePreset = async (preset: OverlayPreset) => {
    if (presetting !== null) return;
    setPresetting(preset);
    try {
      const saved = await setOverlayPreset(preset);
      queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
    } catch (error) {
      toast.error(`调整悬浮窗位置失败：${toErrorMessage(error)}`);
    } finally {
      setPresetting(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        <NumberSliderField
          label="不透明度"
          value={value.opacity}
          min={0.2}
          max={1}
          step={0.01}
          decimals={2}
          hint="范围 0.2 – 1.0。"
          onCommit={(opacity) => patch({ overlay: { opacity } })}
        />
        <NumberSliderField
          label="字号"
          value={value.fontSize}
          min={14}
          max={48}
          step={1}
          unit="px"
          onCommit={(fontSize) => patch({ overlay: { fontSize } })}
        />
        <NumberSliderField
          label="最大行数"
          value={value.maxLines}
          min={1}
          max={8}
          step={1}
          unit="行"
          onCommit={(maxLines) => patch({ overlay: { maxLines } })}
        />
        <NumberSliderField
          label="宽度"
          value={value.width}
          min={320}
          max={2400}
          step={20}
          unit="px"
          hint="范围 320–2400 px。"
          onCommit={(width) => patch({ overlay: { width } })}
        />
        <NumberSliderField
          label="高度"
          value={value.height}
          min={120}
          max={1200}
          step={10}
          unit="px"
          hint="范围 120–1200 px。"
          onCommit={(height) => patch({ overlay: { height } })}
        />
      </div>

      <div className="grid gap-5 border-t border-line pt-5 sm:grid-cols-2">
        <SegmentedField
          label="对比度"
          labelId="settings-overlay-contrast-label"
          value={value.contrast}
          options={CONTRAST_OPTIONS}
          hint="高对比模式提高字幕与背景的区分度，立即生效。"
          onChange={(contrast) => void patch({ overlay: { contrast } })}
        />

        <div className="flex flex-col gap-2">
          <span id="settings-overlay-preset-label" className="text-xs font-medium text-ink-muted">
            位置预设
          </span>
          <div
            role="group"
            aria-labelledby="settings-overlay-preset-label"
            className="flex flex-wrap items-center gap-2"
          >
            {PRESET_OPTIONS.map((option) => (
              <Button
                key={option.value}
                variant="outline"
                size="sm"
                className="rounded-lg"
                disabled={presetting !== null}
                aria-busy={presetting === option.value}
                onClick={() => void handlePreset(option.value)}
              >
                {presetting === option.value ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : null}
                {option.label}
              </Button>
            ))}
          </div>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">
            把悬浮窗贴靠到当前显示器的预设位置，点击后立即生效。
          </p>
        </div>
      </div>

      <div className="grid gap-2.5 border-t border-line pt-5 md:grid-cols-3">
        <SwitchRow
          id="settings-overlay-show-original"
          label="显示原文"
          description="在译文下方同时显示识别出的原文。"
          checked={value.showOriginal}
          onCheckedChange={(showOriginal) => void patch({ overlay: { showOriginal } })}
        />
        <SwitchRow
          id="settings-overlay-click-through"
          label="点击穿透"
          description="开启后鼠标事件穿过悬浮窗，适合纯观看场景。"
          checked={value.clickThrough}
          onCheckedChange={(clickThrough) => void patch({ overlay: { clickThrough } })}
        />
        <SwitchRow
          id="settings-overlay-locked"
          label="锁定位置"
          description="锁定后无法拖动悬浮窗位置。"
          checked={value.locked}
          onCheckedChange={(locked) => void patch({ overlay: { locked } })}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
        <Button
          variant="outline"
          onClick={() => void handleToggle()}
          disabled={toggling}
          aria-busy={toggling}
        >
          {toggling ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Eye aria-hidden="true" />
          )}
          显示/隐藏悬浮窗
        </Button>
        <span className="text-[11.5px] text-ink-faint">
          调整后悬浮窗外观立即生效；此按钮直接显示或隐藏悬浮窗。
        </span>
      </div>
    </div>
  );
}
