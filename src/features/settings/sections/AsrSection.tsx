import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Cloud, HardDrive, LoaderCircle, Play, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { testAsr } from "@/lib/api/session";
import { languageLabel } from "@/lib/languages";
import { ASR_PROVIDER_OPTIONS } from "@/lib/providers";
import type {
  AsrOutput,
  AsrProviderKind,
  ModelDownloadSource,
  Settings,
  SettingsPatch,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AsrOpenAiFields } from "@/components/settings/AsrOpenAiFields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { ModelManager } from "../ModelManager";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "../useSettings";

const PROVIDER_ICONS: Record<AsrProviderKind, LucideIcon> = {
  whisper_local: HardDrive,
  openai: Cloud,
};

const DOWNLOAD_SOURCE_OPTIONS: ReadonlyArray<{ value: ModelDownloadSource; label: string }> = [
  { value: "official", label: "官方 HuggingFace" },
  { value: "mirror", label: "国内镜像 hf-mirror" },
];

export interface AsrSectionProps {
  /** 当前已保存设置（查询缓存）。 */
  settings: Settings;
}

/** 语音识别配置：本地模型管理或 OpenAI 兼容服务，修改自动保存。 */
export function AsrSection({ settings }: AsrSectionProps) {
  const queryClient = useQueryClient();
  const patch = usePatchSettings();
  const latestPatchRef = useRef<Promise<unknown>>(Promise.resolve());
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<AsrOutput | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const value = settings.asr;

  const applyPatch = useCallback(
    (next: SettingsPatch) => {
      const promise = patch(next);
      latestPatchRef.current = promise;
      return promise;
    },
    [patch],
  );

  const handleProviderChange = (provider: AsrProviderKind) => {
    if (provider === value.provider) return;
    setResult(null);
    setFailure(null);
    void applyPatch({ asr: { provider } });
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setFailure(null);
    try {
      // 等待输入框失焦/防抖触发的在途补丁落盘，再用最新缓存（含正在保存的文本）测试。
      await latestPatchRef.current.catch(() => undefined);
      const latest = queryClient.getQueryData<Settings>(SETTINGS_QUERY_KEY) ?? settings;
      const output = await testAsr(latest);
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
      <SegmentedField
        label="识别后端"
        labelId="settings-asr-provider-label"
        value={value.provider}
        options={ASR_PROVIDER_OPTIONS.map((option) => ({
          value: option.value,
          label: option.label,
          icon: PROVIDER_ICONS[option.value],
        }))}
        onChange={handleProviderChange}
      />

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
          <SegmentedField
            label="模型下载源"
            labelId="settings-asr-download-source-label"
            value={value.local.downloadSource}
            options={DOWNLOAD_SOURCE_OPTIONS}
            hint="官方源为 HuggingFace；国内网络较慢时可切换到 hf-mirror 镜像。"
            onChange={(downloadSource) =>
              void applyPatch({ asr: { local: { downloadSource } } })
            }
          />
          <ModelManager
            activeModelPath={value.local.modelPath}
            downloadSource={value.local.downloadSource}
            onSelectModel={(modelPath) =>
              void applyPatch({ asr: { local: { modelPath } } })
            }
          />
        </div>
      ) : (
        <div className="border-t border-line pt-5">
          <AsrOpenAiFields
            idPrefix="settings-asr-openai"
            value={value.openai}
            onCommit={(openai) => applyPatch({ asr: { openai } })}
          />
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
            使用当前配置识别内置测试音频，耗时取决于模型大小。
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
