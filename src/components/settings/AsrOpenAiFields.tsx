import type { OpenAiAsrConfig } from "@/types";
import { useI18n } from "@/lib/i18n";
import { SecretRow, TextRow } from "./fields";
export interface AsrOpenAiFieldsProps { idPrefix: string; value: OpenAiAsrConfig; labelPrefix?: string; disabled?: boolean; onCommit: (patch: Partial<OpenAiAsrConfig>) => Promise<unknown | null> | void }
/** OpenAI 兼容语音识别配置字段：设置页与使用引导共用。 */
export function AsrOpenAiFields({ idPrefix, value, labelPrefix = "", disabled, onCommit }: AsrOpenAiFieldsProps) {
  const { t } = useI18n();
  const latinPrefix = labelPrefix === "" ? "" : `${labelPrefix} `;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <TextRow id={`${idPrefix}-base-url`} label={t(`${latinPrefix}服务地址`)} className="sm:col-span-2" value={value.baseUrl} placeholder="https://api.openai.com/v1" disabled={disabled} onCommit={(baseUrl) => onCommit({ baseUrl })} />
      <SecretRow id={`${idPrefix}-api-key`} field="asrOpenai" label={t(`${latinPrefix}API Key`)} placeholder="sk-…" disabled={disabled} onCommit={(apiKey) => onCommit({ apiKey })} />
      <TextRow id={`${idPrefix}-model`} label={t(`${labelPrefix}模型`)} value={value.model} placeholder="whisper-1" disabled={disabled} onCommit={(model) => onCommit({ model })} />
    </div>
  );
}
