import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, LoaderCircle, Plus, RefreshCw, Save, Sparkles, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { clearTranslationMemory, deleteTranslationMemory, listTranslationMemory } from "@/lib/api/history";
import { clearTranslationCache, detectDocker, exportGlossary, importGlossary } from "@/lib/api/providers";
import { testTranslation } from "@/lib/api/session";
import { copyToClipboard } from "@/lib/clipboard";
import { useI18n } from "@/lib/i18n";
import { languageLabel, AUTO_LANGUAGE, LANGUAGES } from "@/lib/languages";
import { TRANSLATION_LABELS, TRANSLATION_PROVIDER_OPTIONS } from "@/lib/providers";
import { cn } from "@/lib/utils";
import type { GlossaryProfile, Settings, TranslationMemoryEntry, TranslationProviderKind, TranslationTestOutput } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BusyButton, ConfirmDialog, Field, NumberSliderField, SettingTextInput, SettingTextarea, SwitchRow, TextRow } from "@/components/settings/fields";
import { TranslationProviderFields } from "@/components/settings/TranslationProviderFields";
import { useProviderTest } from "../useSettings";
const TEST_SENTENCE = "Hello, how are you?";
const LIBRETRANSLATE_COMMAND = "docker run -d -p 5000:5000 libretranslate/libretranslate";
/** DeepL 支持的目标语言码（仅用于界面内的软提示，不做硬校验）。 */
const DEEPL_TARGET_LANGUAGES: Record<string, true> = { "zh-CN": true, "zh-TW": true, en: true, ja: true, ko: true, fr: true, de: true, es: true, ru: true, pt: true, it: true, ar: true, tr: true, nl: true, pl: true, uk: true };
const MEMORY_VISIBLE_LIMIT = 50;
function formatMemoryTime(updatedAt: string): string {
  const date = new Date(updatedAt);
  return Number.isNaN(date.getTime()) ? updatedAt : date.toLocaleString();
}
function createProfileId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `glossary-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function LanguageSelect({ id, ariaLabel, includeAuto = false, value, onChange, disabled }: { id: string; ariaLabel: string; includeAuto?: boolean; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const { t } = useI18n();
  const base = includeAuto ? [{ code: AUTO_LANGUAGE, name: t(languageLabel(AUTO_LANGUAGE)) }, ...LANGUAGES] : LANGUAGES;
  const options = value === "" || base.some((option) => option.code === value) ? base : [...base, { code: value, name: languageLabel(value) }];
  return <Select value={value} onValueChange={onChange} disabled={disabled}><SelectTrigger id={id} aria-label={ariaLabel} className="w-full"><SelectValue placeholder={t("选择语言")} /></SelectTrigger><SelectContent>{options.map((option) => <SelectItem key={option.code} value={option.code}>{option.name}</SelectItem>)}</SelectContent></Select>;
}
export interface TranslationSectionProps { settings: Settings }
/** 翻译服务商、语言、术语表、重试缓存与自托管向导：所有修改自动保存。 */
export function TranslationSection({ settings }: TranslationSectionProps) {
  const { t } = useI18n();
  const value = settings.translation;
  const { apply, reset, test, testing, result, failure } = useProviderTest<TranslationTestOutput>(settings, (latest) => testTranslation(TEST_SENTENCE, latest), () => toast.success(t("测试翻译成功")), "测试翻译失败");
  const [clearingCache, setClearingCache] = useState(false), [clearCacheOpen, setClearCacheOpen] = useState(false), [clearCacheError, setClearCacheError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false), [exportingGlossary, setExportingGlossary] = useState(false);
  const [profileDialogOpen, setProfileDialogOpen] = useState(false), [profileName, setProfileName] = useState(""), [savingProfile, setSavingProfile] = useState(false);
  const [deleteProfile, setDeleteProfile] = useState<GlossaryProfile | null>(null), [deletingProfile, setDeletingProfile] = useState(false);
  const queryClient = useQueryClient();
  const [deletingMemoryId, setDeletingMemoryId] = useState<number | null>(null), [clearMemoryOpen, setClearMemoryOpen] = useState(false), [clearingMemory, setClearingMemory] = useState(false);
  const memoryQuery = useQuery({ queryKey: ["translation-memory"], queryFn: listTranslationMemory });
  const memoryEntries = memoryQuery.data ?? [], visibleMemoryEntries = memoryEntries.slice(0, MEMORY_VISIBLE_LIMIT);
  const dockerQuery = useQuery({ queryKey: ["docker-detect"], queryFn: detectDocker, enabled: value.provider === "libretranslate", staleTime: 60_000 });
  const showDeeplWarning = value.provider === "deepl" && DEEPL_TARGET_LANGUAGES[value.targetLanguage] !== true;
  const fallbackOptions = TRANSLATION_PROVIDER_OPTIONS.filter((option) => option.value !== value.provider);
  const secondaryBase = LANGUAGES.filter((language) => language.code !== value.targetLanguage);
  const secondaryOptions = secondaryBase.some((language) => language.code === value.secondaryTargetLanguage) ? secondaryBase : [{ code: value.secondaryTargetLanguage, name: languageLabel(value.secondaryTargetLanguage) }, ...secondaryBase];
  const extraLanguageOptions = LANGUAGES.filter((language) => language.code !== value.targetLanguage && language.code !== value.secondaryTargetLanguage);
  const speakerEntries = Object.entries(value.speakerLanguages);
  const activeProfileId = value.glossaryProfiles.find((profile) => profile.content === value.glossary)?.id ?? null;
  const disabled = !value.enabled;
  const sanitizeExtras = (extras: string[], targetLanguage: string, secondaryTargetLanguage: string) => extras.filter((lang) => lang !== targetLanguage && lang !== secondaryTargetLanguage);
  const handleProviderChange = (provider: TranslationProviderKind) => {
    if (provider === value.provider) return;
    reset();
    void apply({ translation: { provider, fallbackProviders: value.fallbackProviders.filter((item) => item !== provider) } });
  };
  const handleTargetLanguageChange = (targetLanguage: string) => {
    if (targetLanguage === value.targetLanguage) return;
    const extraTargetLanguages = sanitizeExtras(value.extraTargetLanguages, targetLanguage, value.secondaryTargetLanguage);
    if (value.bidirectional && targetLanguage === value.secondaryTargetLanguage) {
      const fallback = LANGUAGES.find((language) => language.code !== targetLanguage)?.code ?? value.secondaryTargetLanguage;
      void apply({ translation: { targetLanguage, secondaryTargetLanguage: fallback, extraTargetLanguages: sanitizeExtras(extraTargetLanguages, targetLanguage, fallback) } });
      return;
    }
    void apply({ translation: { targetLanguage, extraTargetLanguages } });
  };
  const handleBidirectionalChange = (bidirectional: boolean) => {
    if (!bidirectional) { void apply({ translation: { bidirectional: false } }); return; }
    if (value.secondaryTargetLanguage === value.targetLanguage) {
      const fallback = LANGUAGES.find((language) => language.code !== value.targetLanguage)?.code ?? value.secondaryTargetLanguage;
      void apply({ translation: { bidirectional: true, secondaryTargetLanguage: fallback, extraTargetLanguages: sanitizeExtras(value.extraTargetLanguages, value.targetLanguage, fallback) } });
      return;
    }
    void apply({ translation: { bidirectional: true } });
  };
  const handleSecondaryLanguageChange = (secondaryTargetLanguage: string) => {
    if (secondaryTargetLanguage === value.secondaryTargetLanguage) return;
    void apply({ translation: { secondaryTargetLanguage, extraTargetLanguages: sanitizeExtras(value.extraTargetLanguages, value.targetLanguage, secondaryTargetLanguage) } });
  };
  const toggleExtraLanguage = (code: string, enabled: boolean) => {
    const selected = enabled ? [...value.extraTargetLanguages.filter((item) => item !== code), code] : value.extraTargetLanguages.filter((item) => item !== code);
    const ordered = LANGUAGES.map((language) => language.code).filter((item) => selected.includes(item));
    void apply({ translation: { extraTargetLanguages: ordered } });
  };
  const addSpeakerLanguage = () => {
    let index = speakerEntries.length + 1;
    while (Object.prototype.hasOwnProperty.call(value.speakerLanguages, `说话人 ${index}`)) index += 1;
    void apply({ translation: { speakerLanguages: { ...value.speakerLanguages, [`说话人 ${index}`]: value.targetLanguage } } });
  };
  const renameSpeakerLanguage = (from: string, raw: string) => {
    const to = raw.trim();
    if (to === from) return;
    if (to === "") { toast.error(t("说话人名称不能为空")); return; }
    if (Object.prototype.hasOwnProperty.call(value.speakerLanguages, to)) { toast.error(t("说话人名称已存在")); return; }
    const next: Record<string, string> = {};
    for (const [label, lang] of speakerEntries) next[label === from ? to : label] = lang;
    void apply({ translation: { speakerLanguages: next } });
  };
  const setSpeakerLanguage = (label: string, lang: string) => {
    if (value.speakerLanguages[label] === lang) return;
    void apply({ translation: { speakerLanguages: { ...value.speakerLanguages, [label]: lang } } });
  };
  const removeSpeakerLanguage = (label: string) => {
    const next = { ...value.speakerLanguages };
    delete next[label];
    void apply({ translation: { speakerLanguages: next } });
  };
  const toggleFallback = (provider: TranslationProviderKind, enabled: boolean) => {
    const selected = enabled ? [...value.fallbackProviders.filter((item) => item !== value.provider), provider] : value.fallbackProviders.filter((item) => item !== provider);
    const ordered = TRANSLATION_PROVIDER_OPTIONS.map((option) => option.value).filter((item) => selected.includes(item));
    void apply({ translation: { fallbackProviders: ordered } });
  };
  const handleClearCache = async () => {
    if (clearingCache) return;
    setClearingCache(true);
    setClearCacheError(null);
    try {
      const count = await clearTranslationCache();
      setClearCacheOpen(false);
      toast.success(t("已清空 {count} 条缓存", { count }));
    } catch (error) {
      setClearCacheError(t("{prefix}：{error}", { prefix: t("清空翻译缓存失败"), error: toErrorMessage(error) }));
    } finally { setClearingCache(false); }
  };
  const handleSaveProfile = async () => {
    const name = profileName.trim();
    if (name === "" || savingProfile) return;
    setSavingProfile(true);
    try {
      const profile: GlossaryProfile = { id: createProfileId(), name, content: value.glossary };
      const saved = await apply({ translation: { glossaryProfiles: [...value.glossaryProfiles, profile] } });
      if (saved) { setProfileDialogOpen(false); toast.success(t("已保存术语表「{name}」", { name })); }
    } finally { setSavingProfile(false); }
  };
  const handleImportGlossary = async () => {
    if (importing) return;
    setImporting(true);
    try {
      const imported = await importGlossary();
      if (imported.length === 0) { toast.message(t("已取消")); return; }
      const existingIds = new Set(value.glossaryProfiles.map((profile) => profile.id));
      const appended = imported.map((profile) => { const id = existingIds.has(profile.id) ? createProfileId() : profile.id; existingIds.add(id); return { ...profile, id }; });
      const saved = await apply({ translation: { glossaryProfiles: [...value.glossaryProfiles, ...appended] } });
      if (saved) toast.success(t("已导入 {count} 条术语表", { count: appended.length }));
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("导入术语表失败"), error: toErrorMessage(error) }));
    } finally { setImporting(false); }
  };
  const handleExportGlossary = async () => {
    if (exportingGlossary) return;
    setExportingGlossary(true);
    try {
      const path = await exportGlossary(value.glossaryProfiles);
      if (path === null) toast.message(t("已取消")); else toast.success(t("术语表已导出到 {path}", { path }));
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("导出术语表失败"), error: toErrorMessage(error) }));
    } finally { setExportingGlossary(false); }
  };
  const handleDeleteMemory = async (entry: TranslationMemoryEntry) => {
    if (deletingMemoryId !== null) return;
    setDeletingMemoryId(entry.id);
    try {
      await deleteTranslationMemory(entry.id);
      await queryClient.invalidateQueries({ queryKey: ["translation-memory"] });
      toast.success(t("已删除译文记忆"));
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("删除译文记忆失败"), error: toErrorMessage(error) }));
    } finally { setDeletingMemoryId(null); }
  };
  const handleClearMemory = async () => {
    if (clearingMemory) return;
    setClearingMemory(true);
    try {
      const count = await clearTranslationMemory();
      await queryClient.invalidateQueries({ queryKey: ["translation-memory"] });
      setClearMemoryOpen(false);
      toast.success(t("已清空 {count} 条译文记忆", { count }));
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("清空译文记忆失败"), error: toErrorMessage(error) }));
    } finally { setClearingMemory(false); }
  };
  const handleDeleteProfile = async () => {
    const target = deleteProfile;
    if (!target || deletingProfile) return;
    setDeletingProfile(true);
    try {
      const saved = await apply({ translation: { glossaryProfiles: value.glossaryProfiles.filter((profile) => profile.id !== target.id) } });
      if (saved) { setDeleteProfile(null); toast.success(t("已删除术语表")); }
    } finally { setDeletingProfile(false); }
  };
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="settings-translation-provider" label={t("翻译服务")} className="sm:col-span-2"><Select value={value.provider} onValueChange={(next) => handleProviderChange(next as TranslationProviderKind)}><SelectTrigger id="settings-translation-provider" aria-label={t("翻译服务")}><SelectValue /></SelectTrigger><SelectContent>{TRANSLATION_PROVIDER_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent></Select></Field>
        <Field id="settings-translation-source" label={t("源语言")}><LanguageSelect id="settings-translation-source" ariaLabel={t("源语言")} includeAuto value={value.sourceLanguage} onChange={(sourceLanguage) => void apply({ translation: { sourceLanguage } })} /></Field>
        <Field id="settings-translation-target" label={t("目标语言")}><LanguageSelect id="settings-translation-target" ariaLabel={t("目标语言")} value={value.targetLanguage} onChange={handleTargetLanguageChange} /></Field>
      </div>
      {showDeeplWarning ? <p className="text-[11.5px] leading-relaxed text-warning-text">{t("DeepL 不支持当前目标语言，译文可能失败；请更换目标语言或翻译服务。")}</p> : null}
      <SwitchRow id="settings-translation-enabled" label={t("启用翻译")} description={t("关闭后仅识别语音并显示原文，不调用翻译服务。")} checked={value.enabled} onCheckedChange={(enabled) => void apply({ translation: { enabled } })} />
      {!value.enabled ? <p role="status" className="rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3 text-[11.5px] leading-relaxed text-ink-muted">{t("翻译已关闭：字幕只显示原文，术语表、重试与缓存设置不会生效。")}</p> : null}
      <TranslationProviderFields idPrefix="settings-translation" value={value} hideLibreBaseUrl={value.provider === "libretranslate"} onCommit={(translationPatch) => apply({ translation: translationPatch })} />
      {value.provider === "libretranslate" ? (
        <div className="panel-inset flex flex-col gap-4 p-4">
          <div className="space-y-1">
            <p className="text-[13px] font-semibold text-ink">{t("自托管 LibreTranslate")}</p>
            <p className="text-[11.5px] leading-relaxed text-ink-muted">{t("用 Docker 在本机运行 LibreTranslate，翻译不经过第三方服务。")}</p>
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-ink-muted">{t("1. 启动容器")}</span>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-lg border border-line bg-[var(--surface-1)] px-3 py-2 font-mono text-[11.5px] text-ink">{LIBRETRANSLATE_COMMAND}</code>
              <BusyButton variant="outline" size="sm" icon={Copy} onClick={() => void copyToClipboard(LIBRETRANSLATE_COMMAND, t)}>{t("复制命令")}</BusyButton>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
              {dockerQuery.isLoading ? <span className="flex items-center gap-1.5 text-ink-faint"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("正在检测 Docker…")}</span>
                : dockerQuery.data ? <span className="text-success-text">{t("已检测到 Docker：{version}", { version: dockerQuery.data })}</span>
                  : <span className="text-warning-text">{t("未检测到 Docker")}</span>}
              <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => void dockerQuery.refetch()} disabled={dockerQuery.isFetching} aria-busy={dockerQuery.isFetching}><RefreshCw className={cn("h-3 w-3", dockerQuery.isFetching && "animate-spin")} aria-hidden="true" />{t("重新检测")}</Button>
            </div>
            {!dockerQuery.isLoading && !dockerQuery.isError && !dockerQuery.data ? <p className="text-[11px] leading-relaxed text-ink-faint">{t("请先安装 Docker Desktop 并确认 docker 命令可用，然后重新检测。")}</p> : null}
            {dockerQuery.isError ? <p role="alert" className="text-[11px] text-destructive-text">{t("检测 Docker 失败：{error}", { error: toErrorMessage(dockerQuery.error) })}</p> : null}
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-ink-muted">{t("2. 确认服务地址")}</span>
            <TextRow id="settings-translation-libretranslate-wizard-url" label={t("服务地址")} value={value.libretranslate.baseUrl} placeholder="http://localhost:5000" onCommit={(baseUrl) => apply({ translation: { libretranslate: { baseUrl } } })} />
          </div>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("启动后可在页面底部点击「测试翻译」验证连接。")}</p>
        </div>
      ) : null}
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <Field id="settings-translation-glossary" label={t("术语表")}>
          <SettingTextarea id="settings-translation-glossary" rows={4} value={value.glossary} placeholder={t("原文 = 译文")} disabled={disabled} onCommit={(glossary) => apply({ translation: { glossary } })} />
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("每行一条，用于 LLM 翻译与本地语音识别提示。")}</p>
        </Field>
        <div className="panel-inset flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">{t("术语表配置")}</span>
            <div className="flex flex-wrap items-center gap-2">
              <BusyButton variant="outline" size="sm" icon={Save} disabled={disabled || value.glossary.trim() === ""} onClick={() => { setProfileName(""); setProfileDialogOpen(true); }}>{t("保存为术语表")}</BusyButton>
              <BusyButton variant="outline" size="sm" icon={Upload} busy={importing} disabled={disabled} onClick={() => void handleImportGlossary()}>{t("导入术语表")}</BusyButton>
              <BusyButton variant="outline" size="sm" icon={Download} busy={exportingGlossary} disabled={disabled || value.glossaryProfiles.length === 0} onClick={() => void handleExportGlossary()}>{t("导出术语表")}</BusyButton>
            </div>
          </div>
          {value.glossaryProfiles.length === 0 ? <p className="text-xs leading-relaxed text-ink-muted">{t("还没有保存的术语表配置；编辑上方术语表后点击「保存为术语表」即可复用。")}</p> : (
            <ul aria-label={t("术语表配置")} className="flex flex-col gap-1.5">
              {value.glossaryProfiles.map((profile) => {
                const active = profile.id === activeProfileId;
                return (
                  <li key={profile.id} className={cn("flex items-center justify-between gap-2 rounded-lg border px-3 py-2", active ? "border-primary/35 bg-accent-soft" : "border-line")}>
                    <button type="button" disabled={disabled} onClick={() => { if (profile.content !== value.glossary) void apply({ translation: { glossary: profile.content } }); }} aria-pressed={active} className="min-w-0 flex-1 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-60">
                      <span className="flex flex-wrap items-center gap-2"><span className="truncate text-[12.5px] font-medium text-ink">{profile.name}</span>{active ? <Badge variant="default">{t("当前")}</Badge> : null}</span>
                      <span className="mt-0.5 block truncate font-mono text-[10.5px] text-ink-faint">{profile.content.split("\n")[0]?.trim() || t("（空）")}</span>
                    </button>
                    <Button variant="ghost" size="icon-sm" aria-label={t("删除术语表 {name}", { name: profile.name })} disabled={disabled} onClick={() => setDeleteProfile(profile)} className="shrink-0 text-ink-faint hover:bg-destructive/10 hover:text-destructive-text"><Trash2 aria-hidden="true" /></Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <NumberSliderField label={t("最大重试次数")} value={value.retryMaxAttempts} min={1} max={5} step={1} unit={t("次")} hint={t("翻译请求失败后自动重试的最大次数。")} disabled={disabled} onCommit={(retryMaxAttempts) => void apply({ translation: { retryMaxAttempts } })} />
          <NumberSliderField label={t("重试基础间隔")} value={value.retryBaseDelayMs} min={100} max={5000} step={100} unit="ms" hint={t("指数退避的起始等待时间，后续每次重试按倍数递增。")} disabled={disabled} onCommit={(retryBaseDelayMs) => void apply({ translation: { retryBaseDelayMs } })} />
          <SwitchRow id="settings-translation-cache-enabled" label={t("启用翻译缓存")} description={t("相同原文在短时间内复用译文，减少重复请求。")} checked={value.cacheEnabled} disabled={disabled} onCheckedChange={(cacheEnabled) => void apply({ translation: { cacheEnabled } })} />
          <SwitchRow id="settings-translation-glossary-check" label={t("术语表校验")} description={t("翻译后检查译文是否遗漏术语表中的译法。")} checked={value.glossaryCheck} disabled={disabled} onCheckedChange={(glossaryCheck) => void apply({ translation: { glossaryCheck } })} />
          <SwitchRow id="settings-translation-speculative" label={t("推测翻译")} description={t("流式识别时提前翻译未完成字幕，降低最终字幕延迟。")} checked={value.speculativeTranslation} disabled={disabled} onCheckedChange={(speculativeTranslation) => void apply({ translation: { speculativeTranslation } })} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3">
          <div className="min-w-0 space-y-1"><p className="text-[12.5px] font-medium text-ink">{t("翻译缓存")}</p><p className="text-[11px] leading-relaxed text-ink-faint">{t("清空后相同原文会重新请求翻译服务。")}</p></div>
          <BusyButton variant="outline" size="sm" icon={Trash2} busy={clearingCache} disabled={disabled || !value.cacheEnabled} onClick={() => { setClearCacheError(null); setClearCacheOpen(true); }}>{t("清空翻译缓存")}</BusyButton>
        </div>
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-muted">{t("译文偏好记忆")}</span>
          <Button variant="outline" size="sm" disabled={disabled || memoryEntries.length === 0 || memoryQuery.isLoading} onClick={() => setClearMemoryOpen(true)}><Trash2 aria-hidden="true" />{t("清空记忆")}</Button>
        </div>
        <SwitchRow id="settings-translation-memory-enabled" label={t("启用译文偏好记忆")} description={t("人工编辑过的译文会被记住；后续相同原文会直接复用，不再请求翻译服务。")} checked={value.memoryEnabled} disabled={disabled} onCheckedChange={(memoryEnabled) => void apply({ translation: { memoryEnabled } })} />
        {memoryQuery.isLoading ? <p className="flex items-center gap-1.5 text-[11.5px] text-ink-faint"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("正在加载译文记忆…")}</p>
          : memoryQuery.isError ? <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text"><span>{t("加载译文记忆失败：{error}", { error: toErrorMessage(memoryQuery.error) })}</span><Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => void memoryQuery.refetch()} disabled={memoryQuery.isFetching} aria-busy={memoryQuery.isFetching}><RefreshCw className={cn("h-3 w-3", memoryQuery.isFetching && "animate-spin")} aria-hidden="true" />{t("重试")}</Button></div>
            : memoryEntries.length === 0 ? <p className="text-xs leading-relaxed text-ink-muted">{t("还没有译文偏好记忆。人工编辑译文后会记录在这里。")}</p>
              : (
                <>
                  <p className="text-[11.5px] text-ink-faint">{memoryEntries.length > visibleMemoryEntries.length ? t("共 {count} 条，仅显示前 {shown} 条", { count: memoryEntries.length, shown: visibleMemoryEntries.length }) : t("共 {count} 条", { count: memoryEntries.length })}</p>
                  <ul aria-label={t("译文偏好记忆")} className="flex flex-col gap-1.5">
                    {visibleMemoryEntries.map((entry) => (
                      <li key={entry.id} className="flex items-start justify-between gap-2 rounded-lg border border-line px-3 py-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline">{t(languageLabel(entry.targetLang))}</Badge>
                            <span className="text-[10.5px] text-ink-faint">{formatMemoryTime(entry.updatedAt)}</span>
                          </div>
                          <p className="break-words text-[12.5px] text-ink">{entry.source}<span className="mx-1.5 text-ink-faint" aria-hidden="true">→</span><span className="text-ink-muted">{entry.translated}</span></p>
                        </div>
                        <Button variant="ghost" size="icon-sm" aria-label={t("删除译文记忆")} disabled={disabled || deletingMemoryId === entry.id} onClick={() => void handleDeleteMemory(entry)} className="shrink-0 text-ink-faint hover:bg-destructive/10 hover:text-destructive-text">{deletingMemoryId === entry.id ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}</Button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
      </div>
      <div className="flex flex-col gap-2 border-t border-line pt-5">
        <span id="settings-translation-fallback-label" className="text-xs font-medium text-ink-muted">{t("备用翻译服务")}</span>
        <div role="group" aria-labelledby="settings-translation-fallback-label" className="flex flex-wrap gap-2">
          {fallbackOptions.map((option) => {
            const active = value.fallbackProviders.includes(option.value);
            return <button key={option.value} type="button" aria-pressed={active} disabled={disabled} onClick={() => toggleFallback(option.value, !active)} className={cn("rounded-lg border px-3 py-1.5 text-[12.5px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50", active ? "border-primary/35 bg-accent-soft text-ink" : "border-line text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink")}>{t(option.label)}</button>;
          })}
        </div>
        <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("主服务失败时按顺序尝试已启用的备用服务。")}</p>
      </div>
      <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
        <SwitchRow id="settings-translation-bidirectional" label={t("双向翻译")} description={t("同时翻译为主目标语言与次要目标语言，适合中英互译。")} checked={value.bidirectional} disabled={disabled} onCheckedChange={handleBidirectionalChange} />
        {value.bidirectional ? (
          <Field id="settings-translation-secondary-target" label={t("次要目标语言")}>
            <Select value={value.secondaryTargetLanguage} onValueChange={handleSecondaryLanguageChange} disabled={disabled}>
              <SelectTrigger id="settings-translation-secondary-target" aria-label={t("次要目标语言")}><SelectValue placeholder={t("选择语言")} /></SelectTrigger>
              <SelectContent>{secondaryOptions.map((option) => <SelectItem key={option.code} value={option.code}>{option.name}</SelectItem>)}</SelectContent>
            </Select>
            <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("次要目标语言不能与目标语言相同。")}</p>
          </Field>
        ) : null}
      </div>
      <div className="flex flex-col gap-2 border-t border-line pt-5">
        <span id="settings-translation-extra-label" className="text-xs font-medium text-ink-muted">{t("额外目标语言")}</span>
        <div role="group" aria-labelledby="settings-translation-extra-label" className="flex flex-wrap gap-2">
          {extraLanguageOptions.map((language) => {
            const active = value.extraTargetLanguages.includes(language.code);
            return <button key={language.code} type="button" aria-pressed={active} disabled={disabled} onClick={() => toggleExtraLanguage(language.code, !active)} className={cn("rounded-lg border px-3 py-1.5 text-[12.5px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50", active ? "border-primary/35 bg-accent-soft text-ink" : "border-line text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink")}>{language.name}</button>;
          })}
        </div>
        <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("在目标语言与次要目标语言之外，同时把每条字幕翻译为这些语言。")}</p>
        {value.extraTargetLanguages.length > 0 ? <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("已选择：{languages}", { languages: value.extraTargetLanguages.map((code) => languageLabel(code)).join("、") })}</p> : null}
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <span className="text-xs font-medium text-ink-muted">{t("说话人语言映射")}</span>
            <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("为指定说话人单独设置目标语言；未映射的说话人使用默认目标语言。")}</p>
            <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("需要先在「语音识别」中启用说话人分离，映射才会生效。")}</p>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={addSpeakerLanguage}><Plus aria-hidden="true" />{t("添加说话人")}</Button>
        </div>
        {speakerEntries.length === 0 ? <p className="text-xs leading-relaxed text-ink-muted">{t("还没有说话人语言映射。")}</p> : (
          <ul aria-label={t("说话人语言映射")} className="flex flex-col gap-2">
            {speakerEntries.map(([label, lang]) => (
              <li key={label} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                <SettingTextInput id={`settings-translation-speaker-${label}`} ariaLabel={t("说话人名称")} value={label} placeholder={t("例如：说话人 1")} disabled={disabled} onCommit={(next) => renameSpeakerLanguage(label, next)} />
                <LanguageSelect id={`settings-translation-speaker-lang-${label}`} ariaLabel={t("说话人目标语言")} value={lang} onChange={(next) => setSpeakerLanguage(label, next)} disabled={disabled} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t("删除说话人映射 {name}", { name: label })} disabled={disabled} onClick={() => removeSpeakerLanguage(label)} className="text-ink-faint hover:bg-destructive/10 hover:text-destructive-text"><Trash2 aria-hidden="true" /></Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center gap-3">
          <BusyButton variant="outline" icon={Sparkles} busy={testing} onClick={() => void test()}>{t("测试翻译")}</BusyButton>
          <span className="text-[11.5px] text-ink-faint">{t("使用当前配置试译：“{sentence}”", { sentence: TEST_SENTENCE })}</span>
        </div>
        {result ? <div role="status" className="panel-inset px-3.5 py-3"><p className="text-[11px] font-medium text-success-text">{t("译文")}{result.detectedSource ? ` · ${t("检测到 {language}", { language: t(languageLabel(result.detectedSource)) })}` : ""}{result.provider ? ` · ${t("服务商")} ${t(TRANSLATION_LABELS[result.provider as TranslationProviderKind] ?? result.provider)}` : ""}{result.tokensIn !== null || result.tokensOut !== null ? ` · ${t("Token")} ${result.tokensIn ?? 0}/${result.tokensOut ?? 0}` : ""}</p><p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink">{result.text}</p></div> : null}
        {failure ? <p role="alert" className="break-words text-xs text-destructive-text">{t("测试翻译失败：{failure}", { failure })}</p> : null}
      </div>
      <Dialog open={profileDialogOpen} onOpenChange={(open) => { if (!open && !savingProfile) setProfileDialogOpen(false); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t("保存为术语表")}</DialogTitle><DialogDescription>{t("为当前术语表输入一个名称，之后可随时切换使用。")}</DialogDescription></DialogHeader>
          <Field id="settings-translation-profile-name" label={t("术语表名称")}>
            <Input id="settings-translation-profile-name" autoFocus value={profileName} maxLength={60} placeholder={t("例如：产品术语")} onChange={(event) => setProfileName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void handleSaveProfile(); } }} />
          </Field>
          <DialogFooter><Button variant="outline" size="sm" onClick={() => setProfileDialogOpen(false)} disabled={savingProfile}>{t("取消")}</Button><BusyButton size="sm" icon={Save} busy={savingProfile} disabled={profileName.trim() === ""} onClick={() => void handleSaveProfile()}>{t("保存")}</BusyButton></DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={deleteProfile !== null} title={t("删除术语表")} description={t("确定删除术语表「{name}」吗？已写入文本框的内容不会改变。", { name: deleteProfile?.name ?? "" })} confirmLabel={t("确认删除")} icon={Trash2} busy={deletingProfile} onCancel={() => setDeleteProfile(null)} onConfirm={handleDeleteProfile} />
      <ConfirmDialog open={clearMemoryOpen} title={t("清空译文记忆")} description={t("确定清空全部 {count} 条译文偏好记忆吗？此操作无法撤销。", { count: memoryEntries.length })} confirmLabel={t("确认清空")} icon={Trash2} busy={clearingMemory} onCancel={() => setClearMemoryOpen(false)} onConfirm={handleClearMemory} />
      <ConfirmDialog open={clearCacheOpen} title={t("清空翻译缓存")} description={t("确定清空翻译缓存吗？清空后相同原文会重新请求翻译服务。")} confirmLabel={t("确认清空")} icon={Trash2} busy={clearingCache} disabled={!value.cacheEnabled} error={clearCacheError} onCancel={() => { if (!clearingCache) { setClearCacheOpen(false); setClearCacheError(null); } }} onConfirm={handleClearCache} />
    </div>
  );
}
