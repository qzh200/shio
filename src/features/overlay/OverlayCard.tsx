import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  AudioLines,
  EyeOff,
  GripHorizontal,
  Lock,
  PanelTopOpen,
  Play,
  PointerOff,
  Square,
  TriangleAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ResolvedTheme } from "@/lib/theme";
import type {
  OverlaySettings,
  PipelinePhase,
  PipelineState,
  SubtitleSegment,
} from "@/types";

interface PhaseMeta {
  label: string;
  dot: string;
}

const PHASE_META: Record<PipelinePhase, PhaseMeta> = {
  idle: { label: "待机", dot: "bg-muted-foreground/60" },
  listening: { label: "监听中", dot: "bg-success" },
  recognizing: { label: "识别中", dot: "bg-warning" },
  translating: { label: "翻译中", dot: "bg-primary" },
  error: { label: "错误", dot: "bg-destructive" },
};

const CLICK_THROUGH_HINT = "点击穿透已开启，可在主窗口或托盘关闭";

function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 0.86;
  return Math.min(1, Math.max(0, value));
}

function LevelBars({ level }: { level: number }) {
  const clamped = Math.min(1, Math.max(0, level));
  const factors = [0.45, 0.85, 0.65];
  return (
    <span aria-hidden="true" className="pointer-events-none flex h-3 items-end gap-[2px]">
      {factors.map((factor, index) => (
        <span
          key={index}
          className="w-[2px] rounded-full bg-primary/80 transition-[height] duration-75 ease-out"
          style={{ height: `${Math.max(2, Math.round(clamped * factor * 12))}px` }}
        />
      ))}
    </span>
  );
}

interface OverlayIconButtonProps {
  label: string;
  tooltip: string;
  onClick: () => void;
  children: ReactNode;
}

