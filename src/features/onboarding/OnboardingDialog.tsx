import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AudioLines,
  Cloud,
  HardDrive,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { listAudioDevices } from "@/lib/api/session";
import { AUDIO_SOURCE_OPTIONS } from "@/lib/icons";
import {
  ASR_LABELS,
  ASR_PROVIDER_OPTIONS,
  TRANSLATION_LABELS,
  TRANSLATION_PROVIDER_OPTIONS,
} from "@/lib/providers";
import { formatAccelerator, GLOBAL_SHORTCUT_ACTIONS } from "@/lib/shortcuts";
import type { PageKey } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type {
  AudioSourceKind,
  Settings,
  SettingsPatch,
  TranslationProviderKind,
} from "@/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AsrOpenAiFields } from "@/components/settings/AsrOpenAiFields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { TranslationProviderFields } from "@/components/settings/TranslationProviderFields";
import { ModelManager } from "@/features/settings/ModelManager";
import { usePatchSettings } from "@/features/settings/useSettings";

const DEFAULT_DEVICE_VALUE = "default";

type PendingAction = null | "audio" | "skip" | "finish" | "settings";

export interface OnboardingDialogProps {
  /** 已加载的当前设置（`general.onboarded === false` 时由 AppShell 挂载）。 */
  settings: Settings;
  onNavigate: (page: PageKey, section?: string) => void;
}

function ReadinessRow({
  title,
  providerLabel,
  ready,
  detail,
  action,
}: {
  title: string;
  providerLabel: string;
  ready: boolean;
  detail: string;
  action: ReactNode;
}) {
  return (
    <div className="panel-inset flex items-start gap-3 p-3.5">
      <span
        aria-hidden="true"
        data-ready={ready ? "true" : "false"}
        className={cn(
          "mt-1.5 h-2 w-2 shrink-0 rounded-full",
          ready ? "bg-success" : "bg-warning",
        )}
      />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-ink-muted">{title}</span>
          <span className="text-[11px] text-ink-faint">{providerLabel}</span>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[10.5px] font-medium",
              ready ? "bg-success/12 text-success-text" : "bg-warning/12 text-warning-text",
            )}
          >
            {ready ? "已就绪" : "未就绪"}
          </span>
        </div>
        <p
          className={cn(
            "break-words text-[13px] leading-relaxed",
            ready ? "text-ink-muted" : "text-warning-text",
          )}
        >
          {detail}
        </p>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}

/**
 * 首次使用引导：① 选择音频来源 → ② 配置引擎（识别/翻译）并检查就绪 → ③ 认识全局快捷键。
 * 所有修改通过补丁立即保存；完成、跳过或关闭都会持久化 `general.onboarded = true`。
 */
