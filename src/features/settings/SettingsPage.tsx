import { useEffect, useRef, useState, type ReactNode } from "react";
import { Info, LoaderCircle, RefreshCw, RotateCcw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { SETTINGS_SECTION_ICONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { SETTINGS_SECTION_LABELS, type SettingsSectionId } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type { Settings, SettingsResetSection } from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { Button } from "@/components/ui/button";
import { BusyButton, ConfirmDialog } from "@/components/settings/fields";
import { AboutSection } from "./sections/AboutSection";
import { AppearanceSection } from "./sections/AppearanceSection";
import { AsrSection } from "./sections/AsrSection";
import { AudioSection } from "./sections/AudioSection";
import { BackupSection } from "./sections/BackupSection";
import { DataPrivacySection } from "./sections/DataPrivacySection";
import { NetworkSection } from "./sections/NetworkSection";
import { OverlaySection } from "./sections/OverlaySection";
import { ShortcutsSection } from "./sections/ShortcutsSection";
import { TranslationSection } from "./sections/TranslationSection";
import { useRequest } from "./helpers";
import { useResetSettingsSection, useSettingsData, useSettingsSaveStatus } from "./useSettings";
const SECTION_DESCRIPTIONS: Record<SettingsSectionId, string> = {
  audio: "配置音频输入与语音分段。", asr: "配置语音识别方式与模型。", translation: "配置翻译方式并验证连接。", network: "配置应用访问网络的方式。", overlay: "调整悬浮字幕窗的外观与交互。",
  appearance: "调整界面外观与窗口行为。", shortcuts: "管理全局与窗口内快捷键。", privacy: "管理历史记录、隐私模式与数据占用。", backup: "配置加密备份与恢复。", about: "查看版本更新、使用引导与恢复默认设置。", };
const isResettableSection = (id: SettingsSectionId): id is SettingsResetSection => id !== "about" && id !== "backup";
const SECTIONS: Record<SettingsSectionId, (settings: Settings, running: boolean) => ReactNode> = {
  audio: (settings, running) => <AudioSection value={settings.audio} provider={settings.asr.provider} running={running} keepAudio={settings.history.enabled && settings.history.keepAudio} />, asr: (settings) => <AsrSection settings={settings} />, translation: (settings) => <TranslationSection settings={settings} />, network: (settings) => <NetworkSection value={settings.proxy} />,
  overlay: (settings) => <OverlaySection value={settings.overlay} theme={settings.general.theme} />, appearance: (settings) => <AppearanceSection value={settings.general} />,
  shortcuts: (settings) => <ShortcutsSection value={settings.general.shortcuts} />, privacy: (settings, running) => <DataPrivacySection settings={settings} running={running} />, backup: (settings, running) => <BackupSection settings={settings} running={running} />, about: () => <AboutSection />, };
function SettingsLoading() {
  const { t } = useI18n();
  return <div className="flex h-full min-h-0 flex-col" aria-busy="true"><div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在加载设置…")}</div></div>;
}
function SettingsSection({ id, title, description, action, children }: { id: SettingsSectionId; title: string; description: string; action?: ReactNode; children: ReactNode }) {
  const titleId = `settings-${id}-title`, Icon = SETTINGS_SECTION_ICONS[id];
  return (
    <section id={`settings-${id}`} aria-labelledby={titleId} className="panel overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4"><div className="flex min-w-0 items-center gap-3"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-[var(--surface-2)] text-primary"><Icon className="h-[15px] w-[15px]" aria-hidden="true" /></span><div className="min-w-0"><h2 id={titleId} className="text-[14px] font-semibold leading-5 tracking-tight text-ink">{title}</h2><p className="mt-0.5 text-xs leading-5 text-ink-muted">{description}</p></div></div>{action ? <div className="ml-auto flex shrink-0 items-center">{action}</div> : null}</div>
      <div className="px-5 py-5">{children}</div></section>); }
export interface SettingsPageProps { section: SettingsSectionId }
/** 设置页（单分区 + 自动保存）：只渲染传入分区的 `.panel`，上方为会话进行中提示；分区导航在侧栏。 */
export function SettingsPage({ section }: SettingsPageProps) {
  const { t } = useI18n(), { data: settings, isError, isFetching, error, refetch } = useSettingsData(), { state: pipelineState, start, stop } = usePipeline();
  const running = pipelineState.running, resetSection = useResetSettingsSection(), saveStatus = useSettingsSaveStatus(), [resetTarget, setResetTarget] = useState<SettingsResetSection | null>(null);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const restartPending = running && (section === "audio" && pipelineState.pendingAudio || (section === "asr" || section === "network") && pipelineState.pendingAsr);
  const lastSavedAtRef = useRef(saveStatus.lastSavedAt);
  useEffect(() => {
    if (saveStatus.lastSavedAt === null || saveStatus.lastSavedAt === lastSavedAtRef.current) return;
    lastSavedAtRef.current = saveStatus.lastSavedAt;
    toast.success(t("已保存"), { id: "settings-saved", position: "bottom-right", duration: 2500 });
  }, [saveStatus.lastSavedAt, t]);
  const { busy: restarting, run: runRestart } = useRequest(), { busy: resetting, run: runReset } = useRequest();
  const handleRestartSession = () => runRestart(async () => {
    const config = pipelineState.effective;
    await stop();
    await start(false, config?.saveHistory === false ? { saveHistory: false } : undefined);
    toast.success(t("会话已重启"));
    setConfirmRestart(false);
  }, { prefix: "重启会话失败" });
  const handleConfirmResetSection = () => {
    if (resetTarget === null) return;
    void runReset(async () => { if (await resetSection(resetTarget)) { toast.success(t("已恢复「{section}」默认设置", { section: t(SETTINGS_SECTION_LABELS[resetTarget]) })); setResetTarget(null); } });
  };
  const resetDescription = resetTarget ? (() => {
    const detail = resetTarget === "asr" || resetTarget === "translation" ? t("该分区的自定义配置与已保存的 API 密钥都会重置") : resetTarget === "privacy" ? t("该分区的自定义配置都会重置，历史数据库加密状态保持不变") : t("该分区的自定义配置都会重置");
    return t("确定恢复「{section}」的默认设置吗？{detail}，且无法撤销。", { section: t(SETTINGS_SECTION_LABELS[resetTarget]), detail });
  })() : "";
  if (!settings) {
    if (isError) return (<div className="flex h-full min-h-0 flex-col"><div className="flex min-h-0 flex-1 items-start px-6 pb-5 pt-4"><div role="alert" className="panel w-full max-w-lg p-5">
        <div className="flex items-start gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span><div className="min-w-0 space-y-1"><p className="text-[13px] font-semibold text-ink">{t("无法加载设置")}</p><p className="break-words text-xs leading-relaxed text-ink-muted">{toErrorMessage(error)}</p></div></div>
        <Button className="mt-4" variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching} aria-busy={isFetching}><RefreshCw className={isFetching ? "animate-spin" : undefined} aria-hidden="true" />{t("重试")}</Button></div></div></div>);
    return <SettingsLoading />;
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-4"><div className="flex w-full max-w-[960px] min-w-0 flex-col gap-4">
        <div className="relative flex flex-wrap items-start justify-between gap-2">
          {restartPending ? <div role="status" className="flex min-w-0 flex-1 items-start gap-2.5 rounded-xl border border-warning/25 bg-warning/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-warning-text"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><p className="min-w-0 flex-1">{t("更改已保存，将在下次会话生效。")}</p><BusyButton variant="outline" size="sm" className="h-6 shrink-0 px-2 text-[11px]" icon={RefreshCw} busy={restarting} onClick={() => setConfirmRestart(true)}>{t("重启会话应用")}</BusyButton></div> : null}
          {saveStatus.pending > 0 ? <span role="status" className={cn("flex shrink-0 items-center gap-1.5 text-[11.5px] leading-4 text-ink-faint", restartPending ? "self-center" : "absolute right-0 top-0")}><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("保存中…")}</span> : null}
        </div>
        <SettingsSection id={section} title={t(SETTINGS_SECTION_LABELS[section])} description={t(SECTION_DESCRIPTIONS[section])} action={isResettableSection(section) ? <BusyButton variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" icon={RotateCcw} onClick={() => setResetTarget(section)}>{t("恢复本节默认")}</BusyButton> : undefined}>{SECTIONS[section](settings, running)}</SettingsSection>
      </div></div>
      <ConfirmDialog open={confirmRestart} title={t("结束当前会话并开始新会话？")} description={t("新会话会应用已保存的设置；当前会话会先结束。")} confirmLabel={t("重启会话应用")} icon={RefreshCw} busy={restarting} onCancel={() => setConfirmRestart(false)} onConfirm={handleRestartSession} />
      <ConfirmDialog open={resetTarget !== null} title={t("恢复本节默认")} description={resetDescription} confirmLabel={t("确认恢复")} icon={RotateCcw} busy={resetting} onCancel={() => setResetTarget(null)} onConfirm={handleConfirmResetSection} /></div>);
}
