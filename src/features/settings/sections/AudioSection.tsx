import { useState } from "react";
import { LoaderCircle, Mic } from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { testAudioCapture } from "@/lib/api/session";
import { formatDbfs, THRESHOLD_MAX_DBFS, THRESHOLD_MIN_DBFS, thresholdFromDbfs, thresholdToDbfs } from "@/lib/audioLevel";
import { AUDIO_SOURCE_OPTIONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { languageLabel } from "@/lib/languages";
import type { AudioCaptureTestResult, AudioSettings, AudioSourceKind } from "@/types";
import { Badge } from "@/components/ui/badge";
import { AdvancedSection, BusyButton, NumberSliderField, SwitchRow } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { AudioDeviceSelect, AudioProcessMultiSelect } from "@/components/settings/AudioSourceFields";
import { usePatchSettings } from "../useSettings";
const VAD_FIELDS: ReadonlyArray<{ key: "silenceMs" | "minSpeechMs" | "maxSegmentMs"; label: string; min: number; max: number; step: number; unit?: string; decimals?: number; hint: string }> = [
  { key: "silenceMs", label: "静音结束时长", min: 150, max: 3000, step: 50, unit: "ms", hint: "静音持续超过该时长后，判定一段语音结束。" }, { key: "minSpeechMs", label: "最短语音时长", min: 100, max: 3000, step: 50, unit: "ms", hint: "短于该时长的语音片段会被忽略，用于过滤噪声。" },
  { key: "maxSegmentMs", label: "最长分段时长", min: 1000, max: 15000, step: 100, unit: "ms", hint: "关闭自动分段时，连续语音达到该时长会强制切分；开启自动分段后由内容规则决定，不受该时长限制。" },
];
export interface AudioSectionProps { value: AudioSettings; running?: boolean; keepAudio?: boolean }
/** 音频输入与语音分段配置：系统声音 / 麦克风 / 混音 / 指定应用，修改自动保存。 */
export function AudioSection({ value, running = false, keepAudio = false }: AudioSectionProps) {
  const { t } = useI18n(), patch = usePatchSettings(), [testing, setTesting] = useState(false), [testResult, setTestResult] = useState<AudioCaptureTestResult | null>(null), [testFailure, setTestFailure] = useState<string | null>(null);
  const isWindows = typeof navigator === "undefined" || /Windows/i.test(navigator.userAgent);
  const rawRecordingDisabled = !isWindows || value.source === "mix" || !keepAudio;
  const rawRecordingHint = !isWindows ? "当前平台不支持原始质量录音。" : value.source === "mix" ? "混音模式按 16 kHz 混合，不支持原始质量录音。" : !keepAudio ? "需先在「数据与隐私」开启「保留会话音频」。" : "保存录音时保留采集设备的原始采样率与声道混合结果，而不是 16 kHz 识别音频。";
  const clearTestFeedback = () => { setTestResult(null); setTestFailure(null); };
  const handleSourceChange = (source: AudioSourceKind) => { if (source === value.source) return; clearTestFeedback(); void patch({ audio: { source } }); };
  const handleTestCapture = async () => {
    if (testing || running) return;
    setTesting(true); setTestFailure(null); setTestResult(null);
    try { setTestResult(await testAudioCapture()); } catch (error) { setTestFailure(toErrorMessage(error)); } finally { setTesting(false); }
  };
  return <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <SegmentedField label={t("音频来源")} labelId="settings-audio-source-label" value={value.source} options={AUDIO_SOURCE_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} onChange={handleSourceChange} className="sm:col-span-2" labelAdornment={<Badge variant="outline">{t("切换会重启会话")}</Badge>} />
        {value.source === "mix" ? <><AudioDeviceSelect id="settings-audio-device" label={t("系统声音设备")} kind="loopback" value={value.deviceId} onChange={(deviceId) => { clearTestFeedback(); void patch({ audio: { deviceId } }); }} /><AudioDeviceSelect id="settings-audio-mic-device" label={t("麦克风设备")} kind="microphone" value={value.micDeviceId} onChange={(micDeviceId) => { clearTestFeedback(); void patch({ audio: { micDeviceId } }); }} /></>
          : value.source === "process" ? <AudioProcessMultiSelect id="settings-audio-process" label={t("目标应用")} value={value.processNames} exclude={value.excludeProcesses} onChange={(processNames) => { clearTestFeedback(); void patch({ audio: { processNames } }); }} onExcludeChange={(excludeProcesses) => { clearTestFeedback(); void patch({ audio: { excludeProcesses } }); }} />
            : <AudioDeviceSelect id="settings-audio-device" label={t("输入设备")} kind={value.source} value={value.deviceId} onChange={(deviceId) => { clearTestFeedback(); void patch({ audio: { deviceId } }); }} />}</div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center gap-3"><BusyButton variant="outline" icon={Mic} busy={testing} disabled={running} onClick={() => void handleTestCapture()}>{t("试音 3 秒")}</BusyButton>{running ? <span className="text-[11.5px] text-ink-faint">{t("会话进行中无法试音")}</span> : testing ? <span role="status" className="flex items-center gap-1.5 text-[11.5px] text-ink-faint"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("正在采集并识别…")}</span> : <span className="text-[11.5px] text-ink-faint">{t("使用当前音频来源与识别配置采集 3 秒语音。")}</span>}</div>
        {testResult ? <div role="status" className="panel-inset px-3.5 py-3"><p className="text-[11px] font-medium text-success-text">{t("试音结果")}{testResult.detectedLanguage ? ` · ${t(languageLabel(testResult.detectedLanguage))}` : ""}</p><p className="mt-1 text-[12.5px] tabular-nums text-ink">{t("电平 {rms} · 阈值 {threshold}", { rms: formatDbfs(testResult.rms), threshold: formatDbfs(testResult.threshold) })}{` · ${t("峰值 {peak}", { peak: formatDbfs(testResult.peak) })}`}</p><p className="mt-0.5 text-[11.5px] tabular-nums text-ink-muted">{t("有效语音 {voicedMs} ms / 共 {durationMs} ms", { voicedMs: testResult.voicedMs, durationMs: testResult.durationMs })}</p><p className="mt-1.5 whitespace-pre-wrap break-words text-[13px] text-ink">{testResult.text.trim() ? testResult.text : t("未识别到语音")}</p></div> : null}
        {testFailure ? <p role="alert" className="break-words text-xs text-destructive-text">{t("试音失败：{failure}", { failure: testFailure })}</p> : null}</div>
      <AdvancedSection>
        <SwitchRow id="settings-audio-noise-suppression" label={t("噪声抑制")} description={t("启用自适应频谱门限抑制稳态背景噪声，改善识别准确度。")} checked={value.noiseSuppression} onCheckedChange={(noiseSuppression) => void patch({ audio: { noiseSuppression } })} />
        <SwitchRow id="settings-audio-auto-gain" label={t("自动增益")} description={t("平滑调节音量到舒适区间并限制峰值，声音过小或过大时自动补偿。")} checked={value.autoGain} onCheckedChange={(autoGain) => void patch({ audio: { autoGain } })} />
        {value.source === "mix" ? <SwitchRow id="settings-audio-echo-cancel" label={t("回声消除")} description={t("混音模式下以系统声音为参考抑制麦克风中的扬声器回声。")} checked={value.echoCancel} onCheckedChange={(echoCancel) => void patch({ audio: { echoCancel } })} /> : null}
        <SwitchRow id="settings-audio-record-original" label={t("原始质量录音")} description={t(rawRecordingHint)} checked={value.recordOriginalQuality} disabled={rawRecordingDisabled} onCheckedChange={(recordOriginalQuality) => void patch({ audio: { recordOriginalQuality } })} />
        <SwitchRow id="settings-audio-auto-start" label={t("检测到语音自动开始")} description={t("待机时监听所选音频来源，检测到持续语音后自动开始翻译会话。")} checked={value.autoStartOnVoice} onCheckedChange={(autoStartOnVoice) => void patch({ audio: { autoStartOnVoice } })} />
        <SwitchRow id="settings-audio-auto-reconnect" label={t("自动重连")} description={t("音频采集中断时自动重试连接，最多尝试约 10 次。")} checked={value.autoReconnect} onCheckedChange={(autoReconnect) => void patch({ audio: { autoReconnect } })} />
        {value.source === "mix" ? <NumberSliderField label={t("麦克风增益")} value={value.micGain} min={0} max={2} step={0.05} decimals={2} hint={t("0 表示静音麦克风，1 为原始音量，最大可放大到 2 倍。")} onCommit={(micGain) => void patch({ audio: { micGain } })} /> : null}
        <SwitchRow id="settings-audio-auto-segment" label={t("自动分段")} description={t("按句末标点与累计文本长度自动判断是否分段；分段结果直接输出，不再合并；开启后不受最长分段时长限制；非流式模型在整段识别后按同一规则拆分。")} checked={value.autoSegment} onCheckedChange={(autoSegment) => void patch({ audio: { autoSegment } })} />
        {VAD_FIELDS.map((field) => {
          const disabled = field.key === "maxSegmentMs" && value.autoSegment;
          const hint = field.key === "silenceMs" ? t("数值越小，停顿后越快出字幕，但说到一半也更容易被拆成两段。")
            : disabled ? t("自动分段开启时由标点与文本长度自动判断，不受最长分段时长限制。") : t(field.hint);
          return <NumberSliderField key={field.key} label={t(field.label)} value={Math.min(value[field.key], field.max)} min={field.min} max={field.max} step={field.step} unit={field.unit} decimals={field.decimals} hint={hint} disabled={disabled} onCommit={(next) => void patch({ audio: { [field.key]: next } as Partial<AudioSettings> })} />;
        })}
        <NumberSliderField label={t("语音检测阈值")} value={thresholdToDbfs(value.threshold)} min={THRESHOLD_MIN_DBFS} max={THRESHOLD_MAX_DBFS} step={1} unit="dBFS" decimals={0} hint={t("音量低于该阈值视为静音；环境噪声较大时可适当调高。")} onCommit={(dbfs) => void patch({ audio: { threshold: thresholdFromDbfs(dbfs) } })} />
      </AdvancedSection>
      {typeof navigator !== "undefined" && !/Windows/i.test(navigator.userAgent) ? <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("当前版本音频采集仅完整支持 Windows；Linux 为尽力实现，macOS 暂不支持。")}</p> : null}
      <p className="border-t border-line pt-5 text-[11.5px] leading-relaxed text-ink-faint">{t("分段参数对非流式模型即时生效、对流式模型在下次会话生效；音源、降噪、录音与自动重连设置在下次会话生效。")}</p>
    </div>;
}
