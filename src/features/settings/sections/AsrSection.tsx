import { useState } from "react";
import { Cloud, HardDrive, LoaderCircle, Play, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { testAsr } from "@/lib/api/session";
import { languageLabel } from "@/lib/languages";
import { cn } from "@/lib/utils";
import type { AsrOutput, AsrProviderKind, AsrSettings } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ModelManager } from "../ModelManager";

const PROVIDER_OPTIONS: ReadonlyArray<{
  value: AsrProviderKind;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "whisper_local", label: "本地 Whisper", icon: HardDrive },
  { value: "openai", label: "OpenAI 兼容", icon: Cloud },
];

export interface AsrSectionProps {
  value: AsrSettings;
  onChange: (next: AsrSettings) => void;
}

export function AsrSection({ value, onChange }: AsrSectionProps) {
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
      const output = await testAsr();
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
        <span
          id="settings-asr-provider-label"
          className="text-[11px] font-medium text-muted-foreground"
        >
          识别后端
        </span>
        <div
          role="group"
          aria-labelledby="settings-asr-provider-label"
          className="inline-flex w-fit rounded-[10px] border border-border/70 bg-foreground/5 p-1"
        >
          {PROVIDER_OPTIONS.map((option) => {
            const active = value.provider === option.value;
            const Icon = option.icon;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => handleProviderChange(option.value)}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                  active
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {value.provider === "whisper_local" ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="settings-asr-model-path">当前模型路径</Label>
            <Input
              id="settings-asr-model-path"
              readOnly
              value={value.local.modelPath}
              className="font-mono text-xs"
            />
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              本地识别会加载该模型文件；下载的模型保存在数据目录的 models 文件夹中。
            </p>
          </div>
          <ModelManager />
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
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

      <div className="flex flex-col gap-3 border-t border-border/60 pt-4">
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
          <span className="text-[11px] text-muted-foreground">
            使用已保存的识别配置识别内置测试音频，耗时取决于模型大小。
          </span>
        </div>
        {result ? (
          <div
            role="status"
            className="rounded-xl border border-success/30 bg-success/10 px-3 py-2.5"
          >
            <p className="text-[11px] font-medium text-success-text">
              识别结果
              {result.detectedLanguage ? ` · ${languageLabel(result.detectedLanguage)}` : ""}
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">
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
