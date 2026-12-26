import { Label } from "@/components/ui/label";
import type { OpenAiAsrConfig } from "@/types";
import { SecretField } from "./SecretField";
import { SettingTextInput } from "./SettingTextInput";

export interface AsrOpenAiFieldsProps {
  idPrefix: string;
  value: OpenAiAsrConfig;
  labelPrefix?: string;
  disabled?: boolean;
  onCommit: (patch: Partial<OpenAiAsrConfig>) => Promise<unknown | null> | void;
}

/** OpenAI 兼容语音识别配置字段：设置页与使用引导共用。 */
export function AsrOpenAiFields({
  idPrefix,
  value,
  labelPrefix = "",
  disabled,
  onCommit,
}: AsrOpenAiFieldsProps) {
  const baseUrlId = `${idPrefix}-base-url`;
  const apiKeyId = `${idPrefix}-api-key`;
  const modelId = `${idPrefix}-model`;
  const latinPrefix = labelPrefix === "" ? "" : `${labelPrefix} `;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Label htmlFor={baseUrlId}>{latinPrefix}Base URL</Label>
        <SettingTextInput
          id={baseUrlId}
          value={value.baseUrl}
          placeholder="https://api.openai.com/v1"
          disabled={disabled}
          onCommit={(baseUrl) => onCommit({ baseUrl })}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={apiKeyId}>{latinPrefix}API Key</Label>
        <SecretField
          id={apiKeyId}
          field="asrOpenai"
          inputLabel={`${latinPrefix}API Key`}
          placeholder="sk-…"
          disabled={disabled}
          onCommit={(apiKey) => onCommit({ apiKey })}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={modelId}>{labelPrefix}模型</Label>
        <SettingTextInput
          id={modelId}
          value={value.model}
          placeholder="whisper-1"
          disabled={disabled}
          onCommit={(model) => onCommit({ model })}
        />
      </div>
    </div>
  );
}
