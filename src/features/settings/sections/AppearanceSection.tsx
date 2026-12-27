import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { CloseBehavior, GeneralSettings, ThemeMode } from "@/types";
import { SwitchRow } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { UI_LANGUAGE_OPTIONS } from "@/components/settings/options";
import { usePatchSettings } from "../useSettings";
const THEME_OPTIONS: ReadonlyArray<{ value: ThemeMode; label: string; icon: LucideIcon }> = [{ value: "system", label: "跟随系统", icon: Monitor }, { value: "light", label: "浅色", icon: Sun }, { value: "dark", label: "深色", icon: Moon }];
const CLOSE_BEHAVIOR_OPTIONS: ReadonlyArray<{ value: CloseBehavior; label: string }> = [{ value: "tray", label: "最小化到托盘" }, { value: "quit", label: "退出程序" }];
export interface AppearanceSectionProps { value: GeneralSettings }
/** 外观与行为：主题、界面语言、窗口行为与错误通知。 */
export function AppearanceSection({ value }: AppearanceSectionProps) {
  const { t } = useI18n();
  const patch = usePatchSettings();
  const commit = (next: Partial<GeneralSettings>) => void patch({ general: next });
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <SegmentedField label={t("外观主题")} labelId="settings-theme-label" value={value.theme} options={THEME_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("立即切换主窗口与悬浮窗主题。")} onChange={(theme) => commit({ theme })} />
        <SegmentedField label={t("界面语言")} labelId="settings-language-label" value={value.language} options={UI_LANGUAGE_OPTIONS.map((option) => ({ ...option }))} hint={t("立即切换界面文案语言。")} onChange={(language) => commit({ language })} />
      </div>
      <div className="grid items-start gap-4 border-t border-line pt-5 sm:grid-cols-2">
        <SegmentedField label={t("关闭主窗口时")} labelId="settings-close-behavior-label" value={value.closeBehavior} options={CLOSE_BEHAVIOR_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} hint={t("最小化到托盘后应用继续在后台运行并响应全局快捷键。")} onChange={(closeBehavior) => commit({ closeBehavior })} />
        <SwitchRow id="settings-appearance-launch-at-login" label={t("开机自动启动")} description={t("登录系统后自动启动 Shio 并驻留托盘。")} checked={value.launchAtLogin} onCheckedChange={(launchAtLogin) => commit({ launchAtLogin })} />
        <SwitchRow id="settings-appearance-notify-on-error" label={t("错误时发送系统通知")} description={t("会话出现识别或翻译错误时发送桌面通知。")} checked={value.notifyOnError} onCheckedChange={(notifyOnError) => commit({ notifyOnError })} />
      </div>
    </div>
  );
}