function OverlayIconButton({ label, tooltip, onClick, children }: OverlayIconButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={onClick}
          className="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-border/50 bg-foreground/[0.04] text-muted-foreground transition-colors duration-150 hover:border-primary/35 hover:bg-primary/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-transparent active:scale-95"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

export interface OverlayCardProps {
  settings: OverlaySettings;
  lines: SubtitleSegment[];
  state: PipelineState;
  level: number;
  theme: ResolvedTheme;
  onStart: () => void;
  onStop: () => void;
  onHide: () => void;
  onOpenMain: () => void;
}

export function OverlayCard({
  settings,
  lines,
  state,
  level,
  theme,
  onStart,
  onStop,
  onHide,
  onOpenMain,
}: OverlayCardProps) {
  const reducedMotion = useReducedMotion() ?? false;
  const meta = PHASE_META[state.phase];
  const pulse = state.running && state.phase !== "idle" && state.phase !== "error";
  const dragAttr = settings.locked ? {} : { "data-tauri-drag-region": "" };
  const maxLines = Math.max(0, Math.floor(settings.maxLines));
  const visibleLines = maxLines > 0 ? lines.slice(-maxLines) : [];
  const primaryShadow =
    theme === "dark"
      ? "0 2px 10px rgba(0, 0, 0, 0.6), 0 1px 2px rgba(0, 0, 0, 0.45)"
      : "0 1px 1px rgba(255, 255, 255, 0.75), 0 0 12px rgba(255, 255, 255, 0.35)";
  const secondaryShadow =
    theme === "dark" ? "0 1px 6px rgba(0, 0, 0, 0.5)" : "0 1px 0 rgba(255, 255, 255, 0.5)";

  return (
    <div data-testid="overlay-frame" className="relative h-full w-full">
      {/* 液态玻璃背景层：opacity 只作用于玻璃背板，文字保持完全不透明以确保可读性 */}
      <div
        data-testid="overlay-card"
        aria-hidden="true"
        className="glass-overlay pointer-events-none absolute inset-0 overflow-hidden rounded-[18px]"
        style={{ fontSize: `${settings.fontSize}px`, opacity: clampOpacity(settings.opacity) }}
      >
        <div className="absolute inset-0 bg-gradient-to-br from-white/25 via-transparent to-transparent dark:from-white/[0.06]" />
        <div className="absolute -left-12 -top-20 h-36 w-64 rounded-full bg-white/45 blur-3xl dark:bg-white/[0.07]" />
        <div className="absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-white/80 to-transparent dark:via-white/25" />
        <div className="absolute inset-x-3 bottom-0 h-9 rounded-b-[18px] bg-gradient-to-t from-black/[0.06] to-transparent dark:from-black/30" />
      </div>

      <div
        data-testid="overlay-content"
        className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-[18px] text-foreground"
        style={{ fontSize: `${settings.fontSize}px` }}
      >
        <div
          data-testid="overlay-top-bar"
          {...dragAttr}
          className={cn(
            "group/topbar relative z-10 flex h-9 shrink-0 select-none items-center gap-2 px-3 text-[11px] text-muted-foreground",
            settings.locked ? "cursor-default" : "cursor-grab active:cursor-grabbing",
          )}
        >
          <div
            {...dragAttr}
            className="flex min-w-0 flex-1 items-center gap-2 self-stretch"
          >
            {settings.locked ? (
              <Lock className="pointer-events-none h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
            ) : (
              <GripHorizontal
                className="pointer-events-none h-3.5 w-3.5 shrink-0 opacity-50"
                aria-hidden="true"
              />
            )}
            <span
              data-testid="overlay-status-dot"
              aria-hidden="true"
              className={cn(
                "pointer-events-none h-2 w-2 shrink-0 rounded-full shadow-[0_0_8px_currentColor]",
                meta.dot,
                pulse && "motion-safe:animate-pulse",
              )}
            />
            <span
              role="status"
              aria-live="polite"
              className="pointer-events-none shrink-0 font-medium text-foreground/80"
            >
              {meta.label}
            </span>
            {state.running ? <LevelBars level={level} /> : null}
            {state.phase === "error" && state.error ? (
              <span
                title={state.error}
                className="pointer-events-none truncate text-destructive-text"
              >
                {state.error}
              </span>
            ) : null}
          </div>

          {settings.clickThrough ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  role="img"
                  aria-label={CLICK_THROUGH_HINT}
                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-warning/40 bg-warning/15 text-warning-text"
                >
                  <PointerOff className="h-3 w-3" aria-hidden="true" />
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom">{CLICK_THROUGH_HINT}</TooltipContent>
            </Tooltip>
          ) : null}

          <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/topbar:opacity-100 group-focus-within/topbar:opacity-100">
            {state.running ? (
              <OverlayIconButton label="停止" tooltip="停止会话" onClick={onStop}>
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              </OverlayIconButton>
            ) : (
              <OverlayIconButton label="开始" tooltip="开始监听" onClick={onStart}>
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              </OverlayIconButton>
            )}
            <OverlayIconButton label="主窗口" tooltip="打开主窗口" onClick={onOpenMain}>
              <PanelTopOpen className="h-3.5 w-3.5" aria-hidden="true" />
            </OverlayIconButton>
            <OverlayIconButton label="隐藏" tooltip="隐藏悬浮窗" onClick={onHide}>
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            </OverlayIconButton>
          </div>
        </div>

        {visibleLines.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
            <div className="flex items-center gap-2 text-muted-foreground">
              <AudioLines className="h-4 w-4 opacity-70" aria-hidden="true" />
              <span className="text-sm font-medium tracking-wide">等待音频…</span>
            </div>
            <p className="m-0 text-xs text-muted-foreground/80">
              开始监听后，识别与翻译结果会实时显示在这里
            </p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col justify-end gap-1.5 overflow-hidden px-4 pb-3 pt-1">
            <AnimatePresence initial={false}>
              {visibleLines.map((segment) => (
                <motion.div
                  key={segment.id}
                  data-testid={`overlay-line-${segment.id}`}
                  initial={reducedMotion ? false : { y: 10, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  transition={
                    reducedMotion
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 420, damping: 34, mass: 0.8 }
                  }
                  className="flex shrink-0 flex-col gap-0.5"
                >
                  {segment.translated !== null ? (
                    <p
                      className="m-0 whitespace-pre-wrap break-words font-semibold leading-snug"
                      style={{ fontSize: "1em", textShadow: primaryShadow }}
                    >
                      {segment.translated}
                    </p>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <Badge
                        variant="destructive"
                        className="gap-1 px-1.5 py-0.5 text-[11px]"
                      >
                        <TriangleAlert className="h-3 w-3" aria-hidden="true" />
                        翻译失败
                      </Badge>
                    </div>
                  )}
                  {settings.showOriginal || segment.translated === null ? (
                    <p
                      className="m-0 whitespace-pre-wrap break-words font-normal leading-snug text-muted-foreground"
                      style={{ fontSize: "0.78em", textShadow: secondaryShadow }}
                    >
                      {segment.original}
                    </p>
                  ) : null}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>
    </div>
  );
}
