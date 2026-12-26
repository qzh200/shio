import { useState } from "react";
import { Globe, LoaderCircle, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { testTranslation } from "@/lib/api/session";
import { languageLabel } from "@/lib/languages";
import type {
  TranslateOutput,
  TranslationProviderKind,
  TranslationSettings,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { LanguageSelect } from "../LanguageSelect";

const TEST_SENTENCE = "Hello, how are you?";

const PROVIDER_OPTIONS: ReadonlyArray<{
  value: TranslationProviderKind;
  label: string;
}> = [
  { value: "google", label: "Google 翻译" },
  { value: "deepl", label: "DeepL" },
  { value: "microsoft", label: "Microsoft Translator" },
  { value: "llm", label: "LLM (OpenAI 兼容)" },
  { value: "libretranslate", label: "LibreTranslate" },
];

export interface TranslationSectionProps {
  value: TranslationSettings;
  onChange: (next: TranslationSettings) => void;
}

export function TranslationSection({ value, onChange }: TranslationSectionProps) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TranslateOutput | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const handleProviderChange = (provider: TranslationProviderKind) => {
    if (provider === value.provider) return;
    onChange({ ...value, provider });
    setResult(null);
    setFailure(null);
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setFailure(null);
    try {
      const output = await testTranslation(TEST_SENTENCE);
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

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <Label htmlFor="settings-translation-provider">翻译服务</Label>
        <Select
          value={value.provider}
          onValueChange={(next) => handleProviderChange(next as TranslationProviderKind)}
        >
          <SelectTrigger id="settings-translation-provider" aria-label="翻译服务">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PROVIDER_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-translation-source">源语言</Label>
          <LanguageSelect
            id="settings-translation-source"
            ariaLabel="源语言"
            includeAuto
            value={value.sourceLanguage}
            onChange={(sourceLanguage) => onChange({ ...value, sourceLanguage })}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-translation-target">目标语言</Label>
          <LanguageSelect
            id="settings-translation-target"
            ariaLabel="目标语言"
            value={value.targetLanguage}
            onChange={(targetLanguage) => onChange({ ...value, targetLanguage })}
          />
        </div>
      </div>

      {value.provider === "google" ? (
        <p className="flex items-start gap-2 rounded-md border border-border bg-background px-3 py-2 text-[11px] leading-relaxed text-muted-foreground/85">
          <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          Google 翻译无需额外配置，保存后即可使用。
        </p>
      ) : null}

      {value.provider === "deepl" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-translation-deepl-api-key">DeepL API Key</Label>
            <Input
              id="settings-translation-deepl-api-key"
              type="password"
              autoComplete="off"
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx"
              value={value.deepl.apiKey}
              onChange={(event) =>
                onChange({ ...value, deepl: { ...value.deepl, apiKey: event.target.value } })
              }
            />
          </div>
          <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-background px-3 py-2.5">
            <div className="min-w-0 space-y-0.5">
              <Label htmlFor="settings-translation-deepl-pro" className="text-foreground">
                使用 DeepL Pro
              </Label>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                开启后使用 api.deepl.com，关闭则使用免费版 api-free.deepl.com。
              </p>
            </div>
            <Switch
              id="settings-translation-deepl-pro"
              aria-label="使用 DeepL Pro"
              checked={value.deepl.pro}
              onCheckedChange={(pro) =>
                onChange({ ...value, deepl: { ...value.deepl, pro } })
              }
            />
          </div>
        </div>
      ) : null}

      {value.provider === "microsoft" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-translation-microsoft-api-key">API Key</Label>
            <Input
              id="settings-translation-microsoft-api-key"
              type="password"
              autoComplete="off"
              value={value.microsoft.apiKey}
              onChange={(event) =>
                onChange({
                  ...value,
                  microsoft: { ...value.microsoft, apiKey: event.target.value },
                })
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-translation-microsoft-region">区域</Label>
            <Input
              id="settings-translation-microsoft-region"
              placeholder="例如 eastasia"
              value={value.microsoft.region}
              onChange={(event) =>
                onChange({
                  ...value,
                  microsoft: { ...value.microsoft, region: event.target.value },
                })
              }
            />
          </div>
        </div>
      ) : null}

      {value.provider === "llm" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2 sm:col-span-2">
            <Label htmlFor="settings-translation-llm-base-url">Base URL</Label>
            <Input
              id="settings-translation-llm-base-url"
              placeholder="http://localhost:11434/v1"
              value={value.llm.baseUrl}
              onChange={(event) =>
                onChange({ ...value, llm: { ...value.llm, baseUrl: event.target.value } })
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-translation-llm-api-key">API Key</Label>
            <Input
              id="settings-translation-llm-api-key"
              type="password"
              autoComplete="off"
              value={value.llm.apiKey}
              onChange={(event) =>
                onChange({ ...value, llm: { ...value.llm, apiKey: event.target.value } })
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-translation-llm-model">模型</Label>
            <Input
              id="settings-translation-llm-model"
              placeholder="qwen3:4b-instruct"
              value={value.llm.model}
              onChange={(event) =>
                onChange({ ...value, llm: { ...value.llm, model: event.target.value } })
              }
            />
          </div>
        </div>
      ) : null}

      {value.provider === "libretranslate" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-translation-libretranslate-base-url">Base URL</Label>
            <Input
              id="settings-translation-libretranslate-base-url"
              placeholder="https://libretranslate.com"
              value={value.libretranslate.baseUrl}
              onChange={(event) =>
                onChange({
                  ...value,
                  libretranslate: {
                    ...value.libretranslate,
                    baseUrl: event.target.value,
                  },
                })
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-translation-libretranslate-api-key">API Key</Label>
            <Input
              id="settings-translation-libretranslate-api-key"
              type="password"
              autoComplete="off"
              value={value.libretranslate.apiKey}
              onChange={(event) =>
                onChange({
                  ...value,
                  libretranslate: {
                    ...value.libretranslate,
                    apiKey: event.target.value,
                  },
                })
              }
            />
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-3 border-t border-border pt-4">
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
          <span className="text-[11px] text-muted-foreground">
            使用已保存的配置试译：“{TEST_SENTENCE}”
          </span>
        </div>
        {result ? (
          <div
            role="status"
            className="rounded-md border border-border bg-background px-3 py-2.5"
          >
            <p className="text-xs font-medium text-success-text">
              译文
              {result.detectedSource ? ` · 检测到 ${languageLabel(result.detectedSource)}` : ""}
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">
              {result.text}
            </p>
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
