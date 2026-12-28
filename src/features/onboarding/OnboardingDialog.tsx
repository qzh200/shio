import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, Cloud, Cpu, HardDrive, LoaderCircle, RefreshCw, TriangleAlert, type LucideIcon } from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { testAudioCapture, testTranslation } from "@/lib/api/session";
import { AUDIO_SOURCE_OPTIONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { localizeReadiness } from "@/lib/i18n-parts/live-extras";
import { ASR_LABELS, ASR_PROVIDER_OPTIONS, TRANSLATION_LABELS, TRANSLATION_PROVIDER_OPTIONS } from "@/lib/providers";
import { cn } from "@/lib/utils";
import type { AsrProviderKind, Settings, SettingsPatch, TranslationProviderKind } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AsrProviderFields } from "@/components/settings/AsrProviderFields";
import { AudioDeviceSelect, AudioProcessSelect } from "@/components/settings/AudioSourceFields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { TranslationProviderFields } from "@/components/settings/TranslationProviderFields";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "@/features/settings/useSettings";

const ASR_PROVIDER_ICONS: Record<AsrProviderKind, LucideIcon> = { whisper_local: HardDrive, openai: Cloud, sherpa: AudioLines, tinyasr: Cpu };
const TRANSLATION_SAMPLE = "Hello, how are you?";
type PendingAction = "settings" | "capture" | "translation" | "skip" | "finish";
type TestFeedback = { kind: "success" | "error"; message: string };
type CaptureFeedback = TestFeedback & { configuration: string };

export interface OnboardingDialogProps { settings: Settings }

function recipient(label: string, url?: string) {
  if (!url) return label;
  try {
    const host = new URL(url).host;
    return host ? `${label} · ${host}` : label;
  } catch {
    return label;
  }
}

function ReadinessRow({ title, ready, detail }: { title: string; ready: boolean; detail: string }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-ink">{title}</h3>
        <Badge variant={ready ? "success" : "warning"}>{ready ? t("已就绪") : t("未就绪")}</Badge>
      </div>
      <p className={cn("break-words text-xs leading-relaxed", ready ? "text-ink-muted" : "text-warning-text")}>{detail}</p>
    </div>
  );
}

