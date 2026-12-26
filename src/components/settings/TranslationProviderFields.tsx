import type { ReactNode } from "react";
import { Globe } from "lucide-react";
import type { SettingsPatch, TranslationSettings } from "@/types";
import { useI18n } from "@/lib/i18n";
import { SecretRow, SwitchRow, TextRow } from "./fields";
type TranslationPatch = NonNullable<SettingsPatch["translation"]>;
export interface TranslationProviderFieldsProps { idPrefix: string; value: TranslationSettings; labelPrefix?: string; disabled?: boolean; hideLibreBaseUrl?: boolean; onCommit: (patch: TranslationPatch) => Promise<unknown | null> | void }
/** 各翻译服务商专属配置字段：设置页与使用引导共用。 */
export function TranslationProviderFields({ idPrefix, value, labelPrefix = "", disabled, hideLibreBaseUrl = false, onCommit }: TranslationProviderFieldsProps) {
  const { t } = useI18n();
  const latinPrefix = labelPrefix === "" ? "" : `${labelPrefix} `, keyLabel = t(`${latinPrefix}API Key`);
  const grid = (children: ReactNode) => <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">{children}</div>;
  if (value.provider === "google") return (
    <p className="flex items-start gap-2.5 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3 text-xs leading-relaxed text-ink-muted"><Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />{t("Google 翻译无需额外配置。")}</p>
  );
  if (value.provider === "deepl") return grid(<>
    <SecretRow id={`${idPrefix}-deepl-api-key`} field="translationDeepl" label={`${latinPrefix}DeepL API Key`} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx" disabled={disabled} onCommit={(apiKey) => onCommit({ deepl: { apiKey } })} />
    <SwitchRow id={`${idPrefix}-deepl-pro`} label={t("使用 DeepL Pro")} description={t("开启后使用 Pro 接口，关闭则使用免费版接口。")} checked={value.deepl.pro} disabled={disabled} center onCheckedChange={(pro) => onCommit({ deepl: { pro } })} />
  </>);
  if (value.provider === "microsoft") return grid(<>
    <SecretRow id={`${idPrefix}-microsoft-api-key`} field="translationMicrosoft" label={keyLabel} disabled={disabled} onCommit={(apiKey) => onCommit({ microsoft: { apiKey } })} />
    <TextRow id={`${idPrefix}-microsoft-region`} label={t(`${labelPrefix}区域`)} value={value.microsoft.region} placeholder={t("例如 eastasia")} disabled={disabled} onCommit={(region) => onCommit({ microsoft: { region } })} />
  </>);
  if (value.provider === "llm") return grid(<>
    <TextRow id={`${idPrefix}-llm-base-url`} label={t(`${latinPrefix}服务地址`)} className="sm:col-span-2" value={value.llm.baseUrl} placeholder="http://localhost:11434/v1" disabled={disabled} onCommit={(baseUrl) => onCommit({ llm: { baseUrl } })} />
    <SecretRow id={`${idPrefix}-llm-api-key`} field="translationLlm" label={keyLabel} disabled={disabled} onCommit={(apiKey) => onCommit({ llm: { apiKey } })} />
    <TextRow id={`${idPrefix}-llm-model`} label={t(`${labelPrefix}模型`)} value={value.llm.model} placeholder="qwen3:4b-instruct" disabled={disabled} onCommit={(model) => onCommit({ llm: { model } })} />
  </>);
  return grid(<>
    {hideLibreBaseUrl ? null : <TextRow id={`${idPrefix}-libretranslate-base-url`} label={t(`${latinPrefix}服务地址`)} value={value.libretranslate.baseUrl} placeholder="https://libretranslate.com" disabled={disabled} onCommit={(baseUrl) => onCommit({ libretranslate: { baseUrl } })} />}
    <SecretRow id={`${idPrefix}-libretranslate-api-key`} field="translationLibretranslate" label={keyLabel} disabled={disabled} onCommit={(apiKey) => onCommit({ libretranslate: { apiKey } })} />
  </>);
}
