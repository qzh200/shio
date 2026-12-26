import { useState } from "react";
import { Monitor, Moon, Pencil, Plus, Save, Sun, Trash2, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { AUDIO_SOURCE_OPTIONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { languageLabel, LANGUAGES } from "@/lib/languages";
import { ASR_LABELS, ASR_PROVIDER_OPTIONS, TRANSLATION_LABELS, TRANSLATION_PROVIDER_OPTIONS } from "@/lib/providers";
import type { AsrProviderKind, AudioSourceKind, CloseBehavior, GeneralSettings, OverlayStylePreset, ScenePreset, ThemeMode, TranslationProviderKind } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BusyButton, ConfirmDialog, Field, SwitchRow } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { OVERLAY_STYLE_PRESET_OPTIONS, UI_LANGUAGE_OPTIONS } from "@/components/settings/options";
import { usePatchSettings } from "../useSettings";
const THEME_OPTIONS: ReadonlyArray<{ value: ThemeMode; label: string; icon: LucideIcon }> = [{ value: "system", label: "跟随系统", icon: Monitor }, { value: "light", label: "浅色", icon: Sun }, { value: "dark", label: "深色", icon: Moon }];
const CLOSE_BEHAVIOR_OPTIONS: ReadonlyArray<{ value: CloseBehavior; label: string }> = [{ value: "tray", label: "最小化到托盘" }, { value: "quit", label: "退出程序" }];
const NEW_PRESET_ID_PREFIX = "custom";
function createPresetId(): string {
  return `${NEW_PRESET_ID_PREFIX}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
function emptyPreset(): ScenePreset {
  return { id: "", name: "", audioSource: "loopback", asrProvider: "whisper_local", translationProvider: "google", targetLanguage: "zh-CN", overlayStyle: "classic", builtin: false };
}
export interface AppearanceSectionProps { value: GeneralSettings }
/** 外观与行为：主题、界面语言、窗口行为、错误通知与场景预设编辑。 */
export function AppearanceSection({ value }: AppearanceSectionProps) {
  const { t } = useI18n();
  const patch = usePatchSettings();
  const commit = (next: Partial<GeneralSettings>) => void patch({ general: next });
  const [editing, setEditing] = useState<{ index: number; draft: ScenePreset } | null>(null), [savingPreset, setSavingPreset] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ index: number; preset: ScenePreset } | null>(null), [deletingPreset, setDeletingPreset] = useState(false);
  const updateDraft = (next: Partial<ScenePreset>) => setEditing((current) => (current ? { ...current, draft: { ...current.draft, ...next } } : current));
  const openNewPreset = () => setEditing({ index: -1, draft: emptyPreset() });
  const openEditPreset = (preset: ScenePreset, index: number) => setEditing({ index, draft: { ...preset, builtin: false } });
  const handleSavePreset = async () => {
    const current = editing;
    if (!current || savingPreset) return;
    const name = current.draft.name.trim();
    if (name === "") return;
    setSavingPreset(true);
    try {
      const preset: ScenePreset = { ...current.draft, name, id: current.index >= 0 && current.draft.id !== "" ? current.draft.id : createPresetId(), builtin: false };
      const presets = current.index >= 0 ? value.presets.map((item, index) => (index === current.index ? preset : item)) : [...value.presets, preset];
      const saved = await patch({ general: { presets } });
      if (saved) { setEditing(null); toast.success(t("已保存场景预设「{name}」", { name })); }
    } finally { setSavingPreset(false); }
  };
  const handleDeletePreset = async () => {
    const target = deleteTarget;
    if (!target || deletingPreset) return;
    setDeletingPreset(true);
    try {
      const saved = await patch({ general: { presets: value.presets.filter((_, index) => index !== target.index) } });
      if (saved) { setDeleteTarget(null); toast.success(t("已删除场景预设")); }
    } finally { setDeletingPreset(false); }
  };
  const describePreset = (preset: ScenePreset): string => {
    const audioLabel = AUDIO_SOURCE_OPTIONS.find((option) => option.value === preset.audioSource)?.label ?? preset.audioSource;
    const styleLabel = OVERLAY_STYLE_PRESET_OPTIONS.find((option) => option.value === preset.overlayStyle)?.label ?? preset.overlayStyle;
    return `${t(audioLabel)} · ${t(ASR_LABELS[preset.asrProvider])} · ${t(TRANSLATION_LABELS[preset.translationProvider])} · ${languageLabel(preset.targetLanguage)} · ${t(styleLabel)}`;
  };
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
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-medium text-ink-muted">{t("场景预设")}</p>
            <p className="text-[11px] leading-relaxed text-ink-faint">{t("一键切换音频来源、识别与翻译服务、目标语言和悬浮窗样式。")}</p>
          </div>
          <BusyButton variant="outline" size="sm" icon={Plus} onClick={openNewPreset}>{t("新建预设")}</BusyButton>
        </div>
        <ul aria-label={t("场景预设")} className="flex flex-col gap-2">
          {value.presets.map((preset, index) => (
            <li key={preset.id || `preset-${index}`} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2"><span className="text-[13px] font-medium text-ink">{preset.name}</span>{preset.builtin ? <Badge variant="outline">{t("内置")}</Badge> : null}</div>
                <p className="break-words text-[11px] leading-relaxed text-ink-faint">{describePreset(preset)}</p>
              </div>
              {preset.builtin ? <span className="text-[11px] text-ink-faint">{t("只读")}</span> : (
                <div className="flex items-center gap-1.5">
                  <Button variant="outline" size="sm" className="rounded-lg" onClick={() => openEditPreset(preset, index)}><Pencil aria-hidden="true" />{t("编辑")}</Button>
                  <Button variant="outline" size="sm" className="rounded-lg hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive-text" onClick={() => setDeleteTarget({ index, preset })}><Trash2 aria-hidden="true" />{t("删除")}</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open && !savingPreset) setEditing(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editing && editing.index >= 0 ? t("编辑场景预设") : t("新建场景预设")}</DialogTitle><DialogDescription>{t("预设会保存音频来源、识别与翻译服务、目标语言和悬浮窗样式。")}</DialogDescription></DialogHeader>
          {editing ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="settings-preset-name" label={t("预设名称")} className="sm:col-span-2">
                <Input id="settings-preset-name" autoFocus maxLength={40} value={editing.draft.name} placeholder={t("例如：会议纪要")} onChange={(event) => updateDraft({ name: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void handleSavePreset(); } }} />
              </Field>
              <Field id="settings-preset-audio" label={t("音频来源")}>
                <Select value={editing.draft.audioSource} onValueChange={(next) => updateDraft({ audioSource: next as AudioSourceKind })}>
                  <SelectTrigger id="settings-preset-audio" aria-label={t("音频来源")}><SelectValue /></SelectTrigger>
                  <SelectContent>{AUDIO_SOURCE_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field id="settings-preset-asr" label={t("识别后端")}>
                <Select value={editing.draft.asrProvider} onValueChange={(next) => updateDraft({ asrProvider: next as AsrProviderKind })}>
                  <SelectTrigger id="settings-preset-asr" aria-label={t("识别后端")}><SelectValue /></SelectTrigger>
                  <SelectContent>{ASR_PROVIDER_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field id="settings-preset-translation" label={t("翻译服务")}>
                <Select value={editing.draft.translationProvider} onValueChange={(next) => updateDraft({ translationProvider: next as TranslationProviderKind })}>
                  <SelectTrigger id="settings-preset-translation" aria-label={t("翻译服务")}><SelectValue /></SelectTrigger>
                  <SelectContent>{TRANSLATION_PROVIDER_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field id="settings-preset-target" label={t("目标语言")}>
                <Select value={editing.draft.targetLanguage} onValueChange={(targetLanguage) => updateDraft({ targetLanguage })}>
                  <SelectTrigger id="settings-preset-target" aria-label={t("目标语言")}><SelectValue /></SelectTrigger>
                  <SelectContent>{LANGUAGES.map((option) => <SelectItem key={option.code} value={option.code}>{option.name}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field id="settings-preset-overlay-style" label={t("样式预设")} className="sm:col-span-2">
                <Select value={editing.draft.overlayStyle} onValueChange={(next) => updateDraft({ overlayStyle: next as OverlayStylePreset })}>
                  <SelectTrigger id="settings-preset-overlay-style" aria-label={t("样式预设")}><SelectValue /></SelectTrigger>
                  <SelectContent>{OVERLAY_STYLE_PRESET_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
            </div>
          ) : null}
          <DialogFooter><Button variant="outline" size="sm" onClick={() => setEditing(null)} disabled={savingPreset}>{t("取消")}</Button><BusyButton size="sm" icon={Save} busy={savingPreset} disabled={editing === null || editing.draft.name.trim() === ""} onClick={() => void handleSavePreset()}>{t("保存")}</BusyButton></DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={deleteTarget !== null} title={t("删除场景预设")} description={t("确定删除场景预设「{name}」吗？此操作不可撤销。", { name: deleteTarget?.preset.name ?? "" })} confirmLabel={t("确认删除")} icon={Trash2} busy={deletingPreset} onCancel={() => setDeleteTarget(null)} onConfirm={handleDeletePreset} />
    </div>
  );
}