export function OnboardingDialog({ settings }: OnboardingDialogProps) {
  const { t } = useI18n();
  const patch = usePatchSettings();
  const queryClient = useQueryClient();
  const [current, setCurrent] = useState(settings);
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<"original" | "bilingual">(settings.translation.enabled ? "bilingual" : "original");
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [captureFeedback, setCaptureFeedback] = useState<CaptureFeedback | null>(null);
  const [translationFeedback, setTranslationFeedback] = useState<TestFeedback | null>(null);
  const pendingRef = useRef<PendingAction | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { setCurrent(settings); }, [settings]);
  useEffect(() => { headingRef.current?.focus(); }, [step]);

  const bilingual = mode === "bilingual";
  const { audio, asr, translation, proxy } = current;
  const captureConfiguration = useMemo(
    () => JSON.stringify([audio, asr, proxy, translation.sourceLanguage]),
    [audio, asr, proxy, translation.sourceLanguage],
  );
  const capture = captureFeedback?.configuration === captureConfiguration ? captureFeedback : null;
  const recognitionVerified = capture?.kind === "success";
  const busy = pending !== null;
  const modelIsLocal = asr.provider !== "openai";
  const readinessQuery = useQuery({
    queryKey: ["engine-readiness", "onboarding", bilingual],
    queryFn: () => {
      const latest = queryClient.getQueryData<Settings>(SETTINGS_QUERY_KEY) ?? current;
      return engineReadiness(bilingual && !latest.translation.enabled
        ? { ...latest, translation: { ...latest.translation, enabled: true } }
        : undefined);
    },
    enabled: step >= 1,
    retry: false,
  });
  const readiness = readinessQuery.data;
  const checkingReadiness = readinessQuery.isFetching;
  const asrReady = !checkingReadiness && !readinessQuery.isError && readiness?.asr.ready === true;
  const translationReady = !checkingReadiness && !readinessQuery.isError && readiness?.translation.ready === true;
  const canFinish = asrReady && recognitionVerified && (!bilingual || translationReady);

  const withPending = async (action: PendingAction, task: () => Promise<void>) => {
    if (pendingRef.current !== null) return;
    pendingRef.current = action;
    setPending(action);
    try { await task(); }
    finally { pendingRef.current = null; setPending(null); }
  };
  const applyPatch = async (body: SettingsPatch) => {
    const saved = await patch(body);
    if (saved) setCurrent(saved);
  };
  const changeSettings = (body: SettingsPatch) => withPending("settings", async () => {
    if (body.audio || body.asr) setCaptureFeedback(null);
    if (body.translation) setTranslationFeedback(null);
    await applyPatch(body);
  });
  const changeMode = (value: typeof mode) => {
    setTranslationFeedback(null);
    setMode(value);
    void changeSettings({ translation: { enabled: value === "bilingual" } });
  };
  const markOnboarded = (action: "skip" | "finish") => withPending(action, () => applyPatch(action === "finish"
    ? { general: { onboarded: true }, translation: { enabled: bilingual } }
    : { general: { onboarded: true } }));

  const runCapture = () => withPending("capture", async () => {
    setCaptureFeedback(null);
    try {
      const result = await testAudioCapture();
      const text = result.text.trim();
      setCaptureFeedback({
        configuration: captureConfiguration,
        ...(result.voicedMs === 0
          ? { kind: "error", message: t("没有检测到语音。请检查输入设备和音量，说话或播放一段人声后再试。") }
          : text ? { kind: "success", message: text }
            : { kind: "error", message: t("检测到声音，但没有识别出文字。请用更清晰的人声再试。") }),
      });
    } catch (error) {
      setCaptureFeedback({ kind: "error", configuration: captureConfiguration, message: t("试音失败：{failure}", { failure: toErrorMessage(error) }) });
    }
  });
  const runTranslation = () => withPending("translation", async () => {
    setTranslationFeedback(null);
    try {
      const result = await testTranslation(TRANSLATION_SAMPLE, {
        ...current,
        translation: { ...translation, enabled: true, cacheEnabled: false },
      });
      const text = result.text.trim();
      setTranslationFeedback(text
        ? { kind: "success", message: t("翻译成功：{text}", { text }) }
        : { kind: "error", message: t("翻译服务未返回文字。请检查配置后重试。") });
    } catch (error) {
      setTranslationFeedback({ kind: "error", message: t("测试翻译失败：{failure}", { failure: toErrorMessage(error) }) });
    }
  });

  const translationRecipient = recipient(t(TRANSLATION_LABELS[translation.provider]),
    translation.provider === "llm" ? translation.llm.baseUrl : translation.provider === "custom" ? translation.custom.url : undefined);
  const translationMaySendContext = translation.provider === "llm" && Boolean(translation.llm.promptTemplate);
  const stepTitle = step === 0 ? t("欢迎使用 Shio") : step === 1 ? t("配置引擎") : t("完成设置");
  const stepDescription = step === 0 ? t("先选择 Shio 要聆听的音频来源。")
    : step === 1 ? t("先用实际声音验证识别，再按需设置翻译。")
      : t("确认识别结果和字幕模式，即可开始使用。");
  const nonWindows = typeof navigator !== "undefined" && !/Windows/i.test(navigator.userAgent);
  const recheckButton = <Button variant="outline" size="sm" onClick={() => void readinessQuery.refetch()} disabled={busy || checkingReadiness}><RefreshCw aria-hidden="true" />{t("重新检测")}</Button>;
  const readinessNotice = readinessQuery.isError ? (
    <div className="panel-inset flex flex-wrap items-center justify-between gap-2 p-3.5 text-xs text-destructive-text">
      <span role="alert">{t("检测引擎失败：{error}", { error: toErrorMessage(readinessQuery.error) })}</span>{recheckButton}
    </div>
  ) : checkingReadiness ? <p className="flex items-center gap-2 text-xs text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在检测引擎…")}</p> : null;

  return (
    <Dialog open onOpenChange={(nextOpen) => { if (!nextOpen) void markOnboarded("skip"); }}>
      <DialogContent className="max-w-[600px] gap-4 p-5" onPointerDownOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle ref={headingRef} tabIndex={-1}>{stepTitle}</DialogTitle>
          <DialogDescription>{stepDescription}</DialogDescription>
        </DialogHeader>
        <Progress value={((step + 1) / 3) * 100} aria-label={t("步骤 {step} / 3", { step: step + 1 })} />
        <div className="flex max-h-[54vh] flex-col gap-3 overflow-y-auto pr-1" key={step}>
          {step === 0 ? <>
            <div className="panel-inset flex flex-col gap-4 p-4" aria-busy={pending === "settings"}>
              <SegmentedField label={t("音频来源")} value={audio.source} options={AUDIO_SOURCE_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))} onChange={(source) => void changeSettings({ audio: { source } })} disabled={busy} />
              {audio.source === "process" ? (
                <AudioProcessSelect id="onboarding-audio-process" label={t("目标应用")} value={audio.processNames[0] ?? null} disabled={busy} onChange={(processName) => void changeSettings({ audio: { processNames: processName ? [processName] : [] } })} />
              ) : (
                <AudioDeviceSelect id="onboarding-audio-device" label={audio.source === "mix" ? t("系统声音设备") : t("输入设备")} kind={audio.source === "microphone" ? "microphone" : "loopback"} value={audio.deviceId} disabled={busy} onChange={(deviceId) => void changeSettings({ audio: { deviceId } })} />
              )}
              {audio.source === "mix" ? <AudioDeviceSelect id="onboarding-mic-device" label={t("麦克风设备")} kind="microphone" value={audio.micDeviceId} disabled={busy} onChange={(micDeviceId) => void changeSettings({ audio: { micDeviceId } })} /> : null}
              {nonWindows ? <p role="note" className="flex items-start gap-1.5 rounded-lg border border-warning/25 bg-warning/[0.07] px-3 py-2 text-xs leading-relaxed text-warning-text"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{t("当前版本音频采集仅完整支持 Windows；Linux 为尽力实现，macOS 暂不支持。")}</p> : null}
            </div>
            <p className="text-xs leading-relaxed text-ink-faint">{t("之后可在「设置 → 音频」中调整静音判定时长、语音检测阈值等高级选项。")}</p>
          </> : null}

          {step === 1 ? <>
            {readinessNotice}
            <div className="panel-inset flex flex-col gap-3 p-4">
              {readiness ? <ReadinessRow title={t("语音识别")} ready={readiness.asr.ready} detail={localizeReadiness(readiness.asr, t)} /> : <h3 className="text-[13px] font-semibold text-ink">{t("语音识别")}</h3>}
              <SegmentedField label={t("识别后端")} value={asr.provider} options={ASR_PROVIDER_OPTIONS.map(({ value, label }) => ({ value, label: value === "sherpa" ? t("X-ASR（推荐）") : t(label), icon: ASR_PROVIDER_ICONS[value] }))} onChange={(provider) => void changeSettings({ asr: { provider } })} disabled={busy} />
              <AsrProviderFields idPrefix="onboarding-asr" value={asr} labelPrefix="识别" disabled={busy} onPatch={(body) => changeSettings({ asr: body })} />
              <p id="onboarding-capture-disclosure" className="text-xs leading-relaxed text-ink-muted">
                {modelIsLocal ? t("试音在本机识别，不上传音频或保存会话记录。") : t("试音会将采集的音频发送给 {recipient}，不会保存会话记录。", { recipient: recipient(t(ASR_LABELS.openai), asr.openai.baseUrl) })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" aria-describedby="onboarding-capture-disclosure" onClick={() => void runCapture()} disabled={busy || !asrReady} aria-busy={pending === "capture"}>
                  {pending === "capture" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <AudioLines aria-hidden="true" />}{t("试音 3 秒")}
                </Button>
                {pending === "capture" ? <span className="text-xs text-ink-muted">{t("正在采集并识别…")}</span> : <span className="text-xs text-ink-muted">{t("试音时请说话或播放一段人声。")}</span>}
              </div>
              <div role="status" className={capture?.kind === "success" ? undefined : "sr-only"}>
                {capture?.kind === "success" ? <div className="border-l-2 border-success pl-3">
                  <p className="text-xs text-success-text">{t("试音结果")}</p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink">{capture.message}</p>
                </div> : null}
              </div>
              {capture?.kind === "error" ? <p role="alert" className="break-words text-xs text-warning-text">{capture.message}</p> : null}
            </div>

            <div className="panel-inset flex flex-col gap-3 p-4">
              <SegmentedField<typeof mode> label={t("字幕模式")} value={mode} options={[{ value: "original", label: t("仅原文") }, { value: "bilingual", label: t("双语") }]} onChange={changeMode} disabled={busy} />
              {!bilingual ? <p className="text-xs text-ink-muted">{t("仅显示识别原文，无需配置翻译服务。之后也可在设置中开启翻译。")}</p> : <>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="onboarding-translation-provider">{t("翻译服务")}</Label>
                  <Select value={translation.provider} onValueChange={(provider) => void changeSettings({ translation: { provider: provider as TranslationProviderKind } })} disabled={busy}>
                    <SelectTrigger id="onboarding-translation-provider"><SelectValue /></SelectTrigger>
                    <SelectContent>{TRANSLATION_PROVIDER_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <TranslationProviderFields idPrefix="onboarding-translation" value={translation} labelPrefix="翻译" disabled={busy} onCommit={(body) => changeSettings({ translation: body })} />
                {readiness && !readiness.translation.ready ? <p className="text-xs text-warning-text">{localizeReadiness(readiness.translation, t)}</p> : null}
                <p id="onboarding-translation-disclosure" className="text-xs leading-relaxed text-ink-muted">
                  {t("可选测试：向 {recipient} 发送示例文本「{sample}」，不发送试音的音频或识别结果。", { recipient: translationRecipient, sample: TRANSLATION_SAMPLE })}
                  {translationMaySendContext ? <>{" "}{t("翻译请求可能附带已配置的提示词。")}</> : null}
                </p>
                <Button className="self-start" variant="outline" size="sm" aria-describedby="onboarding-translation-disclosure" onClick={() => void runTranslation()} disabled={busy || !translationReady} aria-busy={pending === "translation"}>
                  {pending === "translation" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("测试翻译")}
                </Button>
                <div role="status" className={translationFeedback?.kind === "success" ? "break-words text-xs text-success-text" : "sr-only"}>{translationFeedback?.kind === "success" ? translationFeedback.message : null}</div>
                {translationFeedback?.kind === "error" ? <p role="alert" className="break-words text-xs text-warning-text">{translationFeedback.message}</p> : null}
              </>}
            </div>
          </> : null}

          {step === 2 ? <>
            {readinessNotice}
            <div className="panel-inset flex flex-col gap-2 p-4">
              <p className="text-xs text-ink-muted">{t("字幕模式")} · {bilingual ? t("双语") : t("仅原文")}</p>
              {recognitionVerified ? <p className="whitespace-pre-wrap break-words text-sm text-ink">{capture.message}</p> : <p className="text-xs text-warning-text">{t("请返回上一步，完成试音并识别出文字后再继续。")}</p>}
              {readiness && !readiness.asr.ready ? <p className="text-xs text-warning-text">{localizeReadiness(readiness.asr, t)}</p> : null}
              {bilingual && readiness && !readiness.translation.ready ? <>
                <p className="text-xs text-warning-text">{localizeReadiness(readiness.translation, t)}</p>
                <Button size="sm" variant="outline" className="self-start" onClick={() => changeMode("original")} disabled={busy}>{t("继续仅原文")}</Button>
              </> : null}
            </div>
            <p className="text-xs text-ink-muted">{t("随时按 ? 查看快捷键")}</p>
          </> : null}
        </div>
        <DialogFooter className="items-center justify-between gap-2 border-t border-line pt-4">
          <Button variant="ghost" size="sm" onClick={() => void markOnboarded("skip")} disabled={busy} aria-busy={pending === "skip"}>{t("跳过引导")}</Button>
          <div className="flex items-center gap-2">
            {step > 0 ? <Button variant="outline" size="sm" onClick={() => setStep(step - 1)} disabled={busy}>{t("上一步")}</Button> : null}
            {step < 2 ? <Button size="sm" onClick={() => setStep(step + 1)} disabled={busy}>{t("下一步")}</Button>
              : <Button size="sm" onClick={() => void markOnboarded("finish")} disabled={busy || !canFinish} aria-busy={pending === "finish"}>{t("开始使用")}</Button>}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
