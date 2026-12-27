import type { AsrSettings, SettingsPatch } from "@/types";
import { useI18n } from "@/lib/i18n"; import { Input } from "@/components/ui/input"; import { Field, NumberSliderField, SwitchRow } from "@/components/settings/fields"; import { AsrOpenAiFields } from "@/components/settings/AsrOpenAiFields"; import { ModelManager, whisperModelPath } from "@/features/settings/ModelManager";
type AsrPatch = NonNullable<SettingsPatch["asr"]>;
export interface AsrProviderFieldsProps { idPrefix: string; value: AsrSettings; labelPrefix?: string; disabled?: boolean; onPatch: (patch: AsrPatch) => Promise<unknown | null> | void }
/** 各语音识别后端的专属配置：设置页与使用引导共用。 */
export function AsrProviderFields({ idPrefix, value, labelPrefix = "", disabled = false, onPatch }: AsrProviderFieldsProps) {
  const { t } = useI18n();
  if (value.provider === "whisper_local") return <div className="flex flex-col gap-5">
    <Field id={`${idPrefix}-model-path`} label={t("当前模型路径")}><Input id={`${idPrefix}-model-path`} readOnly value={value.local.modelPath} className="font-mono text-xs" /><p className="text-[11.5px] leading-relaxed text-ink-faint">{t("下载的模型保存在数据目录的 models 文件夹中。")}</p></Field>
    <SwitchRow id={`${idPrefix}-use-gpu`} label={t("使用 GPU 加速")} description={t("默认构建已启用 Vulkan；无可用 GPU 时自动回退到 CPU 推理。")} checked={value.local.useGpu} disabled={disabled} onCheckedChange={(useGpu) => onPatch({ local: { useGpu } })} />
    <NumberSliderField label={t("推理线程数")} value={value.local.numThreads} min={0} max={32} step={1} unit={t("线程")} hint={t("0 表示自动（约一半逻辑核心，4–16 线程）；提高线程数可降低识别延迟，但会占用更多 CPU。")} disabled={disabled} onCommit={(numThreads) => onPatch({ local: { numThreads } })} />
    <ModelManager kinds={["whisper"]} downloadSource={value.local.downloadSource} onDownloadSourceChange={(downloadSource) => onPatch({ local: { downloadSource } })} onSelectModel={(model) => { const modelPath = whisperModelPath(model); if (modelPath) void onPatch({ local: { modelPath } }); }} disabled={disabled} /></div>;
  if (value.provider === "sherpa") return <div className="flex flex-col gap-5">
    <Field id={`${idPrefix}-sherpa-dir`} label={t("模型目录")}><Input id={`${idPrefix}-sherpa-dir`} readOnly value={value.sherpa.modelDir} className="font-mono text-xs" /><p className="text-[11.5px] leading-relaxed text-ink-faint">{t("Sherpa-ONNX 模型：推荐实时 SenseVoice；Zipformer 流式为旧版。当前模型不可用时下载会自动切换。")}</p></Field>
    <NumberSliderField label={t("推理线程数")} value={value.sherpa.numThreads} min={1} max={16} step={1} unit={t("线程")} hint={t("提高线程数可降低识别延迟，但会占用更多 CPU。")} disabled={disabled} onCommit={(numThreads) => onPatch({ sherpa: { numThreads } })} />
    <ModelManager kinds={["sherpa_streaming", "sherpa_offline"]} downloadSource={value.sherpa.downloadSource} onDownloadSourceChange={(downloadSource) => onPatch({ sherpa: { downloadSource } })} onSelectModel={(model) => void onPatch({ sherpa: { modelDir: model.dir } })} disabled={disabled} /></div>;
  return <AsrOpenAiFields idPrefix={`${idPrefix}-openai`} value={value.openai} labelPrefix={labelPrefix} disabled={disabled} onCommit={(openai) => onPatch({ openai })} />;
}
