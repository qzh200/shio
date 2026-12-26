import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  AudioLines,
  Eye,
  EyeOff,
  GripHorizontal,
  Lock,
  PanelTopClose,
  PanelTopOpen,
  Play,
  PointerOff,
  Square,
  TriangleAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PHASE_META } from "@/lib/pipeline-status";
import { cn } from "@/lib/utils";
import type { ResolvedTheme } from "@/lib/theme";
import type { InterimSubtitle, OverlaySettings, PipelineState, SubtitleSegment } from "@/types";

const CLICK_THROUGH_HINT = "点击穿透已开启，可在主窗口或托盘关闭";

/** 无字幕活动超过该时长后悬浮窗自动变淡，让出桌面空间。 */
const IDLE_FADE_MS = 15_000;

function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 0.86;
  return Math.min(1, Math.max(0, value));
}

/** 顶部状态条里的迷你波形，随实时电平起伏。 */
function LevelBars({ level }: { level: number }) {
  const clamped = Math.min(1, Math.max(0, level));
  const factors = [0.4, 0.9, 0.6, 0.78];
  return (
    <span aria-hidden="true" className="pointer-events-none flex h-3.5 items-center gap-[2.5px]">
      {factors.map((factor, index) => (
        <span
          key={index}
          className="w-[2.5px] rounded-full bg-primary transition-[height] duration-100 ease-out"
          style={{ height: `${Math.max(3, Math.round(clamped * factor * 13))}px` }}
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
          className="relative inline-flex h-6 w-6 items-center justify-center rounded-full bg-foreground/[0.06] text-ink-muted transition-[background-color,color,transform] duration-150 after:absolute after:-inset-1 after:content-[''] hover:bg-foreground/[0.12] hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-transparent"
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
  interim: InterimSubtitle | null;
  state: PipelineState;
  level: number;
  theme: ResolvedTheme;
  onStart: () => void;
  onStop: () => void;
  onHide: () => void;
  onOpenMain: () => void;
  onToggleShowOriginal: () => void;
}

export function OverlayCard({
  settings,
  lines,
  interim,
  state,
  level,
  theme,
  onStart,
  onStop,
  onHide,
  onOpenMain,
  onToggleShowOriginal,
}: OverlayCardProps) {
  const reducedMotion = useReducedMotion() ?? false;
  const meta = PHASE_META[state.phase];
  const pulse =
    state.running && state.phase !== "idle" && state.phase !== "error" && state.phase !== "paused";
  const dragAttr = settings.locked ? {} : { "data-tauri-drag-region": "" };
  const maxLines = Math.max(0, Math.floor(settings.maxLines));
  const visibleLines = maxLines > 0 ? lines.slice(-maxLines) : [];
  // 高对比样式固定深色背板，投影按深色主题处理，避免浅色主题下亮色文字配白色投影。
  const darkSurface = theme === "dark" || settings.contrast === "high";
  const primaryShadow = darkSurface
    ? "0 2px 10px rgba(0, 0, 0, 0.6)"
    : "0 1px 1px rgba(255, 255, 255, 0.75)";
  const secondaryShadow = darkSurface
    ? "0 1px 5px rgba(0, 0, 0, 0.5)"
    : "0 1px 0 rgba(255, 255, 255, 0.5)";

  // 运行中且 15 秒无字幕/临时字幕活动时自动变淡；有新活动或停止时立即恢复。
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    setIdle(false);
    if (!state.running || state.phase === "paused") return;
    const timer = window.setTimeout(() => setIdle(true), IDLE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [state.running, state.phase, lines, interim]);

  return (
    <div
      data-testid="overlay-frame"
      data-idle={idle ? "true" : "false"}
      className={cn(
        "group/frame relative h-full w-full",
        !reducedMotion && "transition-opacity duration-500",
        idle && "opacity-60 hover:opacity-100",
      )}
    >
      {/* 背板层：opacity 只作用于表面，文字保持完全不透明以确保可读性 */}
      <div
        data-testid="overlay-card"
        aria-hidden="true"
        className={cn(
          "overlay-surface pointer-events-none absolute inset-0 overflow-hidden rounded-2xl",
          settings.contrast === "high" && "overlay-contrast-high",
        )}
        style={{ fontSize: `${settings.fontSize}px`, opacity: clampOpacity(settings.opacity) }}
      />

      <div
        data-testid="overlay-content"
        className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-2xl text-foreground"
        style={{ fontSize: `${settings.fontSize}px` }}
      >
        <div
          data-testid="overlay-top-bar"
          {...dragAttr}
          className={cn(
            "absolute inset-x-0 top-0 z-20 flex h-10 select-none items-center gap-2 px-3.5 text-[11px] text-ink-muted opacity-0 group-hover/frame:opacity-100 group-focus-within/frame:opacity-100",
            !reducedMotion && "transition-opacity duration-200",
            settings.locked ? "cursor-default" : "cursor-grab active:cursor-grabbing",
          )}
        >
          <div {...dragAttr} className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch">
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
                "pointer-events-none h-2 w-2 shrink-0 rounded-full",
                meta.dot,
                pulse && "motion-safe:animate-pulse",
              )}
            />
            <span
              role="status"
              aria-live="polite"
              className="pointer-events-none shrink-0 font-medium text-ink/85"
            >
              {meta.label}
            </span>
            {state.running ? <LevelBars level={level} /> : null}
            {state.phase === "error" && state.error ? (
              <span title={state.error} className="pointer-events-none truncate text-destructive-text">
                {state.error}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={settings.showOriginal ? "隐藏原文" : "显示原文"}
                  aria-pressed={settings.showOriginal}
                  onClick={onToggleShowOriginal}
                  className={cn(
                    "relative inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-[background-color,color,transform] duration-150 after:absolute after:-inset-1 after:content-[''] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-transparent",
                    settings.showOriginal
                      ? "bg-primary/20 text-primary"
                      : "bg-foreground/[0.06] text-ink-muted hover:bg-foreground/[0.12] hover:text-ink",
                  )}
                >
                  {settings.showOriginal ? (
                    <EyeOff className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Eye className="h-3 w-3" aria-hidden="true" />
                  )}
                  原文
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {settings.showOriginal ? "隐藏原文" : "显示原文"}
              </TooltipContent>
            </Tooltip>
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
              <PanelTopClose className="h-3.5 w-3.5" aria-hidden="true" />
            </OverlayIconButton>
          </div>
        </div>

        {visibleLines.length === 0 && interim === null ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <div className="flex items-center gap-2 text-ink-muted">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-foreground/[0.05]">
                <AudioLines
                  className={cn("h-4 w-4", pulse ? "text-primary" : "opacity-70")}
                  aria-hidden="true"
                />
              </span>
              <span className="overlay-text text-sm font-medium text-ink">等待音频…</span>
            </div>
            <p className="overlay-text m-0 text-xs text-ink-muted">
              开始监听后，识别与翻译结果会实时显示在这里
            </p>
            {!state.running ? (
              <button
                type="button"
                aria-label="开始监听"
                onClick={onStart}
                className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                开始监听
              </button>
            ) : null}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col justify-end gap-2 overflow-hidden px-5 pb-4 pt-2">
            <AnimatePresence initial={false}>
              {visibleLines.map((segment, index) => {
                const isLatest = index === visibleLines.length - 1;
                return (
                  <motion.div
                    key={segment.id}
                    data-testid={`overlay-line-${segment.id}`}
                    initial={reducedMotion ? false : { opacity: 0, y: 6 }}
                    animate={{ opacity: isLatest ? 1 : 0.6, y: 0 }}
                    transition={
                      reducedMotion ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }
                    }
                    className={cn(
                      "flex shrink-0 flex-col gap-0.5",
                      isLatest ? "opacity-100" : "opacity-60",
                    )}
                  >
                    {segment.translated !== null ? (
                      <p
                        className={cn(
                          "overlay-text m-0 whitespace-pre-wrap break-words leading-snug tracking-[-0.01em]",
                          isLatest ? "font-semibold" : "font-medium",
                        )}
                        style={{ fontSize: "1em", textShadow: primaryShadow }}
                      >
                        {segment.translated}
                      </p>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <Badge variant="destructive" className="gap-1 px-2 py-0.5 text-[11px]">
                          <TriangleAlert className="h-3 w-3" aria-hidden="true" />
                          翻译失败
                        </Badge>
                      </div>
                    )}
                    {settings.showOriginal || segment.translated === null ? (
                      <p
                        className="overlay-text m-0 whitespace-pre-wrap break-words font-normal leading-snug text-ink-muted"
                        style={{ fontSize: "0.78em", textShadow: secondaryShadow }}
                      >
                        {segment.original}
                      </p>
                    ) : null}
                  </motion.div>
                );
              })}
              {interim ? (
                <motion.div
                  key={`interim-${interim.sessionId}-${interim.interimId}`}
                  data-testid="overlay-interim"
                  initial={reducedMotion ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={
                    reducedMotion ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }
                  }
                  className="flex shrink-0 flex-col gap-0.5"
                >
                  <p
                    className="overlay-text m-0 font-medium leading-snug tracking-[-0.01em] text-ink-muted motion-safe:animate-pulse"
                    style={{ fontSize: "0.86em", textShadow: secondaryShadow }}
                  >
                    翻译中…
                  </p>
                  <p
                    className="overlay-text m-0 whitespace-pre-wrap break-words font-normal leading-snug text-ink-muted"
                    style={{ fontSize: "0.78em", textShadow: secondaryShadow }}
                  >
                    {interim.original}
                  </p>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>
        )}
        {settings.clickThrough ? (
          <div
            data-testid="overlay-click-through-badge"
            role="img"
            aria-label={CLICK_THROUGH_HINT}
            title={CLICK_THROUGH_HINT}
            className={cn(
              "pointer-events-none absolute right-3 top-3 z-30 inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-[var(--overlay-bg)] px-2 py-1 text-[11px] font-medium text-warning-text",
              settings.contrast === "high" && "overlay-contrast-high",
            )}
          >
            <PointerOff className="h-3 w-3" aria-hidden="true" />
            点击穿透
          </div>
        ) : null}
      </div>
    </div>
  );
}
