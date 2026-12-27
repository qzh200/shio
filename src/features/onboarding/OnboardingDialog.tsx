import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AudioLines, Cloud, HardDrive, LoaderCircle, RefreshCw, TriangleAlert, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { testAsr, testTranslation } from "@/lib/api/session";
import { AUDIO_SOURCE_OPTIONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { localizeReadiness } from "@/lib/i18n-parts/live-extras";
import { ASR_LABELS, ASR_PROVIDER_OPTIONS, TRANSLATION_LABELS, TRANSLATION_PROVIDER_OPTIONS } from "@/lib/providers";
import { formatAccelerator, GLOBAL_SHORTCUT_ACTIONS } from "@/lib/shortcuts";
import type { PageKey } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type { AsrProviderKind, AudioSourceKind, Settings, SettingsPatch, TranslationProviderKind } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AsrProviderFields } from "@/components/settings/AsrProviderFields";
import { AudioDeviceSelect, AudioProcessSelect } from "@/components/settings/AudioSourceFields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { TranslationProviderFields } from "@/components/settings/TranslationProviderFields";
import { usePatchSettings } from "@/features/settings/useSettings";
const ASR_PROVIDER_ICONS: Record<AsrProviderKind, LucideIcon> = { whisper_local: HardDrive, openai: Cloud, sherpa: AudioLines };
type PendingAction = null | "audio" | "skip" | "finish" | "settings";
export interface OnboardingDialogProps { settings: Settings; onNavigate: (page: PageKey, section?: string) => void }
function ReadinessRow({ title, providerLabel, ready, detail, action }: { title: string; providerLabel: string; ready: boolean; detail: string; action: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="panel-inset flex items-start gap-3 p-3.5">
      <span aria-hidden="true" data-ready={ready ? "true" : "false"} className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", ready ? "bg-success" : "bg-warning")} />
      <div className="min-w-0 flex-1 space-y-1"><div className="flex flex-wrap items-center gap-2"><span className="text-xs font-medium text-ink-muted">{title}</span><span className="text-[11px] text-ink-faint">{providerLabel}</span><span className={cn("rounded-full px-2 py-0.5 text-[10.5px] font-medium", ready ? "bg-success/12 text-success-text" : "bg-warning/12 text-warning-text")}>{ready ? t("已就绪") : t("未就绪")}</span></div><p className={cn("break-words text-[13px] leading-relaxed", ready ? "text-ink-muted" : "text-warning-text")}>{detail}</p></div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}
/** 首次使用引导：① 音频来源 → ② 引擎配置与就绪检查 → ③ 全局快捷键；完成/跳过/关闭均持久化 onboarded。 */
export function OnboardingDialog({ settings, onNavigate }: OnboardingDialogProps) {
  const { t } = useI18n();
  const patch = usePatchSettings();
  const [current, setCurrent] = useState<Settings>(settings);
  const [step, setStep] = useState(0);
  const [pending, setPending] = useState<PendingAction>(null);
  const [testing, setTesting] = useState<"asr" | "translation" | null>(null);
  const pendingRef = useRef<PendingAction>(null);
  useEffect(() => { setCurrent(settings); }, [settings]);
  const withPending = async (kind: Exclude<PendingAction, null>, task: () => Promise<Settings | null>, done?: (saved: Settings) => void) => {
    if (pendingRef.current !== null) return;
    pendingRef.current = kind;
    setPending(kind);
    try { const saved = await task(); if (saved) done?.(saved); } finally { pendingRef.current = null; setPending(null); }
  };
  const applyPatch = async (body: SettingsPatch): Promise<Settings | null> => {
    const saved = await patch(body);
    if (saved) setCurrent(saved);
    return saved;
  };
  const readinessQuery = useQuery({ queryKey: ["engine-readiness"], queryFn: () => engineReadiness(), enabled: step === 1 });
  const saveAudio = (audioPatch: SettingsPatch["audio"], successMessage: string) => withPending("audio", () => applyPatch({ audio: audioPatch }), () => toast.success(successMessage));
  const handleSourceChange = (source: AudioSourceKind, label: string) => {
    if (pending === null && current.audio.source !== source) void saveAudio({ source }, t("音频来源已切换：{label}", { label }));
  };
  const handleDeviceChange = (deviceId: string | null) => {
    if (pending === null && deviceId !== current.audio.deviceId) void saveAudio({ deviceId }, t("输入设备已更新"));
  };
  const handleProcessChange = (processName: string | null) => {
    if (pending === null && processName !== (current.audio.processNames[0] ?? null)) void saveAudio({ processNames: processName ? [processName] : [] }, t("目标应用已更新"));
  };
  const markOnboarded = (target: Exclude<PendingAction, null>, after?: () => void) =>
    withPending(target, () => applyPatch({ general: { onboarded: true } }), () => after?.());
  const handleTestAsr = async () => {
    if (testing !== null) return;
    setTesting("asr");
    try {
      const result = await testAsr();
      toast.success(t("识别成功：{text}", { text: result.text }));
    } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("测试识别失败"), error: toErrorMessage(err) }));
    } finally { setTesting(null); }
  };
  const handleTestTranslation = async () => {
    if (testing !== null) return;
    setTesting("translation");
    try {
      const result = await testTranslation("Hello, how are you?");
      toast.success(t("翻译成功：{text}", { text: result.text }));
    } catch (err) {
      toast.error(t("{prefix}：{error}", { prefix: t("测试翻译失败"), error: toErrorMessage(err) }));
    } finally { setTesting(null); }
  };
  const goToSettings = (section: "asr" | "translation") => void markOnboarded("settings", () => onNavigate("settings", section));
  const readiness = readinessQuery.data;
  const issues = readiness?.issues ?? [];
  const hasBlockingIssues = readiness !== undefined && issues.length > 0;
  const nonWindows = typeof navigator !== "undefined" && !navigator.userAgent.includes("Windows");
  const stepTitle = step === 0 ? t("欢迎使用 Shio") : step === 1 ? t("配置引擎") : t("完成设置");
  const stepDescription = step === 0 ? t("选择音频来源，Shio 会实时捕获声音并生成双语字幕。") : step === 1 ? t("选择识别与翻译服务，配置模型或密钥后即可开始使用。") : t("记住这些全局快捷键，随时可以开始翻译。");
  return (
    <Dialog open onOpenChange={(nextOpen) => { if (!nextOpen) void markOnboarded("skip"); }}>
      <DialogContent className="max-w-[600px] gap-4 p-5">
        <DialogHeader><DialogTitle>{stepTitle}</DialogTitle><DialogDescription>{stepDescription}</DialogDescription></DialogHeader>
        <div className="flex items-center gap-1.5" role="progressbar" aria-valuemin={1} aria-valuemax={3} aria-valuenow={step + 1} aria-label={t("步骤 {step} / 3", { step: step + 1 })}>
          {[0, 1, 2].map((index) => <span key={index} aria-hidden="true" className={cn("h-1.5 flex-1 rounded-full transition-colors", index <= step ? "bg-primary" : "bg-[var(--surface-3)]")} />)}
        </div>
        {step === 0 ? (
          <div className="flex flex-col gap-3">
            <div className="panel-inset flex flex-col gap-4 p-4" aria-busy={pending === "audio"}>
              <div className="flex flex-col gap-2"><span id="onboarding-audio-source-label" className="text-xs font-medium text-ink-muted">{t("音频来源")}</span><div role="group" aria-labelledby="onboarding-audio-source-label" className="segmented w-fit">{AUDIO_SOURCE_OPTIONS.map(({ value, label, icon: Icon }) => <button key={value} type="button" aria-pressed={current.audio.source === value} disabled={pending !== null} onClick={() => handleSourceChange(value, t(label))} className="segmented-item"><Icon className="h-3.5 w-3.5" aria-hidden="true" />{t(label)}</button>)}</div></div>
              {current.audio.source === "process" ? (
                <AudioProcessSelect id="onboarding-audio-process" label={t("目标应用")} value={current.audio.processNames[0] ?? null} disabled={pending !== null} onChange={handleProcessChange} />
              ) : (
                <AudioDeviceSelect id="onboarding-audio-device" label={current.audio.source === "mix" ? t("系统声音设备") : t("输入设备")} kind={current.audio.source === "microphone" ? "microphone" : "loopback"} value={current.audio.deviceId} disabled={pending !== null} onChange={handleDeviceChange} />
              )}
              {current.audio.source === "mix" ? <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("混音模式下麦克风与增益可在「设置 → 音频」中调整。")}</p> : null}
              {nonWindows ? <p role="note" className="flex items-start gap-1.5 rounded-lg border border-warning/25 bg-warning/[0.07] px-3 py-2 text-[11.5px] leading-relaxed text-warning-text"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("当前版本音频采集仅完整支持 Windows；Linux 为尽力实现，macOS 暂不支持。")}</p> : null}
            </div>
            <p className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-ink-faint"><AudioLines className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("之后可在「设置 → 音频」中调整静音判定时长、语音检测阈值等高级选项。")}</p>
          </div>
        ) : null}
        {step === 1 ? (
          <div className="flex max-h-[54vh] flex-col gap-4 overflow-y-auto pr-1">
            <div className="panel-inset flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[13px] font-semibold text-ink">{t("语音识别")}</p><span className="text-[11px] text-ink-faint">{t(ASR_LABELS[current.asr.provider])}</span></div>
              <SegmentedField label={t("识别后端")} labelId="onboarding-asr-provider-label" value={current.asr.provider} options={ASR_PROVIDER_OPTIONS.map((option) => ({ value: option.value, label: t(option.label), icon: ASR_PROVIDER_ICONS[option.value] }))} onChange={(provider) => { if (provider !== current.asr.provider) void applyPatch({ asr: { provider } }); }} />
              <AsrProviderFields idPrefix="onboarding-asr" value={current.asr} labelPrefix="识别" disabled={pending !== null} onPatch={(asrPatch) => applyPatch({ asr: asrPatch })} />
            </div>
            <div className="panel-inset flex flex-col gap-3 p-4">
              <p className="text-[13px] font-semibold text-ink">{t("翻译服务")}</p>
              <div className="flex flex-col gap-2">
                <Label htmlFor="onboarding-translation-provider">{t("翻译服务")}</Label>
                <Select value={current.translation.provider} onValueChange={(next) => { const provider = next as TranslationProviderKind; if (provider !== current.translation.provider) void applyPatch({ translation: { provider } }); }}>
                  <SelectTrigger id="onboarding-translation-provider" aria-label={t("翻译服务")}><SelectValue /></SelectTrigger>
                  <SelectContent>{TRANSLATION_PROVIDER_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <TranslationProviderFields idPrefix="onboarding-translation" value={current.translation} labelPrefix="翻译" onCommit={(translationPatch) => applyPatch({ translation: translationPatch })} />
            </div>
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">{t("引擎状态")}</span>
                <Button variant="outline" size="sm" aria-label={t("重新检测")} onClick={() => void readinessQuery.refetch()} disabled={readinessQuery.isFetching} aria-busy={readinessQuery.isFetching}><RefreshCw className={cn(readinessQuery.isFetching && "animate-spin")} aria-hidden="true" />{t("重新检测")}</Button>
              </div>
              <div className="panel-inset flex flex-wrap items-center gap-2 p-3.5">
                <Button variant="outline" size="sm" onClick={() => void handleTestAsr()} disabled={testing !== null || pending !== null} aria-busy={testing === "asr"}>{testing === "asr" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("测试识别")}</Button>
                <Button variant="outline" size="sm" onClick={() => void handleTestTranslation()} disabled={testing !== null || pending !== null} aria-busy={testing === "translation"}>{testing === "translation" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("测试翻译")}</Button>
                <span className="text-[11px] text-ink-faint">{t("使用当前配置发送一次测试请求。")}</span>
              </div>
              {readinessQuery.isLoading ? <p className="panel-inset flex items-center gap-2 p-3.5 text-[13px] text-ink-muted" aria-busy="true"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在检测引擎…")}</p>
                : readinessQuery.isError ? <p role="alert" className="panel-inset flex items-start gap-2 p-3.5 text-[13px] text-destructive-text"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("检测引擎失败：{error}", { error: toErrorMessage(readinessQuery.error) })}</p>
                  : readiness ? (
                    <>
                      <ReadinessRow title={t("语音识别")} providerLabel={t(ASR_LABELS[current.asr.provider])} ready={readiness.asr.ready} detail={localizeReadiness(readiness.asr, t)} action={<Button variant="outline" size="sm" aria-label={t("前往设置：语音识别")} onClick={() => goToSettings("asr")} disabled={pending !== null} aria-busy={pending === "settings"}>{t("前往设置")}</Button>} />
                      <ReadinessRow title={t("翻译服务")} providerLabel={t(TRANSLATION_LABELS[current.translation.provider])} ready={readiness.translation.ready} detail={localizeReadiness(readiness.translation, t)} action={<Button variant="outline" size="sm" aria-label={t("前往设置：翻译服务")} onClick={() => goToSettings("translation")} disabled={pending !== null} aria-busy={pending === "settings"}>{t("前往设置")}</Button>} />
                      {issues.length > 0 ? <ul aria-label={t("待解决问题")} className="flex flex-col gap-1 text-[12px] leading-relaxed text-warning-text">{issues.map((issue, index) => <li key={`${index}-${issue.code}`} className="flex items-start gap-2"><span aria-hidden="true" className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-warning" /><span className="break-words">{localizeReadiness(issue, t)}</span></li>)}</ul> : readiness.asr.ready && readiness.translation.ready ? <p className="text-[12px] text-ink-muted">{t("一切就绪，可以开始翻译了。")}</p> : null}
                    </>
                  ) : null}
            </div>
          </div>
        ) : null}
        {step === 2 ? (
          <div className="flex flex-col gap-3">
            <p className="text-[13px] leading-relaxed text-ink-muted">{t("全局快捷键在任意窗口下生效；可随时在「设置 → 快捷键」中修改，按")} <Kbd>?</Kbd> {t("再次查看快捷键帮助。")}</p>
            <dl className="panel-inset flex flex-col gap-2.5 p-4">
              {GLOBAL_SHORTCUT_ACTIONS.map((meta) => {
                const tokens = formatAccelerator(current.general.shortcuts[meta.action]);
                return <div key={meta.action} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"><dt className="text-ink-muted">{t(meta.label)}</dt><dd className="flex flex-wrap items-center gap-1">{tokens.length === 0 ? <span className="text-[11.5px] text-ink-faint">{t("未绑定")}</span> : tokens.map((token, index) => <Kbd key={`${token}-${index}`}>{token}</Kbd>)}</dd></div>;
              })}
            </dl>
            {hasBlockingIssues ? <p role="status" data-testid="onboarding-blocking-hint" className="flex items-start gap-1.5 rounded-lg border border-warning/25 bg-warning/[0.07] px-3 py-2 text-[11.5px] leading-relaxed text-warning-text"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("仍有未解决的配置问题，请返回上一步修复，或点击「跳过引导」。")}</p> : null}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <Button variant="ghost" size="sm" onClick={() => void markOnboarded("skip")} disabled={pending !== null} aria-busy={pending === "skip"}>{t("跳过引导")}</Button>
          <div className="flex items-center gap-2">
            {step > 0 ? <Button variant="outline" size="sm" onClick={() => setStep((currentStep) => Math.max(0, currentStep - 1))} disabled={pending !== null}>{t("上一步")}</Button> : null}
            {step < 2 ? <Button size="sm" onClick={() => setStep((currentStep) => Math.min(2, currentStep + 1))} disabled={pending !== null}>{t("下一步")}</Button>
              : <Button size="sm" onClick={() => void markOnboarded("finish")} disabled={pending !== null || hasBlockingIssues} aria-busy={pending === "finish"}>{t("开始使用")}</Button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
