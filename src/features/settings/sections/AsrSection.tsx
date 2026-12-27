import { useQuery } from "@tanstack/react-query";
import { AudioLines, Cloud, HardDrive, Play, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { listSpeechModels } from "@/lib/api/providers";
import { testAsr } from "@/lib/api/session";
import { useI18n } from "@/lib/i18n";
import { languageLabel } from "@/lib/languages";
import { ASR_PROVIDER_OPTIONS } from "@/lib/providers";
import type { AsrProviderKind, AsrTestOutput, Settings } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BusyButton, Field, NumberSliderField, SwitchRow } from "@/components/settings/fields";
import { AsrProviderFields } from "@/components/settings/AsrProviderFields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { LoadingLine, QueryError } from "../helpers";
import { ModelManager } from "../ModelManager";
import { SPEECH_MODELS_QUERY_KEY, useProviderTest } from "../useSettings";
const PROVIDER_ICONS: Record<AsrProviderKind, LucideIcon> = { whisper_local: HardDrive, openai: Cloud, sherpa: AudioLines };
export interface AsrSectionProps { settings: Settings }
/** 语音识别配置：本地 Whisper / OpenAI 兼容 / Sherpa 流式与离线、说话人分离，修改自动保存。 */
export function AsrSection({ settings }: AsrSectionProps) {
  const { t } = useI18n(), value = settings.asr;
  const { apply, reset, test, testing, result, failure } = useProviderTest<AsrTestOutput>(settings, testAsr, (output) => toast.success(output.text.trim() ? t("识别成功：{text}", { text: output.text }) : t("识别完成，但未识别到文本")), "测试识别失败");
  const modelsQuery = useQuery({ queryKey: SPEECH_MODELS_QUERY_KEY, queryFn: listSpeechModels });
  const speakerModels = (modelsQuery.data ?? []).filter((model) => model.kind === "speaker_embedding"), currentEmbeddingId = value.diarization.embeddingModelId, currentEmbeddingKnown = currentEmbeddingId === "" || speakerModels.some((model) => model.id === currentEmbeddingId);
  const handleProviderChange = (provider: AsrProviderKind) => { if (provider === value.provider) return; reset(); void apply({ asr: { provider } }); };
  const patchDiarization = (diarization: Partial<typeof value.diarization>) => void apply({ asr: { diarization } });
  return <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start gap-3"><SegmentedField label={t("识别后端")} labelId="settings-asr-provider-label" value={value.provider} options={ASR_PROVIDER_OPTIONS.map((option) => ({ ...option, label: t(option.label), icon: PROVIDER_ICONS[option.value] }))} onChange={handleProviderChange} /><Badge variant="outline" className="mt-6">{t("下次会话生效")}</Badge></div>
      <div className="flex flex-col gap-3 border-t border-line pt-5"><span className="text-xs font-medium text-ink-muted">{t("模型配置")}</span><AsrProviderFields idPrefix="settings-asr" value={value} onPatch={(asrPatch) => apply({ asr: asrPatch })} /></div>
      <div className="flex flex-col gap-4 border-t border-line pt-5"><SwitchRow id="settings-asr-diarization-enabled" label={t("启用说话人分离")} description={t("为每条字幕标注说话人；需要下载声纹嵌入模型。")} checked={value.diarization.enabled} onCheckedChange={(enabled) => patchDiarization({ enabled })} />
        {value.diarization.enabled ? modelsQuery.isLoading ? <LoadingLine small label={t("正在读取模型列表…")} /> : modelsQuery.isError ? <QueryError compact label="读取模型列表失败：{error}" error={modelsQuery.error} busy={modelsQuery.isFetching} onRetry={modelsQuery.refetch} /> : (<>
            <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2"><Field id="settings-asr-diarization-model" label={t("说话人嵌入模型")}><Select value={currentEmbeddingId} onValueChange={(embeddingModelId) => patchDiarization({ embeddingModelId })}><SelectTrigger id="settings-asr-diarization-model" aria-label={t("说话人嵌入模型")}><SelectValue placeholder={t("选择模型")} /></SelectTrigger><SelectContent>{!currentEmbeddingKnown ? <SelectItem value={currentEmbeddingId} disabled>{currentEmbeddingId}</SelectItem> : null}{speakerModels.map((model) => <SelectItem key={model.id} value={model.id}>{model.label}{model.downloaded ? "" : t("（未下载）")}</SelectItem>)}</SelectContent></Select><p className="text-[11.5px] leading-relaxed text-ink-faint">{t("用于区分不同说话人，模型可在下方下载。")}</p></Field><NumberSliderField label={t("最大说话人数")} value={value.diarization.maxSpeakers} min={1} max={8} step={1} unit={t("人")} hint={t("同时出现的说话人超过该数量时，最相似的声音会合并。")} onCommit={(maxSpeakers) => patchDiarization({ maxSpeakers })} /><NumberSliderField label={t("说话人聚类阈值")} value={value.diarization.threshold} min={0.3} max={0.95} step={0.05} decimals={2} hint={t("越低越容易合并为同一说话人，越高越容易拆分为新说话人。")} onCommit={(threshold) => patchDiarization({ threshold })} /></div>
            <SwitchRow id="settings-asr-voiceprint-enabled" label={t("启用声纹识别")} description={t("优先匹配已注册声纹并自动标注说话人名称；可在历史记录中注册声纹。")} checked={value.diarization.voiceprintEnabled} onCheckedChange={(voiceprintEnabled) => patchDiarization({ voiceprintEnabled })} /><ModelManager kinds={["speaker_embedding"]} downloadSource={value.local.downloadSource} onDownloadSourceChange={(downloadSource) => void apply({ asr: { local: { downloadSource } } })} onSelectModel={(model) => patchDiarization({ embeddingModelId: model.id })} hideDownloadSource={value.provider === "whisper_local"} />
          </>) : null}</div>
      <div className="flex flex-col gap-3 border-t border-line pt-5"><div className="flex flex-wrap items-center gap-3"><BusyButton variant="outline" icon={Play} busy={testing} onClick={() => void test()}>{t("测试识别")}</BusyButton><span className="text-[11.5px] text-ink-faint">{t("用内置示例音频验证当前配置，耗时取决于模型大小。")}</span></div>{result ? <div role="status" className="panel-inset px-3.5 py-3"><p className="text-[11px] font-medium text-success-text">{t("识别结果")}{result.detectedLanguage ? ` · ${t(languageLabel(result.detectedLanguage))}` : ""}</p><p className="mt-1 whitespace-pre-wrap break-words text-[13px] text-ink">{result.text.trim() ? result.text : t("（未识别到文本）")}</p></div> : null}        {failure ? <p role="alert" className="break-words text-xs text-destructive-text">{t("测试识别失败：{failure}", { failure })}</p> : null}</div>    </div>;
}
