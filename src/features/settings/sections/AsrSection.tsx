import { Cloud, HardDrive, Play, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { testAsr } from "@/lib/api/session";
import { languageLabel } from "@/lib/languages";
import { ASR_PROVIDER_OPTIONS } from "@/lib/providers";
import type { AsrOutput, AsrProviderKind, ModelDownloadSource, Settings } from "@/types";
import { Input } from "@/components/ui/input";
import { BusyButton, Field } from "@/components/settings/fields";
import { AsrOpenAiFields } from "@/components/settings/AsrOpenAiFields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { ModelManager } from "../ModelManager";
import { useProviderTest } from "../useSettings";
const PROVIDER_ICONS: Record<AsrProviderKind, LucideIcon> = { whisper_local: HardDrive, openai: Cloud };
const DOWNLOAD_SOURCE_OPTIONS: ReadonlyArray<{ value: ModelDownloadSource; label: string }> = [{ value: "official", label: "官方 HuggingFace" }, { value: "mirror", label: "国内镜像 hf-mirror" }];
export interface AsrSectionProps { settings: Settings }
/** 语音识别配置：本地模型管理或 OpenAI 兼容服务，修改自动保存。 */
export function AsrSection({ settings }: AsrSectionProps) {
  const value = settings.asr;
  const { apply, reset, test, testing, result, failure } = useProviderTest<AsrOutput>(settings, testAsr, (output) => toast.success(output.text.trim() ? `识别成功：${output.text}` : "识别完成，但未识别到文本"), "测试识别失败");
  const handleProviderChange = (provider: AsrProviderKind) => {
    if (provider === value.provider) return;
    reset();
    void apply({ asr: { provider } });
  };
  return (
    <div className="flex flex-col gap-5">
      <SegmentedField label="识别后端" labelId="settings-asr-provider-label" value={value.provider} options={ASR_PROVIDER_OPTIONS.map((option) => ({ ...option, icon: PROVIDER_ICONS[option.value] }))} onChange={handleProviderChange} />
      {value.provider === "whisper_local" ? (
        <div className="flex flex-col gap-5 border-t border-line pt-5">
          <Field id="settings-asr-model-path" label="当前模型路径">
            <Input id="settings-asr-model-path" readOnly value={value.local.modelPath} className="font-mono text-xs" />
            <p className="text-[11.5px] leading-relaxed text-ink-faint">本地识别会加载该模型文件；下载的模型保存在数据目录的 models 文件夹中。</p>
          </Field>
          <SegmentedField label="模型下载源" labelId="settings-asr-download-source-label" value={value.local.downloadSource} options={DOWNLOAD_SOURCE_OPTIONS} hint="官方源为 HuggingFace；国内网络较慢时可切换到 hf-mirror 镜像。" onChange={(downloadSource) => void apply({ asr: { local: { downloadSource } } })} />
          <ModelManager activeModelPath={value.local.modelPath} downloadSource={value.local.downloadSource} onSelectModel={(modelPath) => void apply({ asr: { local: { modelPath } } })} />
        </div>
      ) : (
        <div className="border-t border-line pt-5"><AsrOpenAiFields idPrefix="settings-asr-openai" value={value.openai} onCommit={(openai) => apply({ asr: { openai } })} /></div>
      )}
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center gap-3">
          <BusyButton variant="outline" icon={Play} busy={testing} onClick={() => void test()}>测试识别</BusyButton>
          <span className="text-[11.5px] text-ink-faint">使用当前配置识别内置测试音频，耗时取决于模型大小。</span>
        </div>
        {result ? (
          <div role="status" className="panel-inset px-3.5 py-3">
            <p className="text-[11px] font-medium text-success-text">识别结果{result.detectedLanguage ? ` · ${languageLabel(result.detectedLanguage)}` : ""}</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-[13px] text-ink">{result.text.trim() ? result.text : "（未识别到文本）"}</p>
          </div>
        ) : null}
        {failure ? <p role="alert" className="break-words text-xs text-destructive-text">测试识别失败：{failure}</p> : null}
      </div>
    </div>
  );
}
