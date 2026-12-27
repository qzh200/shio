import { useState, type ReactNode } from "react";
import { Check, Info, LoaderCircle, RefreshCw, RotateCcw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { SETTINGS_SECTION_ICONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { SETTINGS_SECTION_LABELS, type SettingsSectionId } from "@/lib/navigation";
import { RUNNING_NOTICE } from "@/lib/pipeline-status";
import type { Settings, SettingsResetSection } from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { startSession, stopSession } from "@/lib/api/session";
import { Button } from "@/components/ui/button";
import { BusyButton, ConfirmDialog } from "@/components/settings/fields";
import { AboutSection } from "./sections/AboutSection";
import { AppearanceSection } from "./sections/AppearanceSection";
import { AsrSection } from "./sections/AsrSection";
import { AudioSection } from "./sections/AudioSection";
import { BackupSyncSection } from "./sections/BackupSyncSection";
import { DataPrivacySection } from "./sections/DataPrivacySection";
import { NetworkSection } from "./sections/NetworkSection";
import { OverlaySection } from "./sections/OverlaySection";
import { PresetsSection } from "./sections/PresetsSection";
import { ShortcutsSection } from "./sections/ShortcutsSection";
import { TranslationSection } from "./sections/TranslationSection";
import { useResetSettingsSection, useSettingsData, useSettingsSaveStatus } from "./useSettings";
const SECTION_DESCRIPTIONS: Record<SettingsSectionId, string> = {
  audio: "配置音频输入与语音分段。",
  asr: "配置语音识别方式与模型。",
  translation: "配置翻译方式并验证连接。",
  network: "配置应用访问网络的方式。",
  overlay: "调整悬浮字幕窗的外观与交互。",
  presets: "管理场景预设与前台应用自动切换规则。",
  appearance: "调整界面外观与窗口行为。",
  shortcuts: "管理全局与窗口内快捷键。",
  privacy: "管理历史记录、隐私模式与数据占用。",
  sync: "配置加密备份、恢复与多设备同步。",
  about: "查看版本更新、使用引导与恢复默认设置。",
};
/** 会话进行中提示只在这些分区展示（与运行中会话直接相关的设置）。 */
const RUNNING_NOTICE_SECTIONS: ReadonlyArray<SettingsSectionId> = ["audio", "asr", "translation", "network", "overlay", "presets"];
/** 关于分区没有可重置的设置项。 */
function resetSectionFor(section: SettingsSectionId): SettingsResetSection | null {
  return section === "about" ? null : section;
}
const SECTIONS: Record<SettingsSectionId, (settings: Settings, running: boolean) => ReactNode> = {
  audio: (settings, running) => <AudioSection value={settings.audio} running={running} />,
  asr: (settings) => <AsrSection settings={settings} />,
  translation: (settings) => <TranslationSection settings={settings} />,
  network: (settings) => <NetworkSection value={settings.proxy} />,
  overlay: (settings) => <OverlaySection value={settings.overlay} theme={settings.general.theme} />,
  presets: (settings) => <PresetsSection value={settings.general} glossaryProfiles={settings.translation.glossaryProfiles} />,
  appearance: (settings) => <AppearanceSection value={settings.general} />,
  shortcuts: (settings) => <ShortcutsSection value={settings.general.shortcuts} />,
  privacy: (settings, running) => <DataPrivacySection settings={settings} running={running} />,
  sync: (settings, running) => <BackupSyncSection settings={settings} running={running} />,
  about: () => <AboutSection />,
};
function SettingsLoading() {
  const { t } = useI18n();
  return <div className="flex h-full min-h-0 flex-col" aria-busy="true"><div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在加载设置…")}</div></div>;
}
function SettingsSection({ id, title, description, action, children }: { id: SettingsSectionId; title: string; description: string; action?: ReactNode; children: ReactNode }) {
  const titleId = `settings-${id}-title`, Icon = SETTINGS_SECTION_ICONS[id];
  return (
    <section id={`settings-${id}`} aria-labelledby={titleId} className="panel overflow-hidden">
      <div className="border-b border-line px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-[var(--surface-2)] text-primary"><Icon className="h-[15px] w-[15px]" aria-hidden="true" /></span>
            <div className="min-w-0"><h2 id={titleId} className="text-[14px] font-semibold leading-5 tracking-tight text-ink">{title}</h2><p className="mt-0.5 text-xs leading-5 text-ink-muted">{description}</p></div>
          </div>
          {action ? <div className="ml-auto flex shrink-0 items-center">{action}</div> : null}
        </div>
      </div>
      <div className="px-5 py-5">{children}</div>
    </section>
  );
}
export interface SettingsPageProps { section: SettingsSectionId }
/** 设置页（单分区 + 自动保存）：只渲染传入分区的 `.panel`，上方为会话进行中提示；分区导航在侧栏。 */
export function SettingsPage({ section }: SettingsPageProps) {
  const { t } = useI18n();
  const { data: settings, isError, isFetching, error, refetch } = useSettingsData();
  const { state: pipelineState } = usePipeline();
  const running = pipelineState.running, resetSection = useResetSettingsSection();
  const saveStatus = useSettingsSaveStatus();
  const [resetTarget, setResetTarget] = useState<SettingsSectionId | null>(null), [resetting, setResetting] = useState(false), [restarting, setRestarting] = useState(false);
  const handleRestartSession = async () => {
    if (restarting) return;
    setRestarting(true);
    try {
      await stopSession();
      await startSession();
      toast.success(t("会话已重启"));
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("重启会话失败"), error: toErrorMessage(error) }));
    } finally { setRestarting(false); }
  };
  const handleConfirmResetSection = async () => {
    if (!resetTarget || resetting) return;
    const target = resetSectionFor(resetTarget);
    if (!target) return;
    setResetting(true);
    try {
      if (await resetSection(target)) { toast.success(t("已恢复「{section}」默认设置", { section: t(SETTINGS_SECTION_LABELS[target]) })); setResetTarget(null); }
    } finally { setResetting(false); }
  };
  const resetDescription = resetTarget && resetSectionFor(resetTarget) ? (() => {
    const detail = resetTarget === "asr" || resetTarget === "translation"
      ? t("该分区的自定义配置与已保存的 API 密钥都会重置")
      : resetTarget === "privacy"
        ? t("该分区的自定义配置都会重置，历史数据库加密状态保持不变")
        : t("该分区的自定义配置都会重置");
    return t("确定恢复「{section}」的默认设置吗？{detail}，且无法撤销。", { section: t(SETTINGS_SECTION_LABELS[resetTarget]), detail });
  })() : "";
  if (!settings) {
    if (isError) return (
      <div className="flex h-full min-h-0 flex-col"><div className="flex min-h-0 flex-1 items-start px-6 pb-5 pt-4"><div role="alert" className="panel w-full max-w-lg p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span>
          <div className="min-w-0 space-y-1"><p className="text-[13px] font-semibold text-ink">{t("无法加载设置")}</p><p className="break-words text-xs leading-relaxed text-ink-muted">{toErrorMessage(error)}</p></div>
        </div>
        <Button className="mt-4" variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching} aria-busy={isFetching}><RefreshCw className={isFetching ? "animate-spin" : undefined} aria-hidden="true" />{t("重试")}</Button>
      </div></div></div>
    );
    return <SettingsLoading />;
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-4"><div className="flex w-full max-w-[960px] min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          {running && RUNNING_NOTICE_SECTIONS.includes(section) ? <div role="status" className="flex min-w-0 flex-1 items-start gap-2.5 rounded-xl border border-warning/25 bg-warning/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-warning-text"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><p className="min-w-0 flex-1">{t(RUNNING_NOTICE)}</p><BusyButton variant="outline" size="sm" className="h-6 shrink-0 px-2 text-[11px]" icon={RefreshCw} busy={restarting} onClick={() => void handleRestartSession()}>{t("重启会话应用")}</BusyButton></div> : <span />}
          {saveStatus.pending > 0 ? <span role="status" className="flex shrink-0 items-center gap-1.5 self-center text-[11.5px] text-ink-faint"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("保存中…")}</span> : saveStatus.lastSavedAt !== null ? <span role="status" className="flex shrink-0 items-center gap-1.5 self-center text-[11.5px] text-ink-faint"><Check className="h-3 w-3" aria-hidden="true" />{t("已保存")}</span> : null}
        </div>
        <SettingsSection id={section} title={t(SETTINGS_SECTION_LABELS[section])} description={t(SECTION_DESCRIPTIONS[section])} action={section !== "about" ? <BusyButton variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" icon={RotateCcw} onClick={() => setResetTarget(section)}>{t("恢复本节默认")}</BusyButton> : undefined}>{SECTIONS[section](settings, running)}</SettingsSection>
      </div></div>
      <ConfirmDialog open={resetTarget !== null} title={t("恢复本节默认")} description={resetDescription} confirmLabel={t("确认恢复")} icon={RotateCcw} busy={resetting} onCancel={() => setResetTarget(null)} onConfirm={handleConfirmResetSection} />
    </div>
  );
}
