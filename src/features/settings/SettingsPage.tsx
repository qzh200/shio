import { useState, type ReactNode } from "react";
import { Info, LoaderCircle, RefreshCw, RotateCcw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { SETTINGS_SECTION_ICONS } from "@/lib/icons";
import { SETTINGS_GROUPS, SETTINGS_SECTION_LABELS, type SettingsSectionId } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type { Settings, SettingsResetSection } from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { Button } from "@/components/ui/button";
import { BusyButton, ConfirmDialog } from "@/components/settings/fields";
import { AboutDataSection } from "./sections/AboutDataSection";
import { AppearanceSection } from "./sections/AppearanceSection";
import { AsrSection } from "./sections/AsrSection";
import { AudioSection } from "./sections/AudioSection";
import { OverlaySection } from "./sections/OverlaySection";
import { ShortcutsSection } from "./sections/ShortcutsSection";
import { TranslationSection } from "./sections/TranslationSection";
import { useResetSettingsSection, useSettingsData } from "./useSettings";
const SECTION_DESCRIPTIONS: Record<SettingsSectionId, string> = {
  audio: "选择采集来源、输入设备与语音分段参数。",
  asr: "选择本地 Whisper 或 OpenAI 兼容识别服务。",
  translation: "配置翻译服务商、源语言与目标语言，并试译验证连接。",
  overlay: "调整悬浮字幕窗的外观与交互方式，修改后立即生效。",
  appearance: "设置外观主题、主窗口尺寸、关闭行为与开机启动。",
  shortcuts: "自定义全局快捷键，查看窗口内固定快捷键。",
  about: "查看应用信息与数据占用，检查更新、导出诊断信息或恢复默认设置。",
};
/** 会话进行中提示：即时生效项与下次会话生效项的区分。 */
export const RUNNING_NOTICE = "会话进行中：悬浮窗外观、主题与窗口尺寸立即生效，其余设置下次开始会话时生效";
const SECTIONS: Record<SettingsSectionId, (settings: Settings, running: boolean) => ReactNode> = {
  audio: (settings) => <AudioSection value={settings.audio} />,
  asr: (settings) => <AsrSection settings={settings} />,
  translation: (settings) => <TranslationSection settings={settings} />,
  overlay: (settings) => <OverlaySection value={settings.overlay} />,
  appearance: (settings) => <AppearanceSection value={settings.general} />,
  shortcuts: (settings) => <ShortcutsSection value={settings.general.shortcuts} />,
  about: (_, running) => <AboutDataSection running={running} />,
};
function SettingsLoading() {
  return <div className="flex min-h-0 flex-1 flex-col" aria-busy="true"><div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />正在加载设置…</div></div>;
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
export interface SettingsPageProps { section: SettingsSectionId; onSelectSection: (section: SettingsSectionId) => void }
/** 设置分区导航：页内两栏左侧，分组与激活态与侧栏一致。 */
function SettingsNav({ section, onSelectSection }: SettingsPageProps) {
  return (
    <nav aria-label="设置分区" data-testid="settings-section-nav" className="flex w-[176px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-line px-3 py-4">
      {SETTINGS_GROUPS.map((group) => (
        <div key={group.label} className="flex flex-col gap-0.5 pb-2 last:pb-0">
          <span className="px-2 pb-1 text-[11px] font-medium leading-4 text-ink-faint">{group.label}</span>
          {group.sections.map((id) => {
            const Icon = SETTINGS_SECTION_ICONS[id], current = id === section;
            return (
              <button key={id} type="button" aria-current={current ? "page" : undefined} onClick={() => onSelectSection(id)} className={cn("group relative flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] font-medium outline-none transition-[background-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-ring/70", current ? "bg-[var(--surface-2)] text-ink" : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink")}>
                {current ? <span aria-hidden="true" className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-primary" /> : null}
                <Icon className={cn("h-[15px] w-[15px] shrink-0", current ? "text-primary" : "text-ink-faint group-hover:text-ink")} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{SETTINGS_SECTION_LABELS[id]}</span>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
/** 设置页（页内分区导航 + 自动保存）：只渲染传入分区的 `.panel`，上方为会话进行中提示。 */
export function SettingsPage({ section, onSelectSection }: SettingsPageProps) {
  const { data: settings, isError, isFetching, error, refetch } = useSettingsData();
  const { state: pipelineState } = usePipeline();
  const running = pipelineState.running, resetSection = useResetSettingsSection();
  const [resetTarget, setResetTarget] = useState<SettingsResetSection | null>(null), [resetting, setResetting] = useState(false);
  const handleConfirmResetSection = async () => {
    if (!resetTarget || resetting) return;
    const target = resetTarget;
    setResetting(true);
    try {
      if (await resetSection(target)) { toast.success(`已恢复「${SETTINGS_SECTION_LABELS[target]}」默认设置`); setResetTarget(null); }
    } finally { setResetting(false); }
  };
  const resetDescription = resetTarget ? `确定恢复「${SETTINGS_SECTION_LABELS[resetTarget]}」的默认设置吗？${resetTarget === "asr" || resetTarget === "translation" ? "该分区的自定义配置与已保存的 API 密钥都会重置" : "该分区的自定义配置都会重置"}，且无法撤销。` : "";
  return (
    <div className="flex h-full min-h-0">
      <SettingsNav section={section} onSelectSection={onSelectSection} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!settings ? (isError ? (
          <div className="flex min-h-0 flex-1 flex-col"><div className="flex min-h-0 flex-1 items-start px-6 pb-5 pt-4"><div role="alert" className="panel w-full max-w-lg p-5">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive-text"><TriangleAlert className="h-4 w-4" aria-hidden="true" /></span>
              <div className="min-w-0 space-y-1"><p className="text-[13px] font-semibold text-ink">无法加载设置</p><p className="break-words text-xs leading-relaxed text-ink-muted">{toErrorMessage(error)}</p></div>
            </div>
            <Button className="mt-4" variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching} aria-busy={isFetching}><RefreshCw className={isFetching ? "animate-spin" : undefined} aria-hidden="true" />重试</Button>
          </div></div></div>
        ) : <SettingsLoading />) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-4"><div className="flex w-full max-w-[960px] min-w-0 flex-col gap-4">
            {running ? <div role="status" className="flex items-start gap-2.5 rounded-xl border border-warning/25 bg-warning/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-warning-text"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><p>{RUNNING_NOTICE}</p></div> : null}
            <SettingsSection id={section} title={SETTINGS_SECTION_LABELS[section]} description={SECTION_DESCRIPTIONS[section]} action={section !== "about" ? <BusyButton variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" icon={RotateCcw} onClick={() => setResetTarget(section)}>恢复本节默认</BusyButton> : undefined}>{SECTIONS[section](settings, running)}</SettingsSection>
          </div></div>
        )}
      </div>
      <ConfirmDialog open={resetTarget !== null} title="恢复本节默认" description={resetDescription} confirmLabel="确认恢复" icon={RotateCcw} busy={resetting} onCancel={() => setResetTarget(null)} onConfirm={handleConfirmResetSection} />
    </div>
  );
}
