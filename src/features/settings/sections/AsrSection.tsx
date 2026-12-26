import { useState } from "react";
import { Cloud, HardDrive, LoaderCircle, Play, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { testAsr } from "@/lib/api/session";
import { languageLabel } from "@/lib/languages";
import { ASR_PROVIDER_OPTIONS } from "@/lib/providers";
import type {
  AsrOutput,
  AsrProviderKind,
  AsrSettings,
  ModelDownloadSource,
  Settings,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ModelManager } from "../ModelManager";

const PROVIDER_ICONS: Record<AsrProviderKind, LucideIcon> = {
  whisper_local: HardDrive,
  openai: Cloud,
};

const DOWNLOAD_SOURCE_OPTIONS: ReadonlyArray<{ value: ModelDownloadSource; label: string }> = [
  { value: "official", label: "官方 HuggingFace" },
  { value: "mirror", label: "国内镜像 hf-mirror" },
];

export interface AsrSectionProps {
  value: AsrSettings;
  onChange: (next: AsrSettings) => void;
  /** 当前完整表单草稿；「测试识别」直接使用未保存的配置。 */
  settings: Settings;
}

export function AsrSection({ value, onChange, settings }: AsrSectionProps) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<AsrOutput | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const handleProviderChange = (provider: AsrProviderKind) => {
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
      const output = await testAsr(settings);
      setResult(output);
      toast.success(
        output.text.trim() ? `识别成功：${output.text}` : "识别完成，但未识别到文本",
      );
    } catch (error) {
      const message = toErrorMessage(error);
      setFailure(message);
      toast.error(`测试识别失败：${message}`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <span id="settings-asr-provider-label" className="text-xs font-medium text-ink-muted">
          识别后端
        </span>
        <div
          role="group"
          aria-labelledby="settings-asr-provider-label"
          className="segmented w-fit"
        >
          {ASR_PROVIDER_OPTIONS.map((option) => {
            const active = value.provider === option.value;
            const Icon = PROVIDER_ICONS[option.value];
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => handleProviderChange(option.value)}
                className="segmented-item"
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {value.provider === "whisper_local" ? (
        <div className="flex flex-col gap-5 border-t border-line pt-5">
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-asr-model-path">当前模型路径</Label>
            <Input
              id="settings-asr-model-path"
              readOnly
              value={value.local.modelPath}
              className="font-mono text-xs"
            />
            <p className="text-[11.5px] leading-relaxed text-ink-faint">
              本地识别会加载该模型文件；下载的模型保存在数据目录的 models 文件夹中。
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <span
              id="settings-asr-download-source-label"
              className="text-xs font-medium text-ink-muted"
            >
              模型下载源
            </span>
            <div
              role="group"
              aria-labelledby="settings-asr-download-source-label"
              className="segmented w-fit"
            >
              {DOWNLOAD_SOURCE_OPTIONS.map((option) => {
                const active = value.local.downloadSource === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      if (!active) {
                        onChange({
                          ...value,
                          local: { ...value.local, downloadSource: option.value },
                        });
                      }
                    }}
                    className="segmented-item"
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            <p className="text-[11.5px] leading-relaxed text-ink-faint">
              官方源为 HuggingFace；国内网络较慢时可切换到 hf-mirror 镜像。
            </p>
          </div>
          <ModelManager
            activeModelPath={value.local.modelPath}
            onSelectModel={(path) =>
              onChange({ ...value, local: { ...value.local, modelPath: path } })
            }
          />
        </div>
      ) : (
        <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
          <div className="flex flex-col gap-2 sm:col-span-2">
            <Label htmlFor="settings-asr-openai-base-url">Base URL</Label>
            <Input
              id="settings-asr-openai-base-url"
              placeholder="https://api.openai.com/v1"
              value={value.openai.baseUrl}
              onChange={(event) =>
                onChange({ ...value, openai: { ...value.openai, baseUrl: event.target.value } })
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-asr-openai-api-key">API Key</Label>
            <Input
              id="settings-asr-openai-api-key"
              type="password"
              autoComplete="off"
              placeholder="sk-…"
              value={value.openai.apiKey}
              onChange={(event) =>
                onChange({ ...value, openai: { ...value.openai, apiKey: event.target.value } })
              }
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-asr-openai-model">模型</Label>
            <Input
              id="settings-asr-openai-model"
              placeholder="whisper-1"
              value={value.openai.model}
              onChange={(event) =>
                onChange({ ...value, openai: { ...value.openai, model: event.target.value } })
              }
            />
          </div>
        </div>
      )}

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
              <Play aria-hidden="true" />
            )}
            测试识别
          </Button>
          <span className="text-[11.5px] text-ink-faint">
            使用当前表单配置（含未保存修改）识别内置测试音频，耗时取决于模型大小。
          </span>
        </div>
        {result ? (
          <div role="status" className="panel-inset px-3.5 py-3">
            <p className="text-[11px] font-medium text-success-text">
              识别结果
              {result.detectedLanguage ? ` · ${languageLabel(result.detectedLanguage)}` : ""}
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-[13px] text-ink">
              {result.text.trim() ? result.text : "（未识别到文本）"}
            </p>
          </div>
        ) : null}
        {failure ? (
          <p role="alert" className="break-words text-xs text-destructive-text">
            测试识别失败：{failure}
          </p>
        ) : null}
      </div>
    </div>
  );
}
