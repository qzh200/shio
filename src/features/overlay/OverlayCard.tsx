import { useEffect, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion, type Transition } from "framer-motion";
import { AudioLines, Eye, EyeOff, GripHorizontal, Lock, PanelTopClose, PanelTopOpen, Play, PointerOff, Settings as SettingsIcon, Square, TriangleAlert, Unlock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/layout/ContextMenu";
import { PHASE_META } from "@/lib/pipeline-status";
import { cn } from "@/lib/utils";
import type { ResolvedTheme } from "@/lib/theme";
import type { InterimSubtitle, OverlaySettings, PipelineState, SubtitleSegment } from "@/types";
import { OverlaySettingsPanel } from "./OverlaySettingsPanel";
const CLICK_THROUGH_HINT = "点击穿透已开启，可在主窗口或托盘关闭";
const IDLE_FADE_MS = 15_000;
const iconBtnCls =
  "relative inline-flex h-6 w-6 items-center justify-center rounded-full bg-foreground/[0.06] text-ink-muted transition-[background-color,color,transform] duration-150 after:absolute after:-inset-1 after:content-[''] hover:bg-foreground/[0.12] hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-transparent";
const toggleBtnCls =
  "relative inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-[background-color,color,transform] duration-150 after:absolute after:-inset-1 after:content-[''] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-transparent";
const topBarCls =
  "absolute inset-x-0 top-0 z-20 flex h-10 select-none items-center gap-2 px-3.5 text-[11px] text-ink-muted";
const startPillCls =
  "mt-1 inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const originalCls = "overlay-text m-0 whitespace-pre-wrap break-words font-normal leading-snug text-ink-muted";
const interimCls = "overlay-text m-0 font-medium leading-snug tracking-[-0.01em] text-ink-muted motion-safe:animate-pulse";
function LevelBars({ level }: { level: number }) {
  const clamped = Math.min(1, Math.max(0, level));
  return (
    <span aria-hidden="true" className="pointer-events-none flex h-3.5 items-center gap-[2.5px]">
      {[0.4, 0.9, 0.6, 0.78].map((factor, index) => (
        <span key={index} className="w-[2.5px] rounded-full bg-primary transition-[height] duration-100 ease-out" style={{ height: `${Math.max(3, Math.round(clamped * factor * 13))}px` }} />
      ))}
    </span>
  );
}
function OverlayIconButton({ label, tooltip, onClick, pressed, children }: { label: string; tooltip: string; onClick: () => void; pressed?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} aria-pressed={pressed} onClick={onClick} className={cn(iconBtnCls, pressed && "bg-primary/20 text-primary hover:bg-primary/25 hover:text-primary")}>{children}</button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tooltip}</TooltipContent>
    </Tooltip>
  );
}
function isDarkHex(hex: string): boolean {
  const value = hex.replace("#", "");
  if (value.length !== 6) return true;
  const r = Number.parseInt(value.slice(0, 2), 16), g = Number.parseInt(value.slice(2, 4), 16), b = Number.parseInt(value.slice(4, 6), 16);
  if (![r, g, b].every(Number.isFinite)) return true;
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
}
interface OverlayCardProps {
  settings: OverlaySettings; lines: SubtitleSegment[]; interim: InterimSubtitle | null; state: PipelineState; level: number; theme: ResolvedTheme;
  onStart: () => void; onStop: () => void; onHide: () => void; onOpenMain: () => void; onToggleShowOriginal: () => void;
  onPatchSettings: (patch: Partial<OverlaySettings>) => void;
}
export function OverlayCard({
  settings, lines, interim, state, level, theme, onStart, onStop, onHide, onOpenMain, onToggleShowOriginal, onPatchSettings,
}: OverlayCardProps) {
  const reducedMotion = useReducedMotion() ?? false;
  const meta = PHASE_META[state.phase];
  const pulse = state.running && state.phase !== "idle" && state.phase !== "error" && state.phase !== "paused";
  const dragAttr = settings.locked ? {} : { "data-tauri-drag-region": "" };
  const maxLines = Math.max(0, Math.floor(settings.maxLines));
  const visibleLines = maxLines > 0 ? lines.slice(-maxLines) : [];
  const darkSurface = settings.backgroundColor ? isDarkHex(settings.backgroundColor) : theme === "dark" || settings.contrast === "high";
  const primaryShadow = darkSurface ? "0 2px 10px rgba(0, 0, 0, 0.6)" : "0 1px 1px rgba(255, 255, 255, 0.75)";
  const secondaryShadow = darkSurface ? "0 1px 5px rgba(0, 0, 0, 0.5)" : "0 1px 0 rgba(255, 255, 255, 0.5)";
  const showOriginalLabel = settings.showOriginal ? "隐藏原文" : "显示原文";
  const enter = reducedMotion ? false : { opacity: 0, y: 6 };
  const transition: Transition = reducedMotion ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] };
  const [idle, setIdle] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const { menu: contextMenuState, open: openContextMenu, close: closeContextMenu } = useContextMenu();
  useEffect(() => {
    setIdle(false);
    if (!state.running || state.phase === "paused") return;
    const timer = window.setTimeout(() => setIdle(true), IDLE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [state.running, state.phase, lines, interim]);
  useEffect(() => { if (settings.clickThrough) setPanelOpen(false); }, [settings.clickThrough]);
  const subtitleVars: CSSProperties | undefined = settings.textColor
    ? ({ color: settings.textColor, "--text-strong": settings.textColor, "--text-muted": `color-mix(in srgb, ${settings.textColor} 78%, transparent)` } as CSSProperties)
    : undefined;
  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const items: ContextMenuItem[] = [
      { label: panelOpen ? "关闭悬浮窗设置" : "悬浮窗设置", icon: SettingsIcon, onSelect: () => setPanelOpen((open) => !open) },
      { label: settings.showOriginal ? "隐藏原文" : "显示原文", icon: settings.showOriginal ? EyeOff : Eye, onSelect: onToggleShowOriginal },
      { label: settings.locked ? "解锁位置" : "锁定位置", icon: settings.locked ? Unlock : Lock, onSelect: () => onPatchSettings({ locked: !settings.locked }) },
      { separator: true, label: "" },
      { label: state.running ? "停止翻译" : "开始翻译", icon: state.running ? Square : Play, onSelect: state.running ? onStop : onStart },
      { label: "打开主窗口", icon: PanelTopOpen, onSelect: onOpenMain },
      { label: "隐藏悬浮窗", icon: PanelTopClose, onSelect: onHide },
    ];
    openContextMenu(event, items);
  };
  return (
    <div
      data-testid="overlay-frame"
      data-idle={idle ? "true" : "false"}
      onContextMenu={handleContextMenu}
      className={cn("group/frame relative h-full w-full", !reducedMotion && "transition-opacity duration-500", panelOpen ? "opacity-100" : idle && "opacity-60 hover:opacity-100")}
    >
      <div
        data-testid="overlay-card"
        aria-hidden="true"
        className={cn("overlay-surface pointer-events-none absolute inset-0 overflow-hidden rounded-2xl", settings.contrast === "high" && "overlay-contrast-high")}
        style={{ fontSize: `${settings.fontSize}px`, opacity: Number.isFinite(settings.opacity) ? Math.min(1, Math.max(0, settings.opacity)) : 0.86, ...(settings.backgroundColor ? { background: settings.backgroundColor } : {}) }}
      />
      <div
        data-testid="overlay-content"
        className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-2xl text-foreground"
        style={{ fontSize: `${settings.fontSize}px` }}
      >
        <div
          data-testid="overlay-top-bar"
          {...dragAttr}
          className={cn(topBarCls, !reducedMotion && "transition-opacity duration-200", panelOpen ? "opacity-100" : "opacity-0 group-hover/frame:opacity-100 group-focus-within/frame:opacity-100", settings.locked ? "cursor-default" : "cursor-grab active:cursor-grabbing")}
        >
          <div {...dragAttr} className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch">
            {settings.locked ? (
              <Lock className="pointer-events-none h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
            ) : (
              <GripHorizontal className="pointer-events-none h-3.5 w-3.5 shrink-0 opacity-50" aria-hidden="true" />
            )}
            <span
              data-testid="overlay-status-dot"
              aria-hidden="true"
              className={cn("pointer-events-none h-2 w-2 shrink-0 rounded-full", meta.dot, pulse && "motion-safe:animate-pulse")}
            />
            <span role="status" aria-live="polite" className="pointer-events-none shrink-0 font-medium text-ink/85">{meta.label}</span>
            {state.running ? <LevelBars level={level} /> : null}
            {state.phase === "error" && state.error ? (
              <span title={state.error} className="pointer-events-none truncate text-destructive-text">{state.error}</span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <OverlayIconButton label="悬浮窗设置" tooltip={panelOpen ? "关闭设置" : "调整颜色与外观"} pressed={panelOpen} onClick={() => setPanelOpen((open) => !open)}>
              <SettingsIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </OverlayIconButton>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={showOriginalLabel}
                  aria-pressed={settings.showOriginal}
                  onClick={onToggleShowOriginal}
                  className={cn(
                    toggleBtnCls,
                    settings.showOriginal
                      ? "bg-primary/20 text-primary"
                      : "bg-foreground/[0.06] text-ink-muted hover:bg-foreground/[0.12] hover:text-ink",
                  )}
                >
                  {settings.showOriginal ? <EyeOff className="h-3 w-3" aria-hidden="true" /> : <Eye className="h-3 w-3" aria-hidden="true" />}
                  原文
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{showOriginalLabel}</TooltipContent>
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
                <AudioLines className={cn("h-4 w-4", pulse ? "text-primary" : "opacity-70")} aria-hidden="true" />
              </span>
              <span className="overlay-text text-sm font-medium text-ink">等待音频…</span>
            </div>
            <p className="overlay-text m-0 text-xs text-ink-muted">开始监听后，识别与翻译结果会实时显示在这里</p>
            {!state.running ? (
              <button type="button" aria-label="开始监听" onClick={onStart} className={startPillCls}>
                <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                开始监听
              </button>
            ) : null}
          </div>
        ) : (
          <div style={subtitleVars} className="flex min-h-0 flex-1 flex-col justify-end gap-2 overflow-hidden px-5 pb-4 pt-2">
            <AnimatePresence initial={false}>
              {visibleLines.map((segment, index) => {
                const isLatest = index === visibleLines.length - 1;
                return (
                  <motion.div
                    key={segment.id}
                    data-testid={`overlay-line-${segment.id}`}
                    initial={enter}
                    animate={{ opacity: isLatest ? 1 : 0.6, y: 0 }}
                    transition={transition}
                    className={cn("flex shrink-0 flex-col gap-0.5", isLatest ? "opacity-100" : "opacity-60")}
                  >
                    {segment.translated !== null ? (
                      <p
                        className={cn("overlay-text m-0 whitespace-pre-wrap break-words leading-snug tracking-[-0.01em]", isLatest ? "font-semibold" : "font-medium")}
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
                      <p className={originalCls} style={{ fontSize: "0.78em", textShadow: secondaryShadow }}>{segment.original}</p>
                    ) : null}
                  </motion.div>
                );
              })}
              {interim ? (
                <motion.div
                  key={`interim-${interim.sessionId}-${interim.interimId}`}
                  data-testid="overlay-interim"
                  initial={enter}
                  animate={{ opacity: 1, y: 0 }}
                  transition={transition}
                  className="flex shrink-0 flex-col gap-0.5"
                >
                  <p className={interimCls} style={{ fontSize: "0.86em", textShadow: secondaryShadow }}>翻译中…</p>
                  <p className={originalCls} style={{ fontSize: "0.78em", textShadow: secondaryShadow }}>{interim.original}</p>
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>
        )}
        {panelOpen ? <OverlaySettingsPanel settings={settings} theme={theme} onPatch={onPatchSettings} onClose={() => setPanelOpen(false)} /> : null}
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
      <ContextMenu state={contextMenuState} onClose={closeContextMenu} />
    </div>
  );
}
