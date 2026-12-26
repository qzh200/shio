import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Search } from "lucide-react";
import { getSettings } from "@/lib/api/settings";
import { ACTIVE_PHASES, PHASE_META } from "@/lib/pipeline-status";
import { ASR_LABELS, TRANSLATION_LABELS } from "@/lib/providers";
import type { PageKey } from "@/lib/navigation";
import { formatElapsed } from "@/lib/format";
import { cn } from "@/lib/utils";
import { usePipeline } from "@/features/live/usePipeline";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";

export interface TopBarProps {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  onOpenPalette: () => void;
}

/** 顶部状态栏：当前会话阶段（可点击回到实时页）与命令面板入口。 */
export function TopBar({ page, onNavigate, onOpenPalette }: TopBarProps) {
  const { state, elapsedSec } = usePipeline();
  const meta = PHASE_META[state.phase];
  const pulse = state.running && ACTIVE_PHASES[state.phase];
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: getSettings,
    staleTime: 10_000,
  });
  const chain = settings
    ? `${ASR_LABELS[settings.asr.provider]} → ${TRANSLATION_LABELS[settings.translation.provider]}`
    : "正在读取引擎配置…";

  return (
    <header className="surface-glass relative z-10 flex h-12 shrink-0 items-center gap-3 border-b border-[var(--glass-border)] px-4">
      <button
        type="button"
        onClick={() => onNavigate("live")}
        className="group flex min-w-0 items-center gap-2.5 rounded-full border border-line bg-[color-mix(in_srgb,var(--surface-2)_60%,transparent)] px-2.5 py-1 text-left outline-none transition-colors hover:border-line-strong hover:bg-[var(--surface-2)] focus-visible:ring-2 focus-visible:ring-ring/70"
        title="打开实时翻译"
      >
        <span
          aria-hidden="true"
          className={cn(
            "relative flex h-2 w-2 shrink-0 items-center justify-center rounded-full",
            meta.dot,
          )}
        >
          {pulse ? (
            <span
              className={cn(
                "absolute inset-0 rounded-full motion-safe:animate-tide-ring",
                meta.dot,
              )}
            />
          ) : null}
        </span>
        <span className="truncate text-[12.5px] font-medium text-ink">{meta.label}</span>
        {state.running ? (
          <span className="font-mono text-[11px] tabular-nums text-ink-muted">
            {formatElapsed(elapsedSec)}
          </span>
        ) : null}
        {page !== "live" ? (
          <>
            <span aria-hidden="true" className="hidden h-3 w-px bg-line-strong sm:block" />
            <span className="hidden truncate text-[11px] text-ink-faint sm:block">{chain}</span>
          </>
        ) : null}
        <ChevronRight
          aria-hidden="true"
          className="h-3 w-3 shrink-0 text-ink-faint opacity-0 transition-opacity group-hover:opacity-100"
        />
      </button>

      <div className="ml-auto flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={onOpenPalette}
          className="h-8 gap-2 rounded-lg pl-2.5 pr-2 text-ink-muted"
          aria-label="打开命令面板"
        >
          <Search aria-hidden="true" />
          <span className="hidden sm:inline">搜索命令</span>
          <span className="ml-1 flex items-center gap-0.5">
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </span>
        </Button>
      </div>
    </header>
  );
}
