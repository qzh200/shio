import type { ReactNode } from "react";
import { Globe, Plus, Trash2 } from "lucide-react";
import type { CustomHeader, LlmDomainPreset, SettingsPatch, TranslationSettings } from "@/types";
import { useI18n } from "@/lib/i18n";
import { LLM_DOMAIN_PRESETS, LLM_PROVIDER_PRESETS } from "@/lib/providers";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Disclosure, Field, NumberField, NumberSliderField, SecretRow, SettingTextarea, SettingTextInput, SwitchRow, TextRow } from "./fields";
type TranslationPatch = NonNullable<SettingsPatch["translation"]>;
export interface TranslationProviderFieldsProps { idPrefix: string; value: TranslationSettings; labelPrefix?: string; disabled?: boolean; hideLibreBaseUrl?: boolean; onCommit: (patch: TranslationPatch) => Promise<unknown | null> | void }

function CustomHeadersEditor({ idPrefix, headers, disabled, onCommit }: { idPrefix: string; headers: CustomHeader[]; disabled?: boolean; onCommit: (headers: CustomHeader[]) => void }) {
  const { t } = useI18n();
  const update = (index: number, patch: Partial<CustomHeader>) => {
    onCommit(headers.map((header, current) => (current === index ? { ...header, ...patch } : header)));
  };
  return (
    <div className="flex flex-col gap-2 sm:col-span-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink-muted">{t("自定义请求头")}</span>
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onCommit([...headers, { name: "", value: "" }])}><Plus aria-hidden="true" />{t("添加请求头")}</Button>
      </div>
      {headers.length === 0 ? <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("未设置自定义请求头；配置 API Key 时会自动附加 Authorization: Bearer。")}</p> : (
        <ul className="flex flex-col gap-2">
          {headers.map((header, index) => (
            <li key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] items-center gap-2">
              <SettingTextInput id={`${idPrefix}-custom-header-name-${index}`} value={header.name} placeholder={t("请求头名称")} ariaLabel={t("请求头名称")} disabled={disabled} onCommit={(name) => update(index, { name })} />
              <SettingTextInput id={`${idPrefix}-custom-header-value-${index}`} value={header.value} placeholder={t("请求头值")} ariaLabel={t("请求头值")} disabled={disabled} onCommit={(value) => update(index, { value })} />
              <Button type="button" variant="ghost" size="icon-sm" aria-label={t("删除请求头 {index}", { index: index + 1 })} disabled={disabled} onClick={() => onCommit(headers.filter((_, current) => current !== index))} className="text-ink-faint hover:bg-destructive/10 hover:text-destructive-text"><Trash2 aria-hidden="true" /></Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LlmFields({ idPrefix, value, labelPrefix, latinPrefix, keyLabel, disabled, onCommit, grid }: {
  idPrefix: string; value: TranslationSettings; labelPrefix: string; latinPrefix: string; keyLabel: string; disabled?: boolean; onCommit: (patch: TranslationPatch) => Promise<unknown | null> | void; grid: (children: ReactNode) => ReactNode;
}) {
  const { t } = useI18n();
  const llm = value.llm;
  const matchedPreset = LLM_PROVIDER_PRESETS.find((preset) => preset.baseUrl === llm.baseUrl.trim());
  const presetValue = matchedPreset?.id ?? "custom";
  const domainOption = LLM_DOMAIN_PRESETS.find((option) => option.value === llm.domainPreset) ?? LLM_DOMAIN_PRESETS[0];
  const handlePresetChange = (next: string) => {
    const preset = LLM_PROVIDER_PRESETS.find((item) => item.id === next);
    if (preset) void onCommit({ llm: { baseUrl: preset.baseUrl, model: preset.model } });
  };
  return grid(<>
    <Field id={`${idPrefix}-llm-preset`} label={t("服务预设")} className="sm:col-span-2">
      <Select value={presetValue} onValueChange={handlePresetChange} disabled={disabled}>
        <SelectTrigger id={`${idPrefix}-llm-preset`} aria-label={t("服务预设")}><SelectValue placeholder={t("选择预设")} /></SelectTrigger>
        <SelectContent>
          {LLM_PROVIDER_PRESETS.map((preset) => <SelectItem key={preset.id} value={preset.id}>{t(preset.label)}</SelectItem>)}
          <SelectItem value="custom">{t("自定义")}</SelectItem>
        </SelectContent>
      </Select>
      <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("选择预设会自动填入服务地址与推荐模型，之后仍可手动修改。")}</p>
    </Field>
    <TextRow id={`${idPrefix}-llm-base-url`} label={t(`${latinPrefix}服务地址`)} className="sm:col-span-2" value={llm.baseUrl} placeholder="http://localhost:11434/v1" disabled={disabled} onCommit={(baseUrl) => onCommit({ llm: { baseUrl } })} />
    <SecretRow id={`${idPrefix}-llm-api-key`} field="translationLlm" label={keyLabel} disabled={disabled} onCommit={(apiKey) => onCommit({ llm: { apiKey } })} />
    <TextRow id={`${idPrefix}-llm-model`} label={t(`${labelPrefix}模型`)} value={llm.model} placeholder="qwen3:4b-instruct" disabled={disabled} onCommit={(model) => onCommit({ llm: { model } })} />
    <Disclosure title={t("高级选项")} className="sm:col-span-2">
      <Field id={`${idPrefix}-llm-domain-preset`} label={t("领域预设")} className="sm:col-span-2">
        <Select value={llm.domainPreset} onValueChange={(next) => void onCommit({ llm: { domainPreset: next as LlmDomainPreset } })} disabled={disabled}>
          <SelectTrigger id={`${idPrefix}-llm-domain-preset`} aria-label={t("领域预设")}><SelectValue /></SelectTrigger>
          <SelectContent>{LLM_DOMAIN_PRESETS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
        </Select>
        <p className="text-[11.5px] leading-relaxed text-ink-faint">{t(domainOption.hint)}</p>
      </Field>
      <NumberSliderField label={t("温度")} value={llm.temperature} min={0} max={2} step={0.1} decimals={1} disabled={disabled} hint={t("越低越稳定，越高越有创造性；翻译建议 0.1–0.5。")} onCommit={(temperature) => onCommit({ llm: { temperature } })} />
      <NumberField id={`${idPrefix}-llm-max-tokens`} label={t("最大输出 Token")} value={llm.maxTokens} min={0} max={32768} step={128} unit="tokens" disabled={disabled} hint={t("0 表示不限制输出长度。")} onCommit={(maxTokens) => onCommit({ llm: { maxTokens } })} />
      <NumberSliderField label={t("上下文条数")} value={llm.contextSize} min={0} max={20} step={1} disabled={disabled} hint={t("附带最近 N 条上下文帮助保持术语与语气一致；0 表示不附带。")} onCommit={(contextSize) => onCommit({ llm: { contextSize } })} />
      <NumberField id={`${idPrefix}-llm-input-price`} label={t("输入价格（每百万 Token）")} value={llm.priceInputPerMillion} min={0} max={10000} step={0.1} disabled={disabled} onCommit={(priceInputPerMillion) => onCommit({ llm: { priceInputPerMillion } })} />
      <NumberField id={`${idPrefix}-llm-output-price`} label={t("输出价格（每百万 Token）")} value={llm.priceOutputPerMillion} min={0} max={10000} step={0.1} disabled={disabled} hint={t("仅用于统计估算成本，0 表示不计费。")} onCommit={(priceOutputPerMillion) => onCommit({ llm: { priceOutputPerMillion } })} />
      <Field id={`${idPrefix}-llm-prompt-template`} label={t("自定义提示词模板")} className="sm:col-span-2">
        <SettingTextarea id={`${idPrefix}-llm-prompt-template`} rows={4} value={llm.promptTemplate} disabled={disabled} placeholder={"把下面的文本翻译成 {target}，遵守术语表：{glossary}；上下文：{context}\n{text}"} onCommit={(promptTemplate) => onCommit({ llm: { promptTemplate } })} />
        <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("留空使用内置提示词。可用占位符：{target}、{glossary}、{context}、{text}；模板中需包含 {text}。")}</p>
      </Field>
    </Disclosure>
  </>);
}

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
  if (value.provider === "llm") return <LlmFields idPrefix={idPrefix} value={value} labelPrefix={labelPrefix} latinPrefix={latinPrefix} keyLabel={keyLabel} disabled={disabled} onCommit={onCommit} grid={grid} />;
  if (value.provider === "baidu") return grid(<>
    <TextRow id={`${idPrefix}-baidu-app-id`} label={t("App ID")} value={value.baidu.appId} placeholder={t("百度翻译 App ID")} disabled={disabled} onCommit={(appId) => onCommit({ baidu: { appId } })} />
    <SecretRow id={`${idPrefix}-baidu-secret-key`} field="translationBaidu" label={t("密钥")} disabled={disabled} onCommit={(secretKey) => onCommit({ baidu: { secretKey } })} />
  </>);
  if (value.provider === "youdao") return grid(<>
    <TextRow id={`${idPrefix}-youdao-app-key`} label={t("应用 ID")} value={value.youdao.appKey} placeholder={t("有道智云应用 ID")} disabled={disabled} onCommit={(appKey) => onCommit({ youdao: { appKey } })} />
    <SecretRow id={`${idPrefix}-youdao-app-secret`} field="translationYoudao" label={t("应用密钥")} disabled={disabled} onCommit={(appSecret) => onCommit({ youdao: { appSecret } })} />
  </>);
  if (value.provider === "tencent") return grid(<>
    <TextRow id={`${idPrefix}-tencent-secret-id`} label={t("SecretId")} value={value.tencent.secretId} disabled={disabled} onCommit={(secretId) => onCommit({ tencent: { secretId } })} />
    <SecretRow id={`${idPrefix}-tencent-secret-key`} field="translationTencent" label={t("SecretKey")} disabled={disabled} onCommit={(secretKey) => onCommit({ tencent: { secretKey } })} />
    <TextRow id={`${idPrefix}-tencent-region`} label={t("地域")} value={value.tencent.region} placeholder="ap-guangzhou" disabled={disabled} onCommit={(region) => onCommit({ tencent: { region } })} />
    <TextRow id={`${idPrefix}-tencent-project-id`} label={t("项目 ID")} value={value.tencent.projectId} placeholder="0" disabled={disabled} onCommit={(projectId) => onCommit({ tencent: { projectId } })} />
  </>);
  if (value.provider === "azure") return grid(<>
    <SecretRow id={`${idPrefix}-azure-api-key`} field="translationAzure" label={keyLabel} disabled={disabled} onCommit={(apiKey) => onCommit({ azure: { apiKey } })} />
    <TextRow id={`${idPrefix}-azure-region`} label={t(`${labelPrefix}区域`)} value={value.azure.region} placeholder="eastasia" disabled={disabled} onCommit={(region) => onCommit({ azure: { region } })} />
  </>);
  if (value.provider === "volcengine") return grid(<>
    <TextRow id={`${idPrefix}-volcengine-access-key`} label="Access Key" value={value.volcengine.accessKey} disabled={disabled} onCommit={(accessKey) => onCommit({ volcengine: { accessKey } })} />
    <SecretRow id={`${idPrefix}-volcengine-secret-key`} field="translationVolcengine" label="Secret Key" disabled={disabled} onCommit={(secretKey) => onCommit({ volcengine: { secretKey } })} />
    <TextRow id={`${idPrefix}-volcengine-app-id`} label={t("App ID（可选）")} value={value.volcengine.appId} disabled={disabled} onCommit={(appId) => onCommit({ volcengine: { appId } })} />
  </>);
  if (value.provider === "custom") return grid(<>
    <TextRow id={`${idPrefix}-custom-url`} label={t(`${latinPrefix}服务地址`)} className="sm:col-span-2" value={value.custom.url} placeholder="https://example.com/translate" disabled={disabled} onCommit={(url) => onCommit({ custom: { url } })} />
    <SecretRow id={`${idPrefix}-custom-api-key`} field="translationCustom" label={keyLabel} disabled={disabled} onCommit={(apiKey) => onCommit({ custom: { apiKey } })} />
    <p className="text-[11.5px] leading-relaxed text-ink-faint sm:col-span-2 sm:col-start-2">{t("请求为 POST JSON（text、source、target、context、glossary），响应需包含 text、translation 或 translated 字段。")}</p>
    <CustomHeadersEditor idPrefix={idPrefix} headers={value.custom.headers} disabled={disabled} onCommit={(headers) => onCommit({ custom: { headers } })} />
  </>);
  return grid(<>
    {hideLibreBaseUrl ? null : <TextRow id={`${idPrefix}-libretranslate-base-url`} label={t(`${latinPrefix}服务地址`)} value={value.libretranslate.baseUrl} placeholder="https://libretranslate.com" disabled={disabled} onCommit={(baseUrl) => onCommit({ libretranslate: { baseUrl } })} />}
    <SecretRow id={`${idPrefix}-libretranslate-api-key`} field="translationLibretranslate" label={keyLabel} disabled={disabled} onCommit={(apiKey) => onCommit({ libretranslate: { apiKey } })} />
  </>);
}
