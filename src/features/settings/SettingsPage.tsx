import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Info,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { engineReadiness } from "@/lib/api/providers";
import { SETTINGS_SECTION_ICONS, type SettingsSectionId } from "@/lib/icons";
import { ASR_LABELS, TRANSLATION_LABELS } from "@/lib/providers";
import { usePipeline } from "@/features/live/usePipeline";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { EngineReadiness, Settings } from "@/types";
import { AsrSection } from "./sections/AsrSection";
import { AudioSection } from "./sections/AudioSection";
import { GeneralSection } from "./sections/GeneralSection";
import { OverlaySection } from "./sections/OverlaySection";
import { TranslationSection } from "./sections/TranslationSection";
import { useSettings } from "./useSettings";

const SECTION_GROUPS: ReadonlyArray<{
  label: string;
  sections: ReadonlyArray<{ id: SettingsSectionId; label: string }>;
}> = [
  {
    label: "识别与翻译",
    sections: [
      { id: "audio", label: "音频" },
      { id: "asr", label: "语音识别" },
      { id: "translation", label: "翻译服务" },
    ],
  },
  {
    label: "外观与系统",
    sections: [
      { id: "overlay", label: "悬浮窗" },
      { id: "general", label: "通用" },
    ],
  },
];

const SECTIONS = SECTION_GROUPS.flatMap((group) => group.sections);

const PAGE_DESCRIPTION = "配置音频来源、语音识别、翻译服务商、悬浮窗外观、窗口尺寸与主题。";

interface SectionHeadingProps {
  titleId?: string;
  title: string;
  description: string;
  icon: LucideIcon;
  action?: ReactNode;
}

function SectionHeading({ titleId, title, description, icon: Icon, action }: SectionHeadingProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-[var(--surface-2)] text-primary">
          <Icon className="h-[15px] w-[15px]" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 id={titleId} className="text-[14px] font-semibold leading-5 tracking-tight text-ink">
            {title}
          </h2>
          <p className="mt-0.5 text-xs leading-5 text-ink-muted">{description}</p>
        </div>
      </div>
      {action ? <div className="ml-auto flex shrink-0 items-center">{action}</div> : null}
    </div>
  );
}

interface SectionProps {
  id: SettingsSectionId;
  title: string;
  description: string;
  children: ReactNode;
}

function Section({ id, title, description, children }: SectionProps) {
  const titleId = `settings-${id}-title`;
  return (
    <section id={`settings-${id}`} aria-labelledby={titleId} className="scroll-mt-3">
      <div className="panel overflow-hidden">
        <div className="border-b border-line px-5 py-4">
          <SectionHeading
            titleId={titleId}
            icon={SETTINGS_SECTION_ICONS[id]}
            title={title}
            description={description}
          />
        </div>
        <div className="px-5 py-5">{children}</div>
      </div>
    </section>
  );
}

interface ReadinessRowProps {
  label: string;
  providerLabel: string;
  ready: boolean;
  detail: string;
  className?: string;
}

function ReadinessRow({ label, providerLabel, ready, detail, className }: ReadinessRowProps) {
  return (
    <div className={cn("flex items-start gap-2.5 px-4 py-3.5", className)}>
      <span
        aria-hidden="true"
        data-ready={ready ? "true" : "false"}
        className={cn(
          "mt-[7px] h-2 w-2 shrink-0 rounded-full",
          ready ? "bg-success" : "bg-warning",
        )}
      />
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-[12.5px] font-medium text-ink">{label}</span>
          <span className="text-[11px] text-ink-faint">{providerLabel}</span>
        </div>
        <p
          className={cn(
            "break-words text-[12.5px] leading-relaxed",
            ready ? "text-ink-muted" : "text-warning-text",
          )}
        >
          {detail}
        </p>
      </div>
    </div>
  );
}

interface ReadinessRefreshProps {
  fetching: boolean;
  onRefresh: () => void;
}

