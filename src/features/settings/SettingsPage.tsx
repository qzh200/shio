import type { ReactNode } from "react";
import {
  Info,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Save,
  TriangleAlert,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { usePipeline } from "@/features/live/usePipeline";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { AsrSection } from "./sections/AsrSection";
import { AudioSection } from "./sections/AudioSection";
import { GeneralSection } from "./sections/GeneralSection";
import { OverlaySection } from "./sections/OverlaySection";
import { TranslationSection } from "./sections/TranslationSection";
import { useSettings } from "./useSettings";

const PAGE_HEADER = (
  <PageHeader
    title="设置"
    description="配置音频来源、语音识别、翻译服务商、悬浮窗外观与主题。"
  />
);

interface SectionProps {
  id: string;
  title: string;
  description: string;
  children: ReactNode;
}

function Section({ id, title, description, children }: SectionProps) {
  const titleId = `settings-${id}-title`;
  return (
    <section
      id={`settings-${id}`}
      aria-labelledby={titleId}
      className="scroll-mt-4 px-6 py-6 first:pt-5 last:pb-5"
    >
      <div className="mb-4">
        <h2 id={titleId} className="text-[13px] font-semibold text-foreground">
          {title}
        </h2>
        <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}

function SettingsLoading() {
  return (
    <div className="flex min-h-full flex-col gap-5" aria-busy="true">
      {PAGE_HEADER}
      <div role="status" className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在加载设置…
      </div>
      <Card className="max-w-[960px] p-5" aria-hidden="true">
        <div className="animate-pulse space-y-4">
          <div className="h-4 w-28 rounded bg-muted" />
          <div className="h-3 w-56 rounded bg-muted" />
          <div className="h-9 w-full rounded-md bg-muted" />
        </div>
      </Card>
    </div>
  );
}

export function SettingsPage() {
  const {
    draft,
    updateDraft,
    isError,
    isFetching,
    error,
    retry,
    saving,
    resetting,
    saveError,
    save,
    reset,
  } = useSettings();
  const { state: pipelineState } = usePipeline();
  const running = pipelineState.running;

  if (!draft) {
    if (isError) {
      return (
        <div className="flex min-h-full flex-col gap-5">
          {PAGE_HEADER}
          <Card role="alert" className="max-w-[960px] p-5">
            <div className="flex items-start gap-2.5">
              <TriangleAlert
                className="mt-0.5 h-4 w-4 shrink-0 text-destructive-text"
                aria-hidden="true"
              />
              <div className="min-w-0 space-y-1">
                <p className="text-[13px] font-medium text-foreground">无法加载设置</p>
                <p className="break-words text-[13px] leading-relaxed text-muted-foreground">
                  {toErrorMessage(error)}
                </p>
              </div>
            </div>
            <Button
              className="mt-4"
              variant="outline"
              onClick={() => void retry()}
              disabled={isFetching}
              aria-busy={isFetching}
            >
              <RefreshCw className={isFetching ? "animate-spin" : undefined} aria-hidden="true" />
              重试
            </Button>
          </Card>
        </div>
      );
    }
    return <SettingsLoading />;
  }

  return (
    <div className="flex min-h-full flex-col gap-5">
      <div className="mx-auto flex w-full max-w-[960px] flex-1 flex-col gap-5">
        {PAGE_HEADER}

        {running ? (
          <div
            role="status"
            className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-[13px] text-warning-text"
          >
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>会话进行中：悬浮窗外观立即生效，其余设置下次开始会话时生效</p>
          </div>
        ) : null}

        <Card className="p-0">
          <div className="divide-y divide-border">
            <Section
              id="audio"
              title="音频"
              description="选择采集来源、输入设备与语音分段参数。"
            >
              <AudioSection
                value={draft.audio}
                onChange={(audio) => updateDraft((previous) => ({ ...previous, audio }))}
              />
            </Section>

            <Section
              id="asr"
              title="语音识别"
              description="选择本地 Whisper 或 OpenAI 兼容识别服务。"
            >
              <AsrSection
                value={draft.asr}
                onChange={(asr) => updateDraft((previous) => ({ ...previous, asr }))}
              />
            </Section>

            <Section
              id="translation"
              title="翻译服务"
              description="配置翻译服务商、源语言与目标语言。"
            >
              <TranslationSection
                value={draft.translation}
                onChange={(translation) =>
                  updateDraft((previous) => ({ ...previous, translation }))
                }
              />
            </Section>

            <Section
              id="overlay"
              title="悬浮窗"
              description="调整悬浮字幕窗的外观与交互方式，保存后立即生效。"
            >
              <OverlaySection
                value={draft.overlay}
                onChange={(overlay) => updateDraft((previous) => ({ ...previous, overlay }))}
              />
            </Section>

            <Section id="general" title="通用" description="外观主题与应用信息。">
              <GeneralSection
                value={draft.general}
                onChange={(general) => updateDraft((previous) => ({ ...previous, general }))}
              />
            </Section>
          </div>
        </Card>

        <div className="sticky bottom-0 z-10 mt-auto pt-2">
          <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-panel">
            {saveError ? (
              <p role="alert" className="mb-2 break-words text-xs text-destructive-text">
                {saveError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs leading-relaxed text-muted-foreground">
                悬浮窗外观保存后立即生效；其余设置在下次开始会话时生效。
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={() => void reset()}
                  disabled={saving || resetting}
                  aria-busy={resetting}
                >
                  {resetting ? (
                    <LoaderCircle className="animate-spin" aria-hidden="true" />
                  ) : (
                    <RotateCcw aria-hidden="true" />
                  )}
                  恢复默认
                </Button>
                <Button
                  onClick={() => void save()}
                  disabled={saving || resetting}
                  aria-busy={saving}
                >
                  {saving ? (
                    <LoaderCircle className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Save aria-hidden="true" />
                  )}
                  保存设置
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