export function OnboardingDialog({ settings, onNavigate }: OnboardingDialogProps) {
  const patch = usePatchSettings();
  const [current, setCurrent] = useState<Settings>(settings);
  const [step, setStep] = useState(0);
  const [pending, setPending] = useState<PendingAction>(null);
  const pendingRef = useRef<PendingAction>(null);

  useEffect(() => {
    setCurrent(settings);
  }, [settings]);

  const begin = (next: Exclude<PendingAction, null>): boolean => {
    if (pendingRef.current !== null) return false;
    pendingRef.current = next;
    setPending(next);
    return true;
  };

  const end = () => {
    pendingRef.current = null;
    setPending(null);
  };

  const applyPatch = useCallback(
    async (body: SettingsPatch): Promise<Settings | null> => {
      const saved = await patch(body);
      if (saved) setCurrent(saved);
      return saved;
    },
    [patch],
  );

  const devicesQuery = useQuery({
    queryKey: ["audio-devices", current.audio.source],
    queryFn: () => listAudioDevices(current.audio.source),
  });
  const devices = devicesQuery.data ?? [];
  const selectedDeviceValue = current.audio.deviceId ?? DEFAULT_DEVICE_VALUE;
  const configuredMissing =
    current.audio.deviceId !== null &&
    !devicesQuery.isLoading &&
    !devicesQuery.isError &&
    !devices.some((device) => device.id === current.audio.deviceId);
  const deviceSelectDisabled =
    pending !== null ||
    devicesQuery.isLoading ||
    devicesQuery.isError ||
    devicesQuery.isFetching;

  const readinessQuery = useQuery({
    queryKey: ["engine-readiness"],
    queryFn: () => engineReadiness(),
    enabled: step === 1,
  });

  const saveAudio = async (audioPatch: SettingsPatch["audio"], successMessage: string) => {
    if (!begin("audio")) return;
    try {
      const saved = await applyPatch({ audio: audioPatch });
      if (saved) toast.success(successMessage);
    } finally {
      end();
    }
  };

  const handleSourceChange = (source: AudioSourceKind, label: string) => {
    if (current.audio.source === source || pending !== null) return;
    void saveAudio({ source, deviceId: null }, `音频来源已切换：${label}`);
  };

  const handleDeviceChange = (value: string) => {
    const deviceId = value === DEFAULT_DEVICE_VALUE ? null : value;
    if (deviceId === current.audio.deviceId || pending !== null) return;
    void saveAudio({ deviceId }, "输入设备已更新");
  };

  const markOnboarded = async (
    target: Exclude<PendingAction, null>,
    after?: () => void,
  ) => {
    if (!begin(target)) return;
    try {
      const saved = await applyPatch({ general: { onboarded: true } });
      if (saved) after?.();
    } finally {
      end();
    }
  };

  const goToSettings = (section: "asr" | "translation") => {
    void markOnboarded("settings", () => onNavigate("settings", section));
  };

  const handleDismiss = (nextOpen: boolean) => {
    if (nextOpen) return;
    void markOnboarded("skip");
  };

  const handleRecheck = () => {
    void readinessQuery.refetch();
  };

  const handleAsrProviderChange = (provider: Settings["asr"]["provider"]) => {
    if (provider === current.asr.provider) return;
    void applyPatch({ asr: { provider } });
  };

  const handleTranslationProviderChange = (provider: TranslationProviderKind) => {
    if (provider === current.translation.provider) return;
    void applyPatch({ translation: { provider } });
  };

  const readiness = readinessQuery.data;
  const issues = readiness?.issues ?? [];

  return (
    <Dialog open onOpenChange={handleDismiss}>
      <DialogContent className="max-w-[600px] gap-4 p-5">
        <DialogHeader>
          <DialogTitle>
            {step === 0 ? "欢迎使用 Shio" : step === 1 ? "配置引擎" : "完成设置"}
          </DialogTitle>
          <DialogDescription>
            {step === 0
              ? "选择音频来源，Shio 会实时捕获声音并生成双语字幕。"
              : step === 1
                ? "选择识别与翻译服务，配置模型或密钥后即可开始使用。"
                : "记住这些全局快捷键，随时可以开始翻译。"}
          </DialogDescription>
        </DialogHeader>

        <div
          className="flex items-center gap-1.5"
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={3}
          aria-valuenow={step + 1}
          aria-label={`步骤 ${step + 1} / 3`}
        >
          {[0, 1, 2].map((index) => (
            <span
              key={index}
              aria-hidden="true"
              className={cn(
                "h-1.5 flex-1 rounded-full transition-colors",
                index <= step ? "bg-primary" : "bg-[var(--surface-3)]",
              )}
            />
          ))}
        </div>

        {step === 0 ? (
          <div className="flex flex-col gap-3">
            <div
              className="panel-inset flex flex-col gap-4 p-4"
              aria-busy={pending === "audio"}
            >
              <div className="flex flex-col gap-2">
                <span
                  id="onboarding-audio-source-label"
                  className="text-xs font-medium text-ink-muted"
                >
                  音频来源
                </span>
                <div
                  role="group"
                  aria-labelledby="onboarding-audio-source-label"
                  className="segmented w-fit"
                >
                  {AUDIO_SOURCE_OPTIONS.map((option) => {
                    const active = current.audio.source === option.value;
                    const Icon = option.icon;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        disabled={pending !== null}
                        onClick={() => handleSourceChange(option.value, option.label)}
                        className="segmented-item"
                      >
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="onboarding-audio-device">输入设备</Label>
                <Select
                  value={selectedDeviceValue}
                  disabled={deviceSelectDisabled}
                  onValueChange={handleDeviceChange}
                >
                  <SelectTrigger id="onboarding-audio-device" aria-label="输入设备">
                    <SelectValue placeholder="选择输入设备" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_DEVICE_VALUE}>系统默认设备</SelectItem>
                    {configuredMissing && current.audio.deviceId ? (
                      <SelectItem value={current.audio.deviceId} disabled>
                        原设备不可用
                      </SelectItem>
                    ) : null}
                    {devices.map((device) => (
                      <SelectItem key={device.id} value={device.id}>
                        {device.name}
                        {device.isDefault ? "（默认）" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {devicesQuery.isLoading ? (
                  <p className="flex items-center gap-1.5 text-[11.5px] text-ink-faint">
                    <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
                    正在读取音频设备…
                  </p>
                ) : devicesQuery.isError ? (
                  <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-destructive-text">
                    <span>读取音频设备失败：{toErrorMessage(devicesQuery.error)}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => void devicesQuery.refetch()}
                    >
                      <RefreshCw aria-hidden="true" />
                      重试
                    </Button>
                  </div>
                ) : devices.length === 0 ? (
                  <p className="text-[11.5px] text-ink-faint">
                    未检测到可用设备，将使用系统默认设备。
                  </p>
                ) : null}
              </div>
            </div>
            <p className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-ink-faint">
              <AudioLines className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              之后可在「设置 → 音频」中调整静音判定时长、语音检测阈值等高级选项。
            </p>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="flex max-h-[54vh] flex-col gap-4 overflow-y-auto pr-1">
            <div className="panel-inset flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] font-semibold text-ink">语音识别</p>
                <span className="text-[11px] text-ink-faint">
                  {ASR_LABELS[current.asr.provider]}
                </span>
              </div>
              <SegmentedField
                label="识别后端"
                labelId="onboarding-asr-provider-label"
                value={current.asr.provider}
                options={ASR_PROVIDER_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label,
                  icon: option.value === "whisper_local" ? HardDrive : Cloud,
                }))}
                onChange={handleAsrProviderChange}
              />
              {current.asr.provider === "whisper_local" ? (
                <ModelManager
                  activeModelPath={current.asr.local.modelPath}
                  downloadSource={current.asr.local.downloadSource}
                  onSelectModel={(modelPath) => {
                    void applyPatch({ asr: { local: { modelPath } } });
                  }}
                />
              ) : (
                <AsrOpenAiFields
                  idPrefix="onboarding-asr-openai"
                  value={current.asr.openai}
                  labelPrefix="识别"
                  onCommit={(openai) => applyPatch({ asr: { openai } })}
                />
              )}
            </div>

            <div className="panel-inset flex flex-col gap-3 p-4">
              <p className="text-[13px] font-semibold text-ink">翻译服务</p>
              <div className="flex flex-col gap-2">
                <Label htmlFor="onboarding-translation-provider">翻译服务</Label>
                <Select
                  value={current.translation.provider}
                  onValueChange={(next) =>
                    handleTranslationProviderChange(next as TranslationProviderKind)
                  }
                >
                  <SelectTrigger id="onboarding-translation-provider" aria-label="翻译服务">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TRANSLATION_PROVIDER_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <TranslationProviderFields
                idPrefix="onboarding-translation"
                value={current.translation}
                labelPrefix="翻译"
                onCommit={(translationPatch) => applyPatch({ translation: translationPatch })}
              />
            </div>

            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">引擎状态</span>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="重新检测"
                  onClick={handleRecheck}
                  disabled={readinessQuery.isFetching}
                  aria-busy={readinessQuery.isFetching}
                >
                  <RefreshCw
                    className={cn(readinessQuery.isFetching && "animate-spin")}
                    aria-hidden="true"
                  />
                  重新检测
                </Button>
              </div>
              {readinessQuery.isLoading ? (
                <p
                  className="panel-inset flex items-center gap-2 p-3.5 text-[13px] text-ink-muted"
                  aria-busy="true"
                >
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                  正在检测引擎…
                </p>
              ) : readinessQuery.isError ? (
                <p
                  role="alert"
                  className="panel-inset flex items-start gap-2 p-3.5 text-[13px] text-destructive-text"
                >
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  检测引擎失败：{toErrorMessage(readinessQuery.error)}
                </p>
              ) : readiness ? (
                <>
                  <ReadinessRow
                    title="语音识别"
                    providerLabel={ASR_LABELS[current.asr.provider]}
                    ready={readiness.asr.ready}
                    detail={readiness.asr.detail}
                    action={
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label="前往设置：语音识别"
                        onClick={() => goToSettings("asr")}
                        disabled={pending !== null}
                        aria-busy={pending === "settings"}
                      >
                        前往设置
                      </Button>
                    }
                  />
                  <ReadinessRow
                    title="翻译服务"
                    providerLabel={TRANSLATION_LABELS[current.translation.provider]}
                    ready={readiness.translation.ready}
                    detail={readiness.translation.detail}
                    action={
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label="前往设置：翻译服务"
                        onClick={() => goToSettings("translation")}
                        disabled={pending !== null}
                        aria-busy={pending === "settings"}
                      >
                        前往设置
                      </Button>
                    }
                  />
                  {issues.length > 0 ? (
                    <ul
                      aria-label="待解决问题"
                      className="flex flex-col gap-1 text-[12px] leading-relaxed text-warning-text"
                    >
                      {issues.map((issue, index) => (
                        <li key={`${index}-${issue}`} className="flex items-start gap-2">
                          <span
                            aria-hidden="true"
                            className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-warning"
                          />
                          <span className="break-words">{issue}</span>
                        </li>
                      ))}
                    </ul>
                  ) : readiness.asr.ready && readiness.translation.ready ? (
                    <p className="text-[12px] text-ink-muted">一切就绪，可以开始翻译了。</p>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="flex flex-col gap-3">
            <p className="text-[13px] leading-relaxed text-ink-muted">
              全局快捷键在任意窗口下生效；可随时在「设置 → 快捷键」中修改，按 <Kbd>?</Kbd>{" "}
              再次查看快捷键帮助。
            </p>
            <dl className="panel-inset flex flex-col gap-2.5 p-4">
              {GLOBAL_SHORTCUT_ACTIONS.map((meta) => {
                const tokens = formatAccelerator(current.general.shortcuts[meta.action]);
                return (
                  <div
                    key={meta.action}
                    className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"
                  >
                    <dt className="text-ink-muted">{meta.label}</dt>
                    <dd className="flex flex-wrap items-center gap-1">
                      {tokens.length === 0 ? (
                        <span className="text-[11.5px] text-ink-faint">未绑定</span>
                      ) : (
                        tokens.map((token, index) => (
                          <Kbd key={`${token}-${index}`}>{token}</Kbd>
                        ))
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void markOnboarded("skip")}
            disabled={pending !== null}
            aria-busy={pending === "skip"}
          >
            跳过引导
          </Button>
          <div className="flex items-center gap-2">
            {step > 0 ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setStep((currentStep) => Math.max(0, currentStep - 1))}
                disabled={pending !== null}
              >
                上一步
              </Button>
            ) : null}
            {step < 2 ? (
              <Button
                size="sm"
                onClick={() => setStep((currentStep) => Math.min(2, currentStep + 1))}
                disabled={pending !== null}
              >
                下一步
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={() => void markOnboarded("finish")}
                disabled={pending !== null}
                aria-busy={pending === "finish"}
              >
                开始使用
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
