import { useState } from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { clearTranslationCache } from "@/lib/api/providers";
import { testTranslation } from "@/lib/api/session";
import { useI18n } from "@/lib/i18n";
import { languageLabel, AUTO_LANGUAGE, LANGUAGES } from "@/lib/languages";
import { TRANSLATION_LABELS, TRANSLATION_PROVIDER_OPTIONS } from "@/lib/providers";
import type { Settings, SettingsPatch, TranslationProviderKind, TranslationTestOutput } from "@/types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AdvancedSection, BusyButton, ConfirmDialog, Field, NumberSliderField, SwitchRow } from "@/components/settings/fields";
import { LlmAdvancedFields, TranslationProviderFields } from "@/components/settings/TranslationProviderFields";
import { useRequest } from "../helpers";
import { useProviderTest } from "../useSettings";
const TEST_SENTENCE = "Hello, how are you?";
/** DeepL 支持的目标语言码（仅用于界面内的软提示，不做硬校验）。 */
const DEEPL_TARGET_LANGUAGES: Record<string, true> = { "zh-CN": true, "zh-TW": true, en: true, ja: true, ko: true, fr: true, de: true, es: true, ru: true, pt: true, it: true, ar: true, tr: true, nl: true, pl: true, uk: true };
function LanguageSelect({ id, ariaLabel, includeAuto = false, value, onChange, disabled }: { id: string; ariaLabel: string; includeAuto?: boolean; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const { t } = useI18n(), base = includeAuto ? [{ code: AUTO_LANGUAGE, name: t(languageLabel(AUTO_LANGUAGE)) }, ...LANGUAGES] : LANGUAGES;
  const options = value === "" || base.some((option) => option.code === value) ? base : [...base, { code: value, name: languageLabel(value) }];
  return <Select value={value} onValueChange={onChange} disabled={disabled}><SelectTrigger id={id} aria-label={ariaLabel} className="w-full"><SelectValue placeholder={t("选择语言")} /></SelectTrigger><SelectContent>{options.map((option) => <SelectItem key={option.code} value={option.code}>{option.name}</SelectItem>)}</SelectContent></Select>;
}
export interface TranslationSectionProps { settings: Settings }
/** 翻译服务商、语言与高级参数：所有修改自动保存。 */
export function TranslationSection({ settings }: TranslationSectionProps) {
  const { t } = useI18n(), value = settings.translation, disabled = !value.enabled;
  const { apply, reset, test, testing, result, failure } = useProviderTest<TranslationTestOutput>(settings, (latest) => testTranslation(TEST_SENTENCE, latest), () => toast.success(t("测试翻译成功")), "测试翻译失败");
  const { busy: clearingCache, error: clearCacheError, setError: setClearCacheError, run: runClearCache } = useRequest();
  const [clearCacheOpen, setClearCacheOpen] = useState(false);
  const showDeeplWarning = value.provider === "deepl" && DEEPL_TARGET_LANGUAGES[value.targetLanguage] !== true;
  const secondaryBase = LANGUAGES.filter((language) => language.code !== value.targetLanguage), secondaryOptions = secondaryBase.some((language) => language.code === value.secondaryTargetLanguage) ? secondaryBase : [{ code: value.secondaryTargetLanguage, name: languageLabel(value.secondaryTargetLanguage) }, ...secondaryBase];
  const commit = (translation: NonNullable<SettingsPatch["translation"]>) => void apply({ translation });
  const fallbackFor = (targetLanguage: string) => LANGUAGES.find((language) => language.code !== targetLanguage)?.code ?? value.secondaryTargetLanguage;
  const handleProviderChange = (provider: TranslationProviderKind) => { if (provider === value.provider) return; reset(); commit({ provider }); };
  const handleTargetLanguageChange = (targetLanguage: string) => { if (targetLanguage === value.targetLanguage) return; if (value.bidirectional && targetLanguage === value.secondaryTargetLanguage) { commit({ targetLanguage, secondaryTargetLanguage: fallbackFor(targetLanguage) }); return; } commit({ targetLanguage }); };
  const handleBidirectionalChange = (bidirectional: boolean) => { if (!bidirectional) { commit({ bidirectional: false }); return; } if (value.secondaryTargetLanguage === value.targetLanguage) { commit({ bidirectional: true, secondaryTargetLanguage: fallbackFor(value.targetLanguage) }); return; } commit({ bidirectional: true }); };
  const handleSecondaryLanguageChange = (secondaryTargetLanguage: string) => { if (secondaryTargetLanguage === value.secondaryTargetLanguage) return; commit({ secondaryTargetLanguage }); };
  const handleClearCache = () => runClearCache(async () => { const count = await clearTranslationCache(); setClearCacheOpen(false); toast.success(t("已清空 {count} 条缓存", { count })); }, { prefix: "清空翻译缓存失败", toast: false });
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2"><Field id="settings-translation-provider" label={t("翻译服务")} className="sm:col-span-2"><Select value={value.provider} onValueChange={(next) => handleProviderChange(next as TranslationProviderKind)}><SelectTrigger id="settings-translation-provider" aria-label={t("翻译服务")}><SelectValue /></SelectTrigger><SelectContent>{TRANSLATION_PROVIDER_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent></Select></Field><Field id="settings-translation-source" label={t("源语言")}><LanguageSelect id="settings-translation-source" ariaLabel={t("源语言")} includeAuto value={value.sourceLanguage} onChange={(sourceLanguage) => commit({ sourceLanguage })} /></Field><Field id="settings-translation-target" label={t("目标语言")}><LanguageSelect id="settings-translation-target" ariaLabel={t("目标语言")} value={value.targetLanguage} onChange={handleTargetLanguageChange} /></Field></div>
      {showDeeplWarning ? <p className="text-[11.5px] leading-relaxed text-warning-text">{t("DeepL 不支持当前目标语言，译文可能失败；请更换目标语言或翻译服务。")}</p> : null}
      <SwitchRow id="settings-translation-enabled" label={t("启用翻译")} description={t("关闭后仅识别语音并显示原文，不调用翻译服务。")} checked={value.enabled} onCheckedChange={(enabled) => commit({ enabled })} />
      {!value.enabled ? <p role="status" className="rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3 text-[11.5px] leading-relaxed text-ink-muted">{t("翻译已关闭：字幕只显示原文，重试与缓存设置不会生效。")}</p> : null}
      <TranslationProviderFields idPrefix="settings-translation" value={value} onCommit={(translationPatch) => apply({ translation: translationPatch })} />
      <div className="flex flex-col gap-3 border-t border-line pt-5"><div className="flex flex-wrap items-center gap-3"><BusyButton variant="outline" icon={Sparkles} busy={testing} onClick={() => void test()}>{t("测试翻译")}</BusyButton><span className="text-[11.5px] text-ink-faint">{t("使用当前配置试译：“{sentence}”", { sentence: TEST_SENTENCE })}</span></div>
        {result ? <div role="status" className="panel-inset px-3.5 py-3"><p className="text-[11px] font-medium text-success-text">{t("译文")}{result.detectedSource ? ` · ${t("检测到 {language}", { language: t(languageLabel(result.detectedSource)) })}` : ""}{result.provider ? ` · ${t("服务商")} ${t(TRANSLATION_LABELS[result.provider as TranslationProviderKind] ?? result.provider)}` : ""}{result.tokensIn !== null || result.tokensOut !== null ? ` · ${t("Token")} ${result.tokensIn ?? 0}/${result.tokensOut ?? 0}` : ""}</p><p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink">{result.text}</p></div> : null}
        {failure ? <p role="alert" className="break-words text-xs text-destructive-text">{t("测试翻译失败：{failure}", { failure })}</p> : null}</div>
      <AdvancedSection>
        <NumberSliderField label={t("最大重试次数")} value={value.retryMaxAttempts} min={1} max={5} step={1} unit={t("次")} hint={t("翻译请求失败后自动重试的最大次数。")} disabled={disabled} onCommit={(retryMaxAttempts) => commit({ retryMaxAttempts })} />
        <NumberSliderField label={t("重试基础间隔")} value={value.retryBaseDelayMs} min={100} max={5000} step={100} unit="ms" hint={t("指数退避的起始等待时间，后续每次重试按倍数递增。")} disabled={disabled} onCommit={(retryBaseDelayMs) => commit({ retryBaseDelayMs })} />
        <SwitchRow id="settings-translation-cache-enabled" label={t("启用翻译缓存")} description={t("相同原文在短时间内复用译文，减少重复请求。")} checked={value.cacheEnabled} disabled={disabled} onCheckedChange={(cacheEnabled) => commit({ cacheEnabled })} />
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3 sm:col-span-2"><div className="min-w-0 space-y-1"><p className="text-[12.5px] font-medium text-ink">{t("翻译缓存")}</p><p className="text-[11px] leading-relaxed text-ink-faint">{t("清空后相同原文会重新请求翻译服务。")}</p></div><BusyButton variant="outline" size="sm" icon={Trash2} busy={clearingCache} disabled={disabled || !value.cacheEnabled} onClick={() => { setClearCacheError(null); setClearCacheOpen(true); }}>{t("清空翻译缓存")}</BusyButton></div>
        <SwitchRow id="settings-translation-speculative" label={t("推测翻译")} description={t("流式识别时提前翻译未完成字幕，降低最终字幕延迟。")} checked={value.speculativeTranslation} disabled={disabled} onCheckedChange={(speculativeTranslation) => commit({ speculativeTranslation })} />
        <SwitchRow id="settings-translation-bidirectional" label={t("双向翻译")} description={t("同时翻译为主目标语言与次要目标语言，适合中英互译。")} checked={value.bidirectional} disabled={disabled} onCheckedChange={handleBidirectionalChange} />
        {value.bidirectional ? <Field id="settings-translation-secondary-target" label={t("次要目标语言")}><Select value={value.secondaryTargetLanguage} onValueChange={handleSecondaryLanguageChange} disabled={disabled}><SelectTrigger id="settings-translation-secondary-target" aria-label={t("次要目标语言")}><SelectValue placeholder={t("选择语言")} /></SelectTrigger><SelectContent>{secondaryOptions.map((option) => <SelectItem key={option.code} value={option.code}>{option.name}</SelectItem>)}</SelectContent></Select><p className="text-[11.5px] leading-relaxed text-ink-faint">{t("次要目标语言不能与目标语言相同。")}</p></Field> : null}
        {value.provider === "llm" ? <LlmAdvancedFields idPrefix="settings-translation" value={value} disabled={disabled} onCommit={(translationPatch) => apply({ translation: translationPatch })} /> : null}
      </AdvancedSection>
      <ConfirmDialog open={clearCacheOpen} title={t("清空翻译缓存")} description={t("确定清空翻译缓存吗？清空后相同原文会重新请求翻译服务。")} confirmLabel={t("确认清空")} icon={Trash2} busy={clearingCache} disabled={!value.cacheEnabled} error={clearCacheError} onCancel={() => { if (!clearingCache) { setClearCacheOpen(false); setClearCacheError(null); } }} onConfirm={handleClearCache} /></div>
  );
}