function ReadinessRefresh({ fetching, onRefresh }: ReadinessRefreshProps) {
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={onRefresh}
      disabled={fetching}
      aria-busy={fetching}
    >
      <RefreshCw className={fetching ? "animate-spin" : undefined} aria-hidden="true" />
      重新检测
    </Button>
  );
}

interface ReadinessCardProps {
  asrLabel: string;
  translationLabel: string;
  loading: boolean;
  fetching: boolean;
  error: unknown;
  readiness: EngineReadiness | undefined;
  onRefresh: () => void;
}

function ReadinessCard({
  asrLabel,
  translationLabel,
  loading,
  fetching,
  error,
  readiness,
  onRefresh,
}: ReadinessCardProps) {
  return (
    <div>
      <div className="px-5">
        <SectionHeading
          icon={ShieldCheck}
          title="引擎就绪"
          description="开始翻译前检测当前识别与翻译配置是否可用。"
          action={<ReadinessRefresh fetching={fetching} onRefresh={onRefresh} />}
        />
      </div>
      <div className="panel mt-3.5 overflow-hidden" data-testid="readiness-card">
        {loading ? (
          <p className="flex items-center gap-2 px-4 py-3.5 text-[13px] text-ink-muted">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在检测引擎就绪状态…
          </p>
        ) : error ? (
          <p
            role="alert"
            className="m-3.5 break-words rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-2.5 text-xs text-destructive-text"
          >
            检测失败：{toErrorMessage(error)}
          </p>
        ) : readiness ? (
          <div className="flex flex-col">
            <div className="grid sm:grid-cols-2">
              <ReadinessRow
                label="语音识别"
                providerLabel={asrLabel}
                ready={readiness.asr.ready}
                detail={readiness.asr.detail}
                className="sm:border-r sm:border-line"
              />
              <ReadinessRow
                label="翻译服务"
                providerLabel={translationLabel}
                ready={readiness.translation.ready}
                detail={readiness.translation.detail}
              />
            </div>
            {readiness.issues.length > 0 ? (
              <ul
                aria-label="就绪问题"
                className="flex flex-col gap-1.5 border-t border-line bg-warning/[0.06] px-4 py-3"
              >
                {readiness.issues.map((issue) => (
                  <li
                    key={issue}
                    className="flex items-start gap-2 text-xs leading-relaxed text-warning-text"
                  >
                    <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{issue}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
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

export interface SettingsFocusRequest {
  section: string;
  /** 每次跳转递增，确保重复跳转到同一分区也会重新滚动。 */
  nonce: number;
}

export interface SettingsPageProps {
  /** 从命令面板等入口跳转时定位到的设置分区请求。 */
  focusSection?: SettingsFocusRequest | null;
}

export function SettingsPage({ focusSection = null }: SettingsPageProps) {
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
  const readinessQuery = useQuery({
    queryKey: ["engine-readiness"],
    queryFn: engineReadiness,
  });
  const [activeSection, setActiveSection] = useState<string>(SECTIONS[0].id);
  const [resetOpen, setResetOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasDraft = draft !== null;
  const focusTarget = focusSection?.section ?? null;
  const focusNonce = focusSection?.nonce;

  useEffect(() => {
    if (!focusTarget || focusNonce === undefined || !hasDraft) return;
    if (!SECTIONS.some((section) => section.id === focusTarget)) return;
    setActiveSection(focusTarget);
    const element = document.getElementById(`settings-${focusTarget}`);
    if (element && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "start" });
    }
  }, [focusTarget, focusNonce, hasDraft]);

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
  const persisted = saved ?? draft;
  const dirty = saved !== undefined && JSON.stringify(draft) !== JSON.stringify(saved);
  const dirtySections = new Set(
    saved
      ? SECTIONS.filter(
          (section) => JSON.stringify(draft[section.id]) !== JSON.stringify(saved[section.id]),
        ).map((section) => section.id)
      : [],
  );

  const refreshDerivedQueries = () => {
    void queryClient.invalidateQueries({ queryKey: ["engine-readiness"] });
    void queryClient.invalidateQueries({ queryKey: ["whisper-models"] });
    void queryClient.invalidateQueries({ queryKey: ["shortcut-status"] });
  };

  const handleSave = async () => {
    const ok = await save();
    if (ok) refreshDerivedQueries();
  };

  const handleConfirmReset = async () => {
    const ok = await reset();
    if (ok) {
      refreshDerivedQueries();
      setResetOpen(false);
    }
  };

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
              onClick={() => setResetOpen(true)}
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
              size="sm"
              onClick={() => void handleSave()}
              disabled={saving || resetting || !dirty}
              aria-busy={saving}
            >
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

      <div className="grid min-h-0 flex-1 gap-6 px-6 pb-5 md:grid-cols-[196px_minmax(0,1fr)]">
        <nav aria-label="设置分区" className="self-start">
          <div className="flex flex-wrap gap-1 md:flex-col md:gap-5">
            {SECTION_GROUPS.map((group) => (
              <div key={group.label} className="contents md:flex md:flex-col md:gap-0.5">
                <p className="hidden px-2.5 pb-1 text-[10.5px] font-medium tracking-wide text-ink-faint md:block">
                  {group.label}
                </p>
                {group.sections.map((section) => {
                  const Icon = SETTINGS_SECTION_ICONS[section.id];
                  const active = activeSection === section.id;
                  return (
                    <button
                      key={section.id}
                      type="button"
                      aria-current={active ? "true" : undefined}
                      data-dirty={dirtySections.has(section.id) ? "true" : undefined}
                      onClick={() => jumpToSection(section.id)}
                      className={cn(
                        "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-left text-[12.5px] font-medium outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring/70",
                        active
                          ? "bg-accent-soft-strong text-ink shadow-[inset_0_0_0_1px_var(--border-subtle)]"
                          : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink",
                      )}
                    >
                      <Icon
                        className={cn("h-4 w-4 shrink-0", active ? "text-primary" : "text-ink-faint")}
                        aria-hidden="true"
                      />
                      {section.label}
                      {dirtySections.has(section.id) ? (
                        <span
                          aria-hidden="true"
                          className="ml-auto h-1.5 w-1.5 rounded-full bg-warning"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </nav>

        <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 overflow-y-auto pr-1">
          <div className="flex w-full max-w-[960px] min-w-0 flex-col gap-6 pb-4 pt-0.5">
            <ReadinessCard
              asrLabel={ASR_LABELS[persisted.asr.provider]}
              translationLabel={TRANSLATION_LABELS[persisted.translation.provider]}
              loading={readinessQuery.isLoading}
              fetching={readinessQuery.isFetching}
              error={readinessQuery.isError ? readinessQuery.error : null}
              readiness={readinessQuery.data}
              onRefresh={() => void readinessQuery.refetch()}
            />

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
                settings={draft}
              />
            </Section>

            <Section
              id="translation"
              title="翻译服务"
              description="配置翻译服务商、源语言与目标语言，并试译验证连接。"
            >
              <TranslationSection
                value={draft.translation}
                onChange={(translation) =>
                  updateDraft((previous) => ({ ...previous, translation }))
                }
                settings={draft}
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
                dirty={dirty}
              />
            </Section>

            <Section
              id="general"
              title="通用"
              description="外观主题、快捷键、数据目录与应用信息。"
            >
              <GeneralSection
                value={draft.general}
                onChange={(general) => updateDraft((previous) => ({ ...previous, general }))}
                savedSettings={persisted}
              />
            </Section>
          </div>
        </div>
      </div>

      <Dialog
        open={resetOpen}
        onOpenChange={(open) => {
          if (!open && !resetting) setResetOpen(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>恢复默认设置</DialogTitle>
            <DialogDescription>
              确定恢复默认设置吗？所有自定义配置都会重置，包括 API
              密钥、模型路径、悬浮窗位置与大小、主窗口尺寸以及快捷键，且无法撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setResetOpen(false)}
              disabled={resetting}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void handleConfirmReset()}
              disabled={resetting}
              aria-busy={resetting}
            >
              {resetting ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw aria-hidden="true" />
              )}
              确认恢复
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
