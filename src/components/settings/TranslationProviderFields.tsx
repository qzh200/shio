import { Globe } from "lucide-react";
import type { SettingsPatch, TranslationSettings } from "@/types";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { SecretField } from "./SecretField";
import { SettingTextInput } from "./SettingTextInput";

type TranslationPatch = NonNullable<SettingsPatch["translation"]>;

export interface TranslationProviderFieldsProps {
  idPrefix: string;
  value: TranslationSettings;
  labelPrefix?: string;
  disabled?: boolean;
  onCommit: (patch: TranslationPatch) => Promise<unknown | null> | void;
}

/** 各翻译服务商专属配置字段：设置页与使用引导共用。 */
export function TranslationProviderFields({
  idPrefix,
  value,
  labelPrefix = "",
  disabled,
  onCommit,
}: TranslationProviderFieldsProps) {
  const latinPrefix = labelPrefix === "" ? "" : `${labelPrefix} `;

  if (value.provider === "google") {
    return (
      <p className="flex items-start gap-2.5 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3 text-xs leading-relaxed text-ink-muted">
        <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
        Google 翻译无需额外配置，更改立即生效。
      </p>
    );
  }

  if (value.provider === "deepl") {
    const keyId = `${idPrefix}-deepl-api-key`;
    const proId = `${idPrefix}-deepl-pro`;
    const keyLabel = `${latinPrefix}DeepL API Key`;
    return (
      <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor={keyId}>{keyLabel}</Label>
          <SecretField
            id={keyId}
            field="translationDeepl"
            inputLabel={keyLabel}
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx"
            disabled={disabled}
            onCommit={(apiKey) => onCommit({ deepl: { apiKey } })}
          />
        </div>
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-[var(--surface-1)] px-3.5 py-3">
          <div className="min-w-0 space-y-1">
            <Label htmlFor={proId} className="text-ink">
              使用 DeepL Pro
            </Label>
            <p className="text-[11px] leading-relaxed text-ink-faint">
              开启后使用 api.deepl.com，关闭则使用免费版 api-free.deepl.com。
            </p>
          </div>
          <Switch
            id={proId}
            aria-label="使用 DeepL Pro"
            checked={value.deepl.pro}
            disabled={disabled}
            onCheckedChange={(pro) => onCommit({ deepl: { pro } })}
          />
        </div>
      </div>
    );
  }

  if (value.provider === "microsoft") {
    const keyId = `${idPrefix}-microsoft-api-key`;
    const regionId = `${idPrefix}-microsoft-region`;
    const keyLabel = `${latinPrefix}API Key`;
    return (
      <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor={keyId}>{keyLabel}</Label>
          <SecretField
            id={keyId}
            field="translationMicrosoft"
            inputLabel={keyLabel}
            disabled={disabled}
            onCommit={(apiKey) => onCommit({ microsoft: { apiKey } })}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={regionId}>{labelPrefix}区域</Label>
          <SettingTextInput
            id={regionId}
            value={value.microsoft.region}
            placeholder="例如 eastasia"
            disabled={disabled}
            onCommit={(region) => onCommit({ microsoft: { region } })}
          />
        </div>
      </div>
    );
  }

  if (value.provider === "llm") {
    const baseUrlId = `${idPrefix}-llm-base-url`;
    const keyId = `${idPrefix}-llm-api-key`;
    const modelId = `${idPrefix}-llm-model`;
    const keyLabel = `${latinPrefix}API Key`;
    return (
      <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2 sm:col-span-2">
          <Label htmlFor={baseUrlId}>{latinPrefix}Base URL</Label>
          <SettingTextInput
            id={baseUrlId}
            value={value.llm.baseUrl}
            placeholder="http://localhost:11434/v1"
            disabled={disabled}
            onCommit={(baseUrl) => onCommit({ llm: { baseUrl } })}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={keyId}>{keyLabel}</Label>
          <SecretField
            id={keyId}
            field="translationLlm"
            inputLabel={keyLabel}
            disabled={disabled}
            onCommit={(apiKey) => onCommit({ llm: { apiKey } })}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={modelId}>{labelPrefix}模型</Label>
          <SettingTextInput
            id={modelId}
            value={value.llm.model}
            placeholder="qwen3:4b-instruct"
            disabled={disabled}
            onCommit={(model) => onCommit({ llm: { model } })}
          />
        </div>
      </div>
    );
  }

  const baseUrlId = `${idPrefix}-libretranslate-base-url`;
  const keyId = `${idPrefix}-libretranslate-api-key`;
  const keyLabel = `${latinPrefix}API Key`;
  return (
    <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
      <div className="flex flex-col gap-2">
        <Label htmlFor={baseUrlId}>{latinPrefix}Base URL</Label>
        <SettingTextInput
          id={baseUrlId}
          value={value.libretranslate.baseUrl}
          placeholder="https://libretranslate.com"
          disabled={disabled}
          onCommit={(baseUrl) => onCommit({ libretranslate: { baseUrl } })}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={keyId}>{keyLabel}</Label>
        <SecretField
          id={keyId}
          field="translationLibretranslate"
          inputLabel={keyLabel}
          disabled={disabled}
          onCommit={(apiKey) => onCommit({ libretranslate: { apiKey } })}
        />
      </div>
    </div>
  );
}
