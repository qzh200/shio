import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { testTranslation } from "@/lib/api/session";
import { languageLabel, AUTO_LANGUAGE, LANGUAGES } from "@/lib/languages";
import { TRANSLATION_PROVIDER_OPTIONS } from "@/lib/providers";
import type { Settings, TranslateOutput, TranslationProviderKind } from "@/types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BusyButton, Field, SettingTextarea } from "@/components/settings/fields";
import { TranslationProviderFields } from "@/components/settings/TranslationProviderFields";
import { useProviderTest } from "../useSettings";
const TEST_SENTENCE = "Hello, how are you?";
/** DeepL 支持的目标语言码（仅用于界面内的软提示，不做硬校验）。 */
const DEEPL_TARGET_LANGUAGES: Record<string, true> = { "zh-CN": true, "zh-TW": true, en: true, ja: true, ko: true, fr: true, de: true, es: true, ru: true, pt: true, it: true, ar: true, tr: true, nl: true, pl: true, uk: true };
function LanguageSelect({ id, ariaLabel, includeAuto = false, value, onChange }: { id: string; ariaLabel: string; includeAuto?: boolean; value: string; onChange: (value: string) => void }) {
  const base = includeAuto ? [{ code: AUTO_LANGUAGE, name: languageLabel(AUTO_LANGUAGE) }, ...LANGUAGES] : LANGUAGES;
  const options = value === "" || base.some((option) => option.code === value) ? base : [...base, { code: value, name: languageLabel(value) }];
  return <Select value={value} onValueChange={onChange}><SelectTrigger id={id} aria-label={ariaLabel} className="w-full"><SelectValue placeholder="选择语言" /></SelectTrigger><SelectContent>{options.map((option) => <SelectItem key={option.code} value={option.code}>{option.name}</SelectItem>)}</SelectContent></Select>;
}
export interface TranslationSectionProps { settings: Settings }
/** 翻译服务商、语言、术语表与连接测试：所有修改自动保存。 */
export function TranslationSection({ settings }: TranslationSectionProps) {
  const value = settings.translation;
  const { apply, reset, test, testing, result, failure } = useProviderTest<TranslateOutput>(settings, (latest) => testTranslation(TEST_SENTENCE, latest), () => toast.success("测试翻译成功"), "测试翻译失败");
  const showDeeplWarning = value.provider === "deepl" && DEEPL_TARGET_LANGUAGES[value.targetLanguage] !== true;
  const handleProviderChange = (provider: TranslationProviderKind) => { if (provider === value.provider) return; reset(); void apply({ translation: { provider } }); };
  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="settings-translation-provider" label="翻译服务" className="sm:col-span-2"><Select value={value.provider} onValueChange={(next) => handleProviderChange(next as TranslationProviderKind)}><SelectTrigger id="settings-translation-provider" aria-label="翻译服务"><SelectValue /></SelectTrigger><SelectContent>{TRANSLATION_PROVIDER_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select></Field>
        <Field id="settings-translation-source" label="源语言"><LanguageSelect id="settings-translation-source" ariaLabel="源语言" includeAuto value={value.sourceLanguage} onChange={(sourceLanguage) => void apply({ translation: { sourceLanguage } })} /></Field>
        <Field id="settings-translation-target" label="目标语言"><LanguageSelect id="settings-translation-target" ariaLabel="目标语言" value={value.targetLanguage} onChange={(targetLanguage) => void apply({ translation: { targetLanguage } })} /></Field>
      </div>
      {showDeeplWarning ? <p className="text-[11.5px] leading-relaxed text-warning-text">DeepL 不支持当前目标语言，译文可能失败；请更换目标语言或翻译服务。</p> : null}
      <TranslationProviderFields idPrefix="settings-translation" value={value} onCommit={(translationPatch) => apply({ translation: translationPatch })} />
      <Field id="settings-translation-glossary" label="术语表" className="border-t border-line pt-5">
        <SettingTextarea id="settings-translation-glossary" rows={4} value={value.glossary} placeholder="原文 = 译文" onCommit={(glossary) => apply({ translation: { glossary } })} />
        <p className="text-[11.5px] leading-relaxed text-ink-faint">每行一条，用于 LLM 翻译与本地语音识别提示。</p>
      </Field>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center gap-3">
          <BusyButton variant="outline" icon={Sparkles} busy={testing} onClick={() => void test()}>测试翻译</BusyButton>
          <span className="text-[11.5px] text-ink-faint">使用当前配置试译：“{TEST_SENTENCE}”</span>
        </div>
        {result ? <div role="status" className="panel-inset px-3.5 py-3"><p className="text-[11px] font-medium text-success-text">译文{result.detectedSource ? ` · 检测到 ${languageLabel(result.detectedSource)}` : ""}</p><p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink">{result.text}</p></div> : null}
        {failure ? <p role="alert" className="break-words text-xs text-destructive-text">测试翻译失败：{failure}</p> : null}
      </div>
    </div>
  );
}
