import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Cpu,
  Info,
  Languages,
  LoaderCircle,
  Monitor,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  TriangleAlert,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { getPipelineState } from "@/lib/api/session";
import { TiltCard } from "@/components/glass/TiltCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AsrSection } from "./sections/AsrSection";
import { AudioSection } from "./sections/AudioSection";
import { GeneralSection } from "./sections/GeneralSection";
import { OverlaySection } from "./sections/OverlaySection";
import { TranslationSection } from "./sections/TranslationSection";
import { useSettings } from "./useSettings";

const PAGE_HEADER = (
  <PageHeader
    icon={Settings}
    title="设置"
    description="配置音频来源、语音识别、翻译服务商、悬浮窗外观与主题。"
  />
);

interface SectionCardProps {
  id: string;
  icon: LucideIcon;
  title: string;
  description: string;
  children: ReactNode;
}

function SectionCard({ id, icon: Icon, title, description, children }: SectionCardProps) {
  const titleId = `settings-${id}-title`;
  return (
    <TiltCard>
      <Card>
        <section id={`settings-${id}`} aria-labelledby={titleId} className="scroll-mt-4">
          <CardHeader className="flex-row items-start gap-3 space-y-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
              <Icon className="h-4 w-4" aria-hidden="true" />
            </div>
            <div className="min-w-0 space-y-1">
              <CardTitle id={titleId}>{title}</CardTitle>
              <CardDescription>{description}</CardDescription>
            </div>
          </CardHeader>
          <CardContent>{children}</CardContent>
        </section>
      </Card>
    </TiltCard>
  );
}

function SettingsLoading() {
  return (
    <div className="flex min-h-full flex-col gap-5" aria-busy="true">
      {PAGE_HEADER}
      <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在加载设置…
      </div>
      {[0, 1, 2].map((index) => (
        <Card key={index} className="p-5" aria-hidden="true">
          <div className="animate-pulse space-y-3">
            <div className="h-4 w-28 rounded bg-foreground/10" />
            <div className="h-3 w-56 rounded bg-foreground/5" />
            <div className="h-10 w-full rounded-[10px] bg-foreground/5" />
          </div>
        </Card>
      ))}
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
  const stateQuery = useQuery({
    queryKey: ["pipeline-state"],
    queryFn: getPipelineState,
    staleTime: 0,
  });
  const running = stateQuery.data?.running ?? false;

  if (!draft) {
    if (isError) {
      return (
        <div className="flex min-h-full flex-col gap-5">
          {PAGE_HEADER}
          <Card role="alert" className="max-w-xl p-6">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-destructive/30 bg-destructive/10 text-destructive-text">
                <TriangleAlert className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium text-foreground">无法加载设置</p>
                <p className="break-words text-sm leading-relaxed text-muted-foreground">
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
      {PAGE_HEADER}

      {running ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-warning/35 bg-warning/10 px-4 py-3 text-sm text-warning-text shadow-sm"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>会话进行中：悬浮窗外观立即生效，其余设置下次开始会话时生效</p>
        </div>
      ) : null}

      <div className="flex flex-col gap-4">
        <SectionCard
          id="audio"
          icon={Volume2}
          title="音频"
          description="选择采集来源、输入设备与语音分段参数。"
        >
          <AudioSection
            value={draft.audio}
            onChange={(audio) => updateDraft((previous) => ({ ...previous, audio }))}
          />
        </SectionCard>

        <SectionCard
          id="asr"
          icon={Cpu}
          title="语音识别"
          description="选择本地 Whisper 或 OpenAI 兼容识别服务。"
        >
          <AsrSection
            value={draft.asr}
            onChange={(asr) => updateDraft((previous) => ({ ...previous, asr }))}
          />
        </SectionCard>

        <SectionCard
          id="translation"
          icon={Languages}
          title="翻译服务"
          description="配置翻译服务商、源语言与目标语言。"
        >
          <TranslationSection
            value={draft.translation}
            onChange={(translation) =>
              updateDraft((previous) => ({ ...previous, translation }))
            }
          />
        </SectionCard>

        <SectionCard
          id="overlay"
          icon={Monitor}
          title="悬浮窗"
          description="调整悬浮字幕窗的外观与交互方式，保存后立即生效。"
        >
          <OverlaySection
            value={draft.overlay}
            onChange={(overlay) => updateDraft((previous) => ({ ...previous, overlay }))}
          />
        </SectionCard>

        <SectionCard
          id="general"
          icon={Palette}
          title="通用"
          description="外观主题与应用信息。"
        >
          <GeneralSection
            value={draft.general}
            onChange={(general) => updateDraft((previous) => ({ ...previous, general }))}
          />
        </SectionCard>
      </div>

      <div className="sticky bottom-0 z-10 mt-auto pt-2">
        <div className="glass flex flex-col gap-2 rounded-2xl border border-border/70 px-4 py-3 shadow-glass">
          {saveError ? (
            <p role="alert" className="break-words text-xs text-destructive-text">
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
  );
}
