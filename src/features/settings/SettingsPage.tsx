import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
import { cn } from "@/lib/utils";
import type { Settings } from "@/types";
import { AsrSection } from "./sections/AsrSection";
import { AudioSection } from "./sections/AudioSection";
import { GeneralSection } from "./sections/GeneralSection";
import { OverlaySection } from "./sections/OverlaySection";
import { TranslationSection } from "./sections/TranslationSection";
import { useSettings } from "./useSettings";

const SECTIONS = [
  { id: "audio", label: "音频" },
  { id: "asr", label: "语音识别" },
  { id: "translation", label: "翻译服务" },
  { id: "overlay", label: "悬浮窗" },
  { id: "general", label: "通用" },
] as const;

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
      className="scroll-mt-4 border-t border-border pt-7 first:border-t-0 first:pt-0"
    >
      <div className="mb-4">
        <h2 id={titleId} className="text-[13px] font-semibold text-foreground">
          {title}
        </h2>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}

function SettingsLoading() {
  return (
    <div className="flex h-full min-h-0 flex-col" aria-busy="true">
      {PAGE_HEADER}
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[13px] text-muted-foreground">
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在加载设置…
      </div>
    </div>
  );
}

export function SettingsPage() {
  const queryClient = useQueryClient();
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
  const [activeSection, setActiveSection] = useState<string>(SECTIONS[0].id);
  const scrollRef = useRef<HTMLDivElement>(null);

  if (!draft) {
    if (isError) {
      return (
        <div className="flex h-full min-h-0 flex-col">
          {PAGE_HEADER}
          <div className="flex min-h-0 flex-1 items-start p-5">
            <Card role="alert" className="w-full max-w-xl p-4">
              <div className="flex items-start gap-2.5">
                <TriangleAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-destructive-text"
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-1">
                  <p className="text-[13px] font-medium text-foreground">无法加载设置</p>
                  <p className="break-words text-xs leading-relaxed text-muted-foreground">
                    {toErrorMessage(error)}
                  </p>
                </div>
              </div>
              <Button
                className="mt-3"
                variant="outline"
                size="sm"
                onClick={() => void retry()}
                disabled={isFetching}
                aria-busy={isFetching}
              >
                <RefreshCw className={isFetching ? "animate-spin" : undefined} aria-hidden="true" />
                重试
              </Button>
            </Card>
          </div>
        </div>
      );
    }
    return <SettingsLoading />;
  }

  const saved = queryClient.getQueryData<Settings>(["settings"]);
  const dirty = saved !== undefined && JSON.stringify(draft) !== JSON.stringify(saved);

  const jumpToSection = (id: string) => {
    setActiveSection(id);
    document.getElementById(`settings-${id}`)?.scrollIntoView({ block: "start" });
  };

  const handleScroll = () => {
    const root = scrollRef.current;
    if (!root) return;
    const line = root.getBoundingClientRect().top + 72;
    let current: string = SECTIONS[0].id;
    for (const section of SECTIONS) {
      const el = document.getElementById(`settings-${section.id}`);
      if (el && el.getBoundingClientRect().top <= line) current = section.id;
    }
    setActiveSection(current);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="设置"
        description="配置音频来源、语音识别、翻译服务商、悬浮窗外观与主题。"
        actions={
          <>
            {dirty ? (
              <span className="hidden text-[11px] text-warning-text sm:inline">未保存的更改</span>
            ) : null}
            <Button
              variant="outline"
              size="sm"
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
            <Button size="sm" onClick={() => void save()} disabled={saving || resetting} aria-busy={saving}>
              {saving ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <Save aria-hidden="true" />
              )}
              保存设置
            </Button>
          </>
        }
      />

      <div className="grid min-h-0 flex-1 md:grid-cols-[168px_minmax(0,1fr)]">
        <nav aria-label="设置分区" className="border-r border-border bg-[var(--sidebar)] p-2">
          <ul className="flex flex-col gap-0.5">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <button
                  type="button"
                  aria-current={activeSection === section.id ? "true" : undefined}
                  onClick={() => jumpToSection(section.id)}
                  className={cn(
                    "flex h-7 w-full items-center rounded-md px-2.5 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    activeSection === section.id
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {section.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 overflow-y-auto">
          <div className="mx-auto max-w-[760px] px-6 py-5">
            {running ? (
              <div
                role="status"
                className="mb-5 flex items-start gap-2 rounded-md border border-warning/25 bg-warning/[0.08] px-3 py-2 text-xs leading-relaxed text-warning-text"
              >
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <p>会话进行中：悬浮窗外观立即生效，其余设置下次开始会话时生效</p>
              </div>
            ) : null}

            {saveError ? (
              <p
                role="alert"
                className="mb-5 break-words rounded-md border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs text-destructive-text"
              >
                {saveError}
              </p>
            ) : null}

            <Section id="audio" title="音频" description="选择采集来源、输入设备与语音分段参数。">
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
        </div>
      </div>
    </div>
  );
}
