import type { AsrSettings, SettingsPatch } from "@/types";
import { useI18n } from "@/lib/i18n"; import { AdvancedSection, Field, NumberSliderField, SettingTextInput, SwitchRow } from "@/components/settings/fields"; import { SegmentedField } from "@/components/settings/SegmentedField"; import { AsrOpenAiFields } from "@/components/settings/AsrOpenAiFields"; import { MODEL_DOWNLOAD_SOURCE_OPTIONS } from "@/components/settings/options"; import { ModelManager, whisperModelPath } from "@/features/settings/ModelManager";
type AsrPatch = NonNullable<SettingsPatch["asr"]>;
export interface AsrProviderFieldsProps { idPrefix: string; value: AsrSettings; labelPrefix?: string; disabled?: boolean; onPatch: (patch: AsrPatch) => Promise<unknown | null> | void }
/** 各语音识别后端的专属配置：设置页与使用引导共用。 */
export function AsrProviderFields({ idPrefix, value, labelPrefix = "", disabled = false, onPatch }: AsrProviderFieldsProps) {
  const { t } = useI18n();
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
  if (value.provider === "tinyasr") return <div className="flex flex-col gap-4">
      <ModelManager kinds={["tinyasr"]} downloadSource={value.tinyasr.downloadSource} onSelectModel={(model) => void onPatch({ provider: "tinyasr", tinyasr: { modelDir: model.dir } })} disabled={disabled} />
      <AdvancedSection>
        <NumberSliderField label={t("推理线程数")} value={value.tinyasr.numThreads} min={1} max={8} step={1} unit={t("线程")} hint={t("TinyASR 使用 CPU 推理；4 线程通常最快，更多线程收益有限。")} disabled={disabled} onCommit={(numThreads) => onPatch({ tinyasr: { numThreads } })} />
        <SegmentedField label={t("模型下载源")} className="sm:col-span-2" labelId={`${idPrefix}-tinyasr-download-source`} value={value.tinyasr.downloadSource} options={MODEL_DOWNLOAD_SOURCE_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))} hint={t("网络较慢时可切换到镜像源。")} disabled={disabled} onChange={(downloadSource) => onPatch({ tinyasr: { downloadSource } })} />
        <Field id={`${idPrefix}-tinyasr-dir`} label={t("模型目录")} className="sm:col-span-2">
          <SettingTextInput id={`${idPrefix}-tinyasr-dir`} value={value.tinyasr.modelDir} mono disabled={disabled} onCommit={(modelDir) => onPatch({ tinyasr: { modelDir } })} />
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("TinyASR 每个语言包只识别一种语言；源语言为「自动」时按语音自动识别。")}</p>
        </Field>
      </AdvancedSection>
    </div>;
  if (value.provider === "sherpa") return <div className="flex flex-col gap-4">
      <ModelManager kinds={["sherpa"]} downloadSource={value.sherpa.downloadSource} onSelectModel={(model) => void onPatch({ provider: "sherpa", sherpa: { modelDir: model.dir } })} disabled={disabled} />
      <AdvancedSection>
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
