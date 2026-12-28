import { AudioLines, Cloud, Cpu, HardDrive, Play, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { testAsr } from "@/lib/api/session";
import { useI18n } from "@/lib/i18n";
import { languageLabel } from "@/lib/languages";
import { ASR_PROVIDER_OPTIONS } from "@/lib/providers";
import type { AsrProviderKind, AsrTestOutput, Settings } from "@/types";
import { Badge } from "@/components/ui/badge";
import { BusyButton } from "@/components/settings/fields";
import { AsrProviderFields } from "@/components/settings/AsrProviderFields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { useProviderTest } from "../useSettings";
const PROVIDER_ICONS: Record<AsrProviderKind, LucideIcon> = { whisper_local: HardDrive, openai: Cloud, sherpa: AudioLines, tinyasr: Cpu };
export interface AsrSectionProps { settings: Settings }
/** 语音识别配置：本地 Whisper / OpenAI 兼容 / Sherpa 本地 / TinyASR 本地模型，修改自动保存。 */
export function AsrSection({ settings }: AsrSectionProps) {
  const { t } = useI18n(), value = settings.asr;
  const { apply, reset, test, testing, result, failure } = useProviderTest<AsrTestOutput>(settings, testAsr, (output) => toast.success(output.text.trim() ? t("识别成功：{text}", { text: output.text }) : t("识别完成，但未识别到文本")), "测试识别失败");
  const handleProviderChange = (provider: AsrProviderKind) => { if (provider === value.provider) return; reset(); void apply({ asr: { provider } }); };
  return <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start gap-3"><SegmentedField label={t("识别后端")} labelId="settings-asr-provider-label" value={value.provider} options={ASR_PROVIDER_OPTIONS.map((option) => ({ ...option, label: t(option.label), icon: PROVIDER_ICONS[option.value] }))} onChange={handleProviderChange} /><Badge variant="outline" className="mt-6">{t("下次会话生效")}</Badge></div>
      <div className="flex flex-col gap-3 border-t border-line pt-5"><span className="text-xs font-medium text-ink-muted">{t("模型配置")}</span><AsrProviderFields idPrefix="settings-asr" value={value} onPatch={(asrPatch) => apply({ asr: asrPatch })} /></div>
      <div className="flex flex-col gap-3 border-t border-line pt-5"><div className="flex flex-wrap items-center gap-3"><BusyButton variant="outline" icon={Play} busy={testing} onClick={() => void test()}>{t("测试识别")}</BusyButton><span className="text-[11.5px] text-ink-faint">{t("用内置示例音频验证当前配置，耗时取决于模型大小。")}</span></div>{result ? <div role="status" className="panel-inset px-3.5 py-3"><p className="text-[11px] font-medium text-success-text">{t("识别结果")}{result.detectedLanguage ? ` · ${t(languageLabel(result.detectedLanguage))}` : ""}</p><p className="mt-1 whitespace-pre-wrap break-words text-[13px] text-ink">{result.text.trim() ? result.text : t("（未识别到文本）")}</p></div> : null}{failure ? <p role="alert" className="break-words text-xs text-destructive-text">{t("测试识别失败：{failure}", { failure })}</p> : null}</div>
    </div>;
}
