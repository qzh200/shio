import { useEffect, useState } from "react";
import { Download, Monitor, Moon, Pencil, Plus, Save, Sun, Trash2, Upload, X, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { removeAppRule, upsertAppRule } from "@/lib/api/automation";
import { exportPresets, importPresets } from "@/lib/api/settings";
import { AUDIO_SOURCE_OPTIONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { languageLabel, LANGUAGES } from "@/lib/languages";
import { ASR_LABELS, ASR_PROVIDER_OPTIONS, TRANSLATION_LABELS, TRANSLATION_PROVIDER_OPTIONS } from "@/lib/providers";
import type {
  AsrProviderKind,
  AudioSourceKind,
  CloseBehavior,
  GeneralSettings,
  GlossaryProfile,
  LlmDomainPreset,
  OverlaySnap,
  OverlayStylePreset,
  ScenePreset,
  ThemeMode,
  TranslationProviderKind,
} from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BusyButton, ConfirmDialog, Field, SubHeading, SwitchRow } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { LLM_DOMAIN_OPTIONS, OVERLAY_SNAP_OPTIONS, OVERLAY_STYLE_PRESET_OPTIONS, UI_LANGUAGE_OPTIONS } from "@/components/settings/options";
import { usePatchSettings } from "../useSettings";
const THEME_OPTIONS: ReadonlyArray<{ value: ThemeMode; label: string; icon: LucideIcon }> = [{ value: "system", label: "跟随系统", icon: Monitor }, { value: "light", label: "浅色", icon: Sun }, { value: "dark", label: "深色", icon: Moon }];
const CLOSE_BEHAVIOR_OPTIONS: ReadonlyArray<{ value: CloseBehavior; label: string }> = [{ value: "tray", label: "最小化到托盘" }, { value: "quit", label: "退出程序" }];
const NEW_PRESET_ID_PREFIX = "custom";
const NO_GLOSSARY = "__none__";
const NO_OVERRIDE = "__none__";
const TRI_STATE_OPTIONS = [
  { value: "inherit", label: "不覆盖" },
  { value: "true", label: "覆盖开启" },
  { value: "false", label: "覆盖关闭" },
] as const;
const SNAPSHOT_TEXT_FIELDS: ReadonlyArray<{ key: "audioDeviceId" | "audioMicDeviceId" | "asrModelPath" | "sherpaModelDir" | "overlayFontFamily"; id: string; label: string }> = [
  { key: "audioDeviceId", id: "settings-preset-audio-device", label: "输出设备 ID" },
  { key: "audioMicDeviceId", id: "settings-preset-mic-device", label: "输入设备 ID" },
  { key: "asrModelPath", id: "settings-preset-asr-model-path", label: "识别模型路径" },
  { key: "sherpaModelDir", id: "settings-preset-sherpa-model-dir", label: "Sherpa 模型目录" },
  { key: "overlayFontFamily", id: "settings-preset-overlay-font", label: "悬浮窗字体" },
];
const SNAPSHOT_TRI_STATE_FIELDS: ReadonlyArray<{ key: "noiseSuppression" | "autoGain" | "echoCancel" | "asrUseGpu" | "overlayShowOriginal" | "overlayShowTranslation"; id: string; label: string }> = [
  { key: "noiseSuppression", id: "settings-preset-noise-suppression", label: "音频降噪" },
  { key: "autoGain", id: "settings-preset-auto-gain", label: "自动增益" },
  { key: "echoCancel", id: "settings-preset-echo-cancel", label: "回声消除" },
  { key: "asrUseGpu", id: "settings-preset-asr-gpu", label: "识别使用 GPU" },
  { key: "overlayShowOriginal", id: "settings-preset-show-original", label: "显示原文" },
  { key: "overlayShowTranslation", id: "settings-preset-show-translation", label: "显示译文" },
];
const SNAPSHOT_NUMBER_FIELDS: ReadonlyArray<{ key: "silenceMs" | "maxSegmentMs" | "overlayFontSize" | "overlayOpacity"; id: string; label: string; min: number; max: number; step: number }> = [
  { key: "silenceMs", id: "settings-preset-silence-ms", label: "静音结束时长（毫秒）", min: 150, max: 3000, step: 10 },
  { key: "maxSegmentMs", id: "settings-preset-max-segment-ms", label: "最长分段时长（毫秒）", min: 1000, max: 15000, step: 100 },
  { key: "overlayFontSize", id: "settings-preset-overlay-font-size", label: "悬浮窗字号", min: 14, max: 48, step: 1 },
  { key: "overlayOpacity", id: "settings-preset-overlay-opacity", label: "悬浮窗不透明度", min: 0.2, max: 1, step: 0.01 },
];
function createPresetId(): string {
  return `${NEW_PRESET_ID_PREFIX}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
function OptionalNumberField({ id, label, value, min, max, step, onCommit }: { id: string; label: string; value: number | null; min: number; max: number; step: number; onCommit: (value: number | null) => void }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  useEffect(() => { setText(value === null ? "" : String(value)); }, [value]);
  const commit = () => {
    if (text.trim() === "") { if (value !== null) onCommit(null); return; }
    const parsed = Number.parseFloat(text);
    if (!Number.isFinite(parsed)) { setText(value === null ? "" : String(value)); return; }
    const bounded = Math.min(max, Math.max(min, parsed));
    const next = step < 1 ? Number(bounded.toFixed(2)) : Math.round(bounded);
    setText(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <Field id={id} label={label}>
      <Input id={id} type="number" inputMode="decimal" aria-label={label} min={min} max={max} step={step} placeholder="—" value={text} onChange={(event) => setText(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } else if (event.key === "Escape") setText(value === null ? "" : String(value)); }} className="h-8 w-28 font-mono text-[12px] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
    </Field>
  );
}
function emptyPreset(): ScenePreset {
  return {
    id: "", name: "", audioSource: "loopback", asrProvider: "whisper_local", translationProvider: "google", targetLanguage: "zh-CN", overlayStyle: "classic", builtin: false, glossaryProfileId: "", fallbackProviders: [], diarizationEnabled: false, llmDomainPreset: "general", showOverlay: true, snapPosition: "none",
    audioDeviceId: null, audioMicDeviceId: null, audioProcessNames: [], noiseSuppression: null, autoGain: null, echoCancel: null, silenceMs: null, maxSegmentMs: null, sourceLanguage: null, asrModelPath: null, asrUseGpu: null, sherpaModelDir: null, overlayFontSize: null, overlayOpacity: null, overlayShowOriginal: null, overlayShowTranslation: null, overlayFontFamily: null,
  };
}
export interface AppearanceSectionProps { value: GeneralSettings; glossaryProfiles: GlossaryProfile[] }
/** 外观与行为：主题、界面语言、窗口行为、错误通知、场景预设编辑与前台应用自动切换规则。 */
export function AppearanceSection({ value, glossaryProfiles }: AppearanceSectionProps) {
  const { t } = useI18n();
  const patch = usePatchSettings();
  const commit = (next: Partial<GeneralSettings>) => void patch({ general: next });
  const [editing, setEditing] = useState<{ index: number; draft: ScenePreset } | null>(null), [savingPreset, setSavingPreset] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ index: number; preset: ScenePreset } | null>(null), [deletingPreset, setDeletingPreset] = useState(false);
  const [presetBusy, setPresetBusy] = useState<null | "import" | "export">(null);
  const [ruleProcess, setRuleProcess] = useState(""), [rulePresetId, setRulePresetId] = useState(value.presets[0]?.id ?? ""), [savingRule, setSavingRule] = useState(false), [ruleError, setRuleError] = useState<string | null>(null);
  const selectedRulePreset = value.presets.some((preset) => preset.id === rulePresetId) ? rulePresetId : (value.presets[0]?.id ?? "");
  const [processNamesText, setProcessNamesText] = useState("");
  const updateDraft = (next: Partial<ScenePreset>) => setEditing((current) => (current ? { ...current, draft: { ...current.draft, ...next } } : current));
  const openNewPreset = () => { setProcessNamesText(""); setEditing({ index: -1, draft: emptyPreset() }); };
  const openEditPreset = (preset: ScenePreset, index: number) => { setProcessNamesText((preset.audioProcessNames ?? []).join(", ")); setEditing({ index, draft: { ...preset, builtin: false } }); };
  const handleSavePreset = async () => {
    const current = editing;
    if (!current || savingPreset) return;
    const name = current.draft.name.trim();
    if (name === "") return;
    setSavingPreset(true);
    try {
      const preset: ScenePreset = {
        ...current.draft,
        name,
        id: current.index >= 0 && current.draft.id !== "" ? current.draft.id : createPresetId(),
        builtin: false,
        fallbackProviders: current.draft.fallbackProviders.filter((provider) => provider !== current.draft.translationProvider),
      };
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
  const handleExportPresets = async () => {
    if (presetBusy) return;
    setPresetBusy("export");
    try {
      const path = await exportPresets();
      if (path === null) toast.message(t("已取消导出预设")); else toast.success(t("场景预设已导出：{path}", { path }));
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("导出场景预设失败"), error: toErrorMessage(error) })); }
    finally { setPresetBusy(null); }
  };
  const handleImportPresets = async () => {
    if (presetBusy) return;
    setPresetBusy("import");
    try {
      const imported = await importPresets();
      if (imported === null) { toast.message(t("已取消导入预设")); return; }
      const merged = [...value.presets];
      for (const preset of imported) {
        const index = merged.findIndex((item) => item.id === preset.id);
        if (index === -1) merged.push(preset);
        else if (!merged[index].builtin) merged[index] = preset;
        else merged.push({ ...preset, id: `${preset.id}-${Date.now().toString(36)}` });
      }
      const saved = await patch({ general: { presets: merged } });
      if (saved) toast.success(t("已导入 {count} 个场景预设", { count: imported.length }));
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("导入场景预设失败"), error: toErrorMessage(error) })); }
    finally { setPresetBusy(null); }
  };
  const handleAddRule = async () => {
    if (savingRule) return;
    const processName = ruleProcess.trim();
    if (processName === "" || selectedRulePreset === "") { setRuleError(t("请填写进程名并选择预设")); return; }
    setSavingRule(true); setRuleError(null);
    const next = upsertAppRule(value.appRules, { processName, presetId: selectedRulePreset });
    const replaced = next.length === value.appRules.length;
    try {
      const saved = await patch({ general: { appRules: next } });
      if (saved) { setRuleProcess(""); toast.success(replaced ? t("已更新应用规则") : t("已添加应用规则")); }
    } finally { setSavingRule(false); }
  };
  const handleRemoveRule = async (processName: string) => {
    if (savingRule) return;
    setSavingRule(true); setRuleError(null);
    try {
      const saved = await patch({ general: { appRules: removeAppRule(value.appRules, processName) } });
      if (saved) toast.success(t("已删除应用规则"));
    } finally { setSavingRule(false); }
  };
  const describePreset = (preset: ScenePreset): string => {
    const audioLabel = AUDIO_SOURCE_OPTIONS.find((option) => option.value === preset.audioSource)?.label ?? preset.audioSource;
    const styleLabel = OVERLAY_STYLE_PRESET_OPTIONS.find((option) => option.value === preset.overlayStyle)?.label ?? preset.overlayStyle;
    const parts = [t(audioLabel), t(ASR_LABELS[preset.asrProvider]), t(TRANSLATION_LABELS[preset.translationProvider]), languageLabel(preset.targetLanguage), t(styleLabel)];
    const glossary = glossaryProfiles.find((profile) => profile.id === preset.glossaryProfileId);
    if (glossary) parts.push(t("术语表：{name}", { name: glossary.name }));
    if (preset.fallbackProviders.length > 0) parts.push(t("回退：{names}", { names: preset.fallbackProviders.map((provider) => t(TRANSLATION_LABELS[provider])).join("、") }));
    if (!preset.showOverlay) parts.push(t("隐藏悬浮窗"));
    if (preset.snapPosition !== "none") parts.push(t("吸附：{position}", { position: t(OVERLAY_SNAP_OPTIONS.find((option) => option.value === preset.snapPosition)?.label ?? preset.snapPosition) }));
    const snapshotCount = [
      preset.audioDeviceId !== null,
      preset.audioMicDeviceId !== null,
      (preset.audioProcessNames ?? []).length > 0,
      preset.noiseSuppression !== null,
      preset.autoGain !== null,
      preset.echoCancel !== null,
      preset.silenceMs !== null,
      preset.maxSegmentMs !== null,
      preset.sourceLanguage !== null,
      preset.asrModelPath !== null,
      preset.asrUseGpu !== null,
      preset.sherpaModelDir !== null,
      preset.overlayFontSize !== null,
      preset.overlayOpacity !== null,
      preset.overlayShowOriginal !== null,
      preset.overlayShowTranslation !== null,
      preset.overlayFontFamily !== null,
    ].filter(Boolean).length;
    if (snapshotCount > 0) parts.push(t("快照覆盖 {count} 项", { count: snapshotCount }));
    return parts.join(" · ");
  };
  const toggleFallback = (provider: TranslationProviderKind) => {
    if (!editing) return;
    const selected = editing.draft.fallbackProviders.includes(provider);
    updateDraft({ fallbackProviders: selected ? editing.draft.fallbackProviders.filter((item) => item !== provider) : [...editing.draft.fallbackProviders, provider] });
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
            <p className="text-[11px] leading-relaxed text-ink-faint">{t("一键切换音频来源、识别与翻译服务、目标语言、悬浮窗样式、术语表与回退服务。")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <BusyButton variant="outline" size="sm" icon={Upload} busy={presetBusy === "import"} disabled={presetBusy !== null} onClick={() => void handleImportPresets()}>{t("导入预设")}</BusyButton>
            <BusyButton variant="outline" size="sm" icon={Download} busy={presetBusy === "export"} disabled={presetBusy !== null} onClick={() => void handleExportPresets()}>{t("导出预设")}</BusyButton>
            <BusyButton variant="outline" size="sm" icon={Plus} onClick={openNewPreset}>{t("新建预设")}</BusyButton>
          </div>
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
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="min-w-0 space-y-0.5">
          <SubHeading>{t("前台应用自动切换")}</SubHeading>
          <p className="text-[11px] leading-relaxed text-ink-faint">{t("根据前台应用自动应用匹配的场景预设（Windows 每秒检测一次）。")}</p>
        </div>
        <SwitchRow id="settings-auto-switch-presets" label={t("自动切换场景预设")} description={t("开启后，切到规则中的应用时会自动应用对应预设并弹出提示。")} checked={value.autoSwitchPresets} onCheckedChange={(autoSwitchPresets) => commit({ autoSwitchPresets })} />
        {value.autoSwitchPresets && value.appRules.length === 0 ? <p className="text-[11px] leading-relaxed text-warning-text">{t("自动切换已开启，但还没有规则，暂不会生效。")}</p> : null}
        <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-[var(--surface-1)] p-3.5">
          <p className="text-xs font-medium text-ink-muted">{t("应用规则")}</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <div className="min-w-0 flex-1">
              <Input aria-label={t("进程名")} value={ruleProcess} maxLength={260} placeholder={t("进程名（如 notepad 或 chrome.exe）")} onChange={(event) => { setRuleProcess(event.target.value); if (ruleError) setRuleError(null); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void handleAddRule(); } }} />
            </div>
            <Select value={selectedRulePreset} onValueChange={setRulePresetId}>
              <SelectTrigger className="sm:w-44" aria-label={t("选择预设")}><SelectValue placeholder={t("选择预设")} /></SelectTrigger>
              <SelectContent>{value.presets.map((preset) => <SelectItem key={preset.id} value={preset.id}>{preset.name}</SelectItem>)}</SelectContent>
            </Select>
            <BusyButton variant="outline" icon={Plus} busy={savingRule} disabled={value.presets.length === 0} onClick={() => void handleAddRule()}>{t("添加规则")}</BusyButton>
          </div>
          {ruleError ? <p role="alert" className="text-xs text-destructive-text">{ruleError}</p> : null}
          {value.appRules.length === 0 ? <p className="text-[11.5px] text-ink-faint">{t("尚未添加应用规则")}</p> : (
            <ul aria-label={t("应用规则")} className="flex flex-col gap-1.5">
              {value.appRules.map((rule) => {
                const name = value.presets.find((preset) => preset.id === rule.presetId)?.name;
                return (
                  <li key={rule.processName} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3 py-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="font-mono text-[12px] text-ink">{rule.processName}</span>
                      <span aria-hidden="true" className="text-ink-faint">→</span>
                      {name ? <span className="text-[12.5px] font-medium text-ink">{name}</span> : <Badge variant="warning">{t("预设已删除")}</Badge>}
                    </div>
                    <Button variant="ghost" size="sm" className="h-7 rounded-lg px-2 text-xs text-ink-muted hover:text-destructive-text" aria-label={t("删除规则：{name}", { name: rule.processName })} disabled={savingRule} onClick={() => void handleRemoveRule(rule.processName)}><X aria-hidden="true" />{t("删除")}</Button>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-[11px] leading-relaxed text-ink-faint">{t("进程名忽略大小写，可省略 .exe 后缀；同进程名的规则会被更新。")}</p>
        </div>
      </div>
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open && !savingPreset) setEditing(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editing && editing.index >= 0 ? t("编辑场景预设") : t("新建场景预设")}</DialogTitle><DialogDescription>{t("预设会保存音频来源、识别与翻译服务、目标语言、悬浮窗样式、术语表与回退服务，以及可选的模型、音频增强与悬浮窗快照。")}</DialogDescription></DialogHeader>
          {editing ? (
            <div className="max-h-[62vh] grid gap-4 overflow-y-auto pr-1 sm:grid-cols-2">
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
                <Select value={editing.draft.translationProvider} onValueChange={(next) => { const translationProvider = next as TranslationProviderKind; updateDraft({ translationProvider, fallbackProviders: editing.draft.fallbackProviders.filter((provider) => provider !== translationProvider) }); }}>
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
              <Field id="settings-preset-overlay-style" label={t("样式预设")}>
                <Select value={editing.draft.overlayStyle} onValueChange={(next) => updateDraft({ overlayStyle: next as OverlayStylePreset })}>
                  <SelectTrigger id="settings-preset-overlay-style" aria-label={t("样式预设")}><SelectValue /></SelectTrigger>
                  <SelectContent>{OVERLAY_STYLE_PRESET_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field id="settings-preset-snap" label={t("悬浮窗吸附位置")}>
                <Select value={editing.draft.snapPosition} onValueChange={(next) => updateDraft({ snapPosition: next as OverlaySnap })}>
                  <SelectTrigger id="settings-preset-snap" aria-label={t("悬浮窗吸附位置")}><SelectValue /></SelectTrigger>
                  <SelectContent>{OVERLAY_SNAP_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field id="settings-preset-glossary" label={t("术语表配置")}>
                <Select value={editing.draft.glossaryProfileId || NO_GLOSSARY} onValueChange={(next) => updateDraft({ glossaryProfileId: next === NO_GLOSSARY ? "" : next })}>
                  <SelectTrigger id="settings-preset-glossary" aria-label={t("术语表配置")}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_GLOSSARY}>{t("不绑定术语表")}</SelectItem>
                    {glossaryProfiles.map((profile) => <SelectItem key={profile.id} value={profile.id}>{profile.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="settings-preset-llm-domain" label={t("LLM 领域预设")}>
                <Select value={editing.draft.llmDomainPreset} onValueChange={(next) => updateDraft({ llmDomainPreset: next as LlmDomainPreset })}>
                  <SelectTrigger id="settings-preset-llm-domain" aria-label={t("LLM 领域预设")}><SelectValue /></SelectTrigger>
                  <SelectContent>{LLM_DOMAIN_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <div className="flex flex-col gap-2 sm:col-span-2">
                <span id="settings-preset-fallback-label" className="text-xs font-medium text-ink-muted">{t("回退翻译服务")}</span>
                <div role="group" aria-labelledby="settings-preset-fallback-label" className="flex flex-wrap gap-1.5">
                  {TRANSLATION_PROVIDER_OPTIONS.filter((option) => option.value !== editing.draft.translationProvider).map((option) => {
                    const selected = editing.draft.fallbackProviders.includes(option.value);
                    return (
                      <button key={option.value} type="button" aria-pressed={selected} onClick={() => toggleFallback(option.value)} className={selected ? "rounded-lg border border-primary/40 bg-accent-soft px-2.5 py-1 text-[11.5px] font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-ring/70" : "rounded-lg border border-line bg-[var(--surface-2)] px-2.5 py-1 text-[11.5px] text-ink-muted outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/70"}>{t(option.label)}</button>
                    );
                  })}
                </div>
                <p className="text-[11px] leading-relaxed text-ink-faint">{t("回退服务会在主翻译服务失败时按顺序尝试；点击切换。")}</p>
              </div>
              <SwitchRow id="settings-preset-diarization" label={t("启用说话人分离")} description={t("为预设开启说话人分离（需已配置嵌入模型）。")} checked={editing.draft.diarizationEnabled} onCheckedChange={(diarizationEnabled) => updateDraft({ diarizationEnabled })} />
              <SwitchRow id="settings-preset-show-overlay" label={t("切换预设后显示悬浮窗")} description={t("关闭后应用该预设时隐藏悬浮窗。")} checked={editing.draft.showOverlay} onCheckedChange={(showOverlay) => updateDraft({ showOverlay })} />
              <details className="rounded-xl border border-line bg-[var(--surface-1)] px-3.5 py-3 sm:col-span-2">
                <summary className="cursor-pointer select-none text-xs font-medium text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-ring/70">{t("高级快照（可选）")}</summary>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {SNAPSHOT_TEXT_FIELDS.map((field) => (
                    <Field key={field.id} id={field.id} label={t(field.label)}>
                      <Input id={field.id} maxLength={260} value={editing.draft[field.key] ?? ""} placeholder={t("留空不覆盖")} onChange={(event) => { const next = event.target.value; updateDraft({ [field.key]: next === "" ? null : next } as Partial<ScenePreset>); }} />
                    </Field>
                  ))}
                  <Field id="settings-preset-audio-processes" label={t("指定进程名（逗号分隔）")}>
                    <Input id="settings-preset-audio-processes" maxLength={520} value={processNamesText} placeholder={t("留空不覆盖")} onChange={(event) => { const next = event.target.value; setProcessNamesText(next); updateDraft({ audioProcessNames: next.split(",").map((item) => item.trim()).filter((item) => item !== "") }); }} />
                  </Field>
                  <Field id="settings-preset-source-language" label={t("源语言")}>
                    <Select value={editing.draft.sourceLanguage ?? NO_OVERRIDE} onValueChange={(next) => updateDraft({ sourceLanguage: next === NO_OVERRIDE ? null : next })}>
                      <SelectTrigger id="settings-preset-source-language" aria-label={t("源语言")}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_OVERRIDE}>{t("不覆盖")}</SelectItem>
                        {LANGUAGES.map((option) => <SelectItem key={option.code} value={option.code}>{option.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                  {SNAPSHOT_TRI_STATE_FIELDS.map((field) => (
                    <Field key={field.id} id={field.id} label={t(field.label)}>
                      <Select value={editing.draft[field.key] === null ? "inherit" : editing.draft[field.key] ? "true" : "false"} onValueChange={(next) => updateDraft({ [field.key]: next === "inherit" ? null : next === "true" } as Partial<ScenePreset>)}>
                        <SelectTrigger id={field.id} aria-label={t(field.label)}><SelectValue /></SelectTrigger>
                        <SelectContent>{TRI_STATE_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                      </Select>
                    </Field>
                  ))}
                  {SNAPSHOT_NUMBER_FIELDS.map((field) => (
                    <OptionalNumberField key={field.id} id={field.id} label={t(field.label)} value={editing.draft[field.key]} min={field.min} max={field.max} step={field.step} onCommit={(value) => updateDraft({ [field.key]: value } as Partial<ScenePreset>)} />
                  ))}
                </div>
              </details>
            </div>
          ) : null}
          <DialogFooter><Button variant="outline" size="sm" onClick={() => setEditing(null)} disabled={savingPreset}>{t("取消")}</Button><BusyButton size="sm" icon={Save} busy={savingPreset} disabled={editing === null || editing.draft.name.trim() === ""} onClick={() => void handleSavePreset()}>{t("保存")}</BusyButton></DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={deleteTarget !== null} title={t("删除场景预设")} description={t("确定删除场景预设「{name}」吗？此操作不可撤销。", { name: deleteTarget?.preset.name ?? "" })} confirmLabel={t("确认删除")} icon={Trash2} busy={deletingPreset} onCancel={() => setDeleteTarget(null)} onConfirm={handleDeletePreset} />
    </div>
  );
}
