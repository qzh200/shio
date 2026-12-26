import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AudioLines,
  Info,
  Languages,
  Layers,
  LoaderCircle,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { usePipeline } from "@/features/live/usePipeline";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Settings } from "@/types";
import { AsrSection } from "./sections/AsrSection";
import { AudioSection } from "./sections/AudioSection";
import { GeneralSection } from "./sections/GeneralSection";
import { OverlaySection } from "./sections/OverlaySection";
import { TranslationSection } from "./sections/TranslationSection";
import { useSettings } from "./useSettings";

const SECTIONS: ReadonlyArray<{
  id: string;
  label: string;
  icon: LucideIcon;
}> = [
  { id: "audio", label: "音频", icon: AudioLines },
  { id: "asr", label: "语音识别", icon: Sparkles },
  { id: "translation", label: "翻译服务", icon: Languages },
  { id: "overlay", label: "悬浮窗", icon: Layers },
  { id: "general", label: "通用", icon: Palette },
];

const PAGE_DESCRIPTION = "配置音频来源、语音识别、翻译服务商、悬浮窗外观与主题。";

interface SectionProps {
  id: string;
  title: string;
  description: string;
  icon: LucideIcon;
  children: ReactNode;
}

function Section({ id, title, description, icon: Icon, children }: SectionProps) {
  const titleId = `settings-${id}-title`;
  return (
    <section
      id={`settings-${id}`}
      aria-labelledby={titleId}
      className="scroll-mt-2"
    >
      <div className="mb-3.5 flex items-center gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-primary">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 id={titleId} className="text-[15px] font-semibold leading-5 tracking-tight text-ink">
            {title}
          </h2>
          <p className="mt-0.5 text-xs leading-5 text-ink-muted">{description}</p>
        </div>
      </div>
      <div className="panel p-4 md:p-5">{children}</div>
    </section>
  );
}

function SettingsLoading() {
  return (
    <div className="flex h-full min-h-0 flex-col" aria-busy="true">
      <PageHeader title="设置" description={PAGE_DESCRIPTION} />
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-[13px] text-ink-muted">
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
          <PageHeader title="设置" description={PAGE_DESCRIPTION} />
          <div className="flex min-h-0 flex-1 items-start px-6 pb-5">
            <div role="alert" className="panel w-full max-w-lg p-5">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-destructive/12 text-destructive-text">
                  <TriangleAlert className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 space-y-1">
                  <p className="text-[13px] font-semibold text-ink">无法加载设置</p>
                  <p className="break-words text-xs leading-relaxed text-ink-muted">
                    {toErrorMessage(error)}
                  </p>
                </div>
              </div>
              <Button
                className="mt-4"
                variant="outline"
                size="sm"
                onClick={() => void retry()}
                disabled={isFetching}
                aria-busy={isFetching}
              >
                <RefreshCw className={isFetching ? "animate-spin" : undefined} aria-hidden="true" />
                重试
              </Button>
            </div>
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
    const line = root.getBoundingClientRect().top + 64;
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
        description={PAGE_DESCRIPTION}
        actions={
          <>
            {dirty ? (
              <span className="flex items-center gap-1.5 rounded-full border border-warning/25 bg-warning/10 px-2.5 py-1 text-[11px] font-medium text-warning-text">
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-warning" />
                未保存的更改
              </span>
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

      <div className="grid min-h-0 flex-1 gap-5 px-6 pb-5 md:grid-cols-[204px_minmax(0,1fr)]">
        <nav aria-label="设置分区" className="self-start">
          <div className="panel flex flex-col gap-1 p-2">
            {SECTIONS.map((section) => {
              const Icon = section.icon;
              const active = activeSection === section.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => jumpToSection(section.id)}
                  className={cn(
                    "flex h-9 items-center gap-2.5 rounded-xl px-2.5 text-left text-[12.5px] font-medium outline-none transition-[background-color,color] focus-visible:ring-2 focus-visible:ring-ring/70",
                    active
                      ? "bg-accent-soft text-ink"
                      : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink",
                  )}
                >
                  <Icon
                    className={cn("h-4 w-4 shrink-0", active ? "text-primary" : "text-ink-faint")}
                    aria-hidden="true"
                  />
                  {section.label}
                </button>
              );
            })}
          </div>
        </nav>

        <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 overflow-y-auto pr-1">
          <div className="mx-auto flex max-w-[760px] flex-col gap-6 pb-2 pt-0.5">
            {running ? (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-xl border border-warning/25 bg-warning/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-warning-text"
              >
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <p>会话进行中：悬浮窗外观立即生效，其余设置下次开始会话时生效</p>
              </div>
            ) : null}

            {saveError ? (
              <p
                role="alert"
                className="break-words rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-2.5 text-xs text-destructive-text"
              >
                {saveError}
              </p>
            ) : null}

            <Section
              id="audio"
              title="音频"
              description="选择采集来源、输入设备与语音分段参数。"
              icon={AudioLines}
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
              icon={Sparkles}
            >
              <AsrSection
                value={draft.asr}
                onChange={(asr) => updateDraft((previous) => ({ ...previous, asr }))}
              />
            </Section>

            <Section
              id="translation"
              title="翻译服务"
              description="配置翻译服务商、源语言与目标语言，并试译验证连接。"
              icon={Languages}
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
              icon={Layers}
            >
              <OverlaySection
                value={draft.overlay}
                onChange={(overlay) => updateDraft((previous) => ({ ...previous, overlay }))}
              />
            </Section>

            <Section id="general" title="通用" description="外观主题与应用信息。" icon={Palette}>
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
