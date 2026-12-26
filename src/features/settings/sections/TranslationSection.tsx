import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { testTranslation } from "@/lib/api/session";
import { languageLabel } from "@/lib/languages";
import { TRANSLATION_PROVIDER_OPTIONS } from "@/lib/providers";
import type {
  Settings,
  SettingsPatch,
  TranslateOutput,
  TranslationProviderKind,
  TranslationSettings,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SettingTextarea } from "@/components/settings/SettingTextarea";
import { TranslationProviderFields } from "@/components/settings/TranslationProviderFields";
import { LanguageSelect } from "../LanguageSelect";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "../useSettings";

const TEST_SENTENCE = "Hello, how are you?";

/** DeepL 支持的目标语言码（仅用于界面内的软提示，不做硬校验）。 */
const DEEPL_TARGET_LANGUAGES: Record<string, true> = {
  "zh-CN": true,
  "zh-TW": true,
  en: true,
  ja: true,
  ko: true,
  fr: true,
  de: true,
  es: true,
  ru: true,
  pt: true,
  it: true,
  ar: true,
  tr: true,
  nl: true,
  pl: true,
  uk: true,
};

export interface TranslationSectionProps {
  /** 当前已保存设置（查询缓存）。 */
  settings: Settings;
}

/** 翻译服务商、语言、术语表与连接测试：所有修改自动保存。 */
export function TranslationSection({ settings }: TranslationSectionProps) {
  const queryClient = useQueryClient();
  const patch = usePatchSettings();
  const latestPatchRef = useRef<Promise<unknown>>(Promise.resolve());
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TranslateOutput | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const value: TranslationSettings = settings.translation;

  const applyPatch = useCallback(
    (next: SettingsPatch) => {
      const promise = patch(next);
      latestPatchRef.current = promise;
      return promise;
    },
    [patch],
  );

  const handleProviderChange = (provider: TranslationProviderKind) => {
    if (provider === value.provider) return;
    setResult(null);
    setFailure(null);
    void applyPatch({ translation: { provider } });
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setFailure(null);
    try {
      // 等待失焦/防抖触发的在途补丁落盘，再用最新缓存（含正在保存的术语表/密钥）测试。
      await latestPatchRef.current.catch(() => undefined);
      const latest = queryClient.getQueryData<Settings>(SETTINGS_QUERY_KEY) ?? settings;
      const output = await testTranslation(TEST_SENTENCE, latest);
      setResult(output);
      toast.success("测试翻译成功");
    } catch (error) {
      const message = toErrorMessage(error);
      setFailure(message);
      toast.error(`测试翻译失败：${message}`);
    } finally {
      setTesting(false);
    }
  };

  const showDeeplWarning =
    value.provider === "deepl" && DEEPL_TARGET_LANGUAGES[value.targetLanguage] !== true;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2 sm:col-span-2">
          <Label htmlFor="settings-translation-provider">翻译服务</Label>
          <Select
            value={value.provider}
            onValueChange={(next) => handleProviderChange(next as TranslationProviderKind)}
          >
            <SelectTrigger id="settings-translation-provider" aria-label="翻译服务">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TRANSLATION_PROVIDER_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-translation-source">源语言</Label>
          <LanguageSelect
            id="settings-translation-source"
            ariaLabel="源语言"
            includeAuto
            value={value.sourceLanguage}
            onChange={(sourceLanguage) =>
              void applyPatch({ translation: { sourceLanguage } })
            }
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-translation-target">目标语言</Label>
          <LanguageSelect
            id="settings-translation-target"
            ariaLabel="目标语言"
            value={value.targetLanguage}
            onChange={(targetLanguage) =>
              void applyPatch({ translation: { targetLanguage } })
            }
          />
        </div>
      </div>

      {showDeeplWarning ? (
        <p className="text-[11.5px] leading-relaxed text-warning-text">
          DeepL 不支持当前目标语言，译文可能失败；请更换目标语言或翻译服务。
        </p>
      ) : null}

      <TranslationProviderFields
        idPrefix="settings-translation"
        value={value}
        onCommit={(translationPatch) => applyPatch({ translation: translationPatch })}
      />

      <div className="flex flex-col gap-2 border-t border-line pt-5">
        <Label htmlFor="settings-translation-glossary">术语表</Label>
        <SettingTextarea
          id="settings-translation-glossary"
          rows={4}
          value={value.glossary}
          placeholder="原文 = 译文"
          onCommit={(glossary) => applyPatch({ translation: { glossary } })}
        />
        <p className="text-[11.5px] leading-relaxed text-ink-faint">
          每行一条，用于 LLM 翻译与本地语音识别提示。
        </p>
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            onClick={() => void handleTest()}
            disabled={testing}
            aria-busy={testing}
          >
            {testing ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles aria-hidden="true" />
            )}
            测试翻译
          </Button>
          <span className="text-[11.5px] text-ink-faint">
            使用当前配置试译：“{TEST_SENTENCE}”
          </span>
        </div>
        {result ? (
          <div role="status" className="panel-inset px-3.5 py-3">
            <p className="text-[11px] font-medium text-success-text">
              译文
              {result.detectedSource ? ` · 检测到 ${languageLabel(result.detectedSource)}` : ""}
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink">{result.text}</p>
          </div>
        ) : null}
        {failure ? (
          <p role="alert" className="break-words text-xs text-destructive-text">
            测试翻译失败：{failure}
          </p>
        ) : null}
      </div>
    </div>
  );
}
