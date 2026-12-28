import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { downloadCudaRuntime } from "@/lib/api/providers";
import type { AsrSettings, ModelDownloadPayload, SettingsPatch } from "@/types";
import { useI18n } from "@/lib/i18n"; import { AdvancedSection, Field, NumberSliderField, SettingTextInput, SwitchRow } from "@/components/settings/fields"; import { SegmentedField } from "@/components/settings/SegmentedField"; import { AsrOpenAiFields } from "@/components/settings/AsrOpenAiFields"; import { MODEL_DOWNLOAD_SOURCE_OPTIONS } from "@/components/settings/options"; import { ModelManager, whisperModelPath } from "@/features/settings/ModelManager"; import { errorText } from "@/features/settings/helpers"; import { MODEL_DOWNLOADS_QUERY_KEY } from "@/features/settings/useSettings";
type AsrPatch = NonNullable<SettingsPatch["asr"]>;
export interface AsrProviderFieldsProps { idPrefix: string; value: AsrSettings; labelPrefix?: string; disabled?: boolean; onPatch: (patch: AsrPatch) => Promise<unknown | null> | void }
/** 各语音识别后端的专属配置：设置页与使用引导共用。 */
export function AsrProviderFields({ idPrefix, value, labelPrefix = "", disabled = false, onPatch }: AsrProviderFieldsProps) {
  const { t } = useI18n(), queryClient = useQueryClient();
  const [downloadingCuda, setDownloadingCuda] = useState(false);
  const downloadsQuery = useQuery<Record<string, ModelDownloadPayload>>({ queryKey: MODEL_DOWNLOADS_QUERY_KEY, queryFn: () => queryClient.getQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY) ?? {}, initialData: {}, staleTime: Infinity, gcTime: Infinity });
  const cudaDownload = downloadingCuda ? downloadsQuery.data?.["cuda-runtime"] : undefined;
  const cudaPercent = cudaDownload && cudaDownload.total > 0 ? Math.min(100, Math.floor((cudaDownload.downloaded / cudaDownload.total) * 100)) : 0;
  const handleSherpaGpuChange = (useGpu: boolean) => {
    if (!useGpu) { void onPatch({ sherpa: { useGpu: false } }); return; }
    void (async () => {
      if (await onPatch({ sherpa: { useGpu: true } }) === null) return;
      setDownloadingCuda(true);
      try { if (await downloadCudaRuntime()) toast.success(t("GPU 运行库下载完成")); }
      catch (error) { toast.error(errorText(t, "GPU 运行库下载失败：{error}", error)); await onPatch({ sherpa: { useGpu: false } }); }
      finally { setDownloadingCuda(false); }
    })();
  };
  if (value.provider === "whisper_local") return <div className="flex flex-col gap-4">
      <ModelManager kinds={["whisper"]} downloadSource={value.local.downloadSource} onSelectModel={(model) => { const modelPath = whisperModelPath(model); if (modelPath) void onPatch({ provider: "whisper_local", local: { modelPath } }); }} disabled={disabled} />
      <AdvancedSection>
        <SwitchRow id={`${idPrefix}-use-gpu`} label={t("使用 GPU 加速")} description={t("默认构建已启用 Vulkan；无可用 GPU 时自动回退到 CPU 推理。")} checked={value.local.useGpu} disabled={disabled} onCheckedChange={(useGpu) => onPatch({ local: { useGpu } })} />
        <NumberSliderField label={t("推理线程数")} value={value.local.numThreads} min={0} max={32} step={1} unit={t("线程")} hint={t("0 表示自动（约一半逻辑核心，4–16 线程）；提高线程数可降低识别延迟，但会占用更多 CPU。")} disabled={disabled} onCommit={(numThreads) => onPatch({ local: { numThreads } })} />
        <SegmentedField label={t("模型下载源")} className="sm:col-span-2" labelId={`${idPrefix}-download-source`} value={value.local.downloadSource} options={MODEL_DOWNLOAD_SOURCE_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))} hint={t("网络较慢时可切换到镜像源。")} disabled={disabled} onChange={(downloadSource) => onPatch({ local: { downloadSource } })} />
        <Field id={`${idPrefix}-model-path`} label={t("当前模型路径")} className="sm:col-span-2">
          <SettingTextInput id={`${idPrefix}-model-path`} value={value.local.modelPath} mono disabled={disabled} onCommit={(modelPath) => onPatch({ local: { modelPath } })} />
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("下载的模型保存在数据目录的 models 文件夹中。")}</p>
        </Field>
      </AdvancedSection>
    </div>;
  if (value.provider === "sherpa") return <div className="flex flex-col gap-4">
      <ModelManager kinds={["sherpa"]} downloadSource={value.sherpa.downloadSource} onSelectModel={(model) => void onPatch({ provider: "sherpa", sherpa: { modelDir: model.dir } })} disabled={disabled} />
      <AdvancedSection>
        <SwitchRow id={`${idPrefix}-sherpa-use-gpu`} label={t("使用 GPU 加速")} description={downloadingCuda ? t("正在下载 GPU 运行库… {percent}%", { percent: cudaPercent }) : t("Sherpa 本地模型均支持 GPU 推理；部分显卡上可能比 CPU 更慢。")} checked={value.sherpa.useGpu} disabled={disabled || downloadingCuda} onCheckedChange={handleSherpaGpuChange} />
        <NumberSliderField label={t("推理线程数")} value={value.sherpa.numThreads} min={1} max={16} step={1} unit={t("线程")} hint={t("提高线程数可降低识别延迟，但会占用更多 CPU。")} disabled={disabled} onCommit={(numThreads) => onPatch({ sherpa: { numThreads } })} />
        <SegmentedField label={t("模型下载源")} className="sm:col-span-2" labelId={`${idPrefix}-sherpa-download-source`} value={value.sherpa.downloadSource} options={MODEL_DOWNLOAD_SOURCE_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))} hint={t("网络较慢时可切换到镜像源。")} disabled={disabled} onChange={(downloadSource) => onPatch({ sherpa: { downloadSource } })} />
        <Field id={`${idPrefix}-sherpa-dir`} label={t("模型目录")} className="sm:col-span-2">
          <SettingTextInput id={`${idPrefix}-sherpa-dir`} value={value.sherpa.modelDir} mono disabled={disabled} onCommit={(modelDir) => onPatch({ sherpa: { modelDir } })} />
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("本地模型目录；当前模型不可用时下载会自动切换。")}</p>
        </Field>
      </AdvancedSection>
    </div>;
  return <AsrOpenAiFields idPrefix={`${idPrefix}-openai`} value={value.openai} labelPrefix={labelPrefix} disabled={disabled} onCommit={(openai) => onPatch({ openai })} />;
}
