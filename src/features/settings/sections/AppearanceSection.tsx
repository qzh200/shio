import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import type { CloseBehavior, GeneralSettings, ThemeMode } from "@/types";
import { NumberSliderField } from "@/components/settings/NumberSliderField";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { SwitchRow } from "@/components/settings/SwitchRow";
import { usePatchSettings } from "../useSettings";

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "system", label: "跟随系统", icon: Monitor },
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
];

const CLOSE_BEHAVIOR_OPTIONS: ReadonlyArray<{ value: CloseBehavior; label: string }> = [
  { value: "tray", label: "最小化到托盘" },
  { value: "quit", label: "退出程序" },
];

export interface AppearanceSectionProps {
  value: GeneralSettings;
}

/** 主题、主窗口尺寸、关闭行为与开机启动：全部即时/防抖自动保存。 */
export function AppearanceSection({ value }: AppearanceSectionProps) {
  const patch = usePatchSettings();

  return (
    <div className="flex flex-col gap-5">
      <SegmentedField
        label="外观主题"
        labelId="settings-theme-label"
        value={value.theme}
        options={THEME_OPTIONS}
        hint="立即切换主窗口与悬浮窗主题。"
        onChange={(theme) => void patch({ general: { theme } })}
      />

      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <span className="text-xs font-medium text-ink-muted">主窗口尺寸</span>
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberSliderField
            label="主窗口宽度"
            value={value.mainWindowWidth}
            min={720}
            max={2400}
            step={20}
            unit="px"
            hint="范围 720–2400 px。"
            onCommit={(mainWindowWidth) => patch({ general: { mainWindowWidth } })}
          />
          <NumberSliderField
            label="主窗口高度"
            value={value.mainWindowHeight}
            min={480}
            max={1600}
            step={10}
            unit="px"
            hint="范围 480–1600 px。"
            onCommit={(mainWindowHeight) => patch({ general: { mainWindowHeight } })}
          />
        </div>
        <p className="text-[11.5px] leading-relaxed text-ink-faint">
          调整后立即调整主窗口尺寸；直接拖动窗口边缘调整的尺寸也会被记住。
        </p>
      </div>

      <div className="grid items-start gap-4 border-t border-line pt-5 sm:grid-cols-2">
        <SegmentedField
          label="关闭主窗口时"
          labelId="settings-close-behavior-label"
          value={value.closeBehavior}
          options={CLOSE_BEHAVIOR_OPTIONS}
          hint="最小化到托盘后应用继续在后台运行并响应全局快捷键。"
          onChange={(closeBehavior) => void patch({ general: { closeBehavior } })}
        />
        <SwitchRow
          id="settings-appearance-launch-at-login"
          label="开机自动启动"
          description="登录系统后自动启动 Shio 并驻留托盘。"
          checked={value.launchAtLogin}
          onCheckedChange={(launchAtLogin) => void patch({ general: { launchAtLogin } })}
        />
      </div>
    </div>
  );
}
