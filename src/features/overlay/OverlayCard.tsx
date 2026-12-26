import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, type UIEvent } from "react";
import { AnimatePresence, motion, useReducedMotion, type Transition } from "framer-motion";
import { ArrowDown, AudioLines, Eye, EyeOff, GripHorizontal, Languages, Lock, PanelTopClose, PanelTopOpen, Play, PointerOff, Settings as SettingsIcon, Square, TriangleAlert, Unlock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/layout/ContextMenu";
import { useI18n } from "@/lib/i18n";
import { PHASE_META } from "@/lib/pipeline-status";
import { cn } from "@/lib/utils";
import type { ResolvedTheme } from "@/lib/theme";
import type { InterimSubtitle, OverlaySettings, PipelineState, SubtitleSegment } from "@/types";
import { OverlaySettingsPanel } from "./OverlaySettingsPanel";
import { parseGlossary, splitByTerms } from "./glossary";
import { fitOverlayFontSize, resolveOverlayStyle } from "./overlayStyle";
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
interface OverlayCardProps {
  settings: OverlaySettings; glossary?: string; lines: SubtitleSegment[]; interim: InterimSubtitle | null; state: PipelineState; level: number; theme: ResolvedTheme;
  onStart: () => void; onStop: () => void; onHide: () => void; onOpenMain: () => void; onToggleShowOriginal: () => void; onToggleShowTranslation: () => void;
  onPatchSettings: (patch: Partial<OverlaySettings>) => void;
}
export function OverlayCard({
  settings, glossary = "", lines, interim, state, level, theme, onStart, onStop, onHide, onOpenMain, onToggleShowOriginal, onToggleShowTranslation, onPatchSettings,
}: OverlayCardProps) {
  const { t } = useI18n();
  const reducedMotion = useReducedMotion() ?? false;
  const meta = PHASE_META[state.phase];
  const pulse = state.running && state.phase !== "idle" && state.phase !== "error" && state.phase !== "paused";
  const dragAttr = settings.locked ? {} : { "data-tauri-drag-region": "" };
  const maxLines = Math.max(0, Math.floor(settings.maxLines));
  const resolved = resolveOverlayStyle(settings, theme);
  const effectiveFontSize = fitOverlayFontSize(settings.height, maxLines, settings.fontSize);
  const primaryShadow = resolved.darkSurface ? "0 2px 10px rgba(0, 0, 0, 0.6)" : "0 1px 1px rgba(255, 255, 255, 0.75)";
  const secondaryShadow = resolved.darkSurface ? "0 1px 5px rgba(0, 0, 0, 0.5)" : "0 1px 0 rgba(255, 255, 255, 0.5)";
  const showTranslationLabel = settings.showTranslation ? t("隐藏译文") : t("显示译文");
  const showOriginalLabel = settings.showOriginal ? t("隐藏原文") : t("显示原文");
  const enter = reducedMotion ? false : { opacity: 0, y: 6 };
  const transition: Transition = reducedMotion ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] };
  const [idle, setIdle] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [stickToBottom, setStickToBottom] = useState(true);
  const [overflowTop, setOverflowTop] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { menu: contextMenuState, open: openContextMenu, close: closeContextMenu } = useContextMenu();
  const glossaryPairs = useMemo(() => parseGlossary(glossary), [glossary]);
  const sourceTerms = useMemo(() => glossaryPairs.map((pair) => pair.source), [glossaryPairs]);
  const targetTerms = useMemo(() => glossaryPairs.map((pair) => pair.target), [glossaryPairs]);
  useEffect(() => {
    setIdle(false);
    if (!state.running || state.phase === "paused") return;
    const timer = window.setTimeout(() => setIdle(true), IDLE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [state.running, state.phase, lines, interim]);
  useEffect(() => { if (settings.clickThrough) setPanelOpen(false); }, [settings.clickThrough]);
  useEffect(() => { if (lines.length === 0) setStickToBottom(true); }, [lines.length]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (stickToBottom) el.scrollTop = el.scrollHeight;
    setOverflowTop(el.scrollTop > 4);
  }, [lines, interim, stickToBottom]);
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    setStickToBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 16);
    setOverflowTop(el.scrollTop > 4);
  };
  const jumpToLatest = () => {
    setStickToBottom(true);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  // minimal 预设沿用主题的 --text-strong / --text-muted，避免覆盖为自引用变量；其余预设按解析出的文字颜色派生弱化色。
  const subtitleVars: CSSProperties | undefined = resolved.textColor
    ? resolved.mutedTextColor
      ? ({ color: resolved.textColor } as CSSProperties)
      : ({ color: resolved.textColor, "--text-strong": resolved.textColor, "--text-muted": `color-mix(in srgb, ${resolved.textColor} 78%, transparent)` } as CSSProperties)
    : undefined;
  const surfaceStyle: CSSProperties = {
    opacity: resolved.opacity,
    ...(resolved.background ? { background: resolved.background } : {}),
    ...(resolved.transparent ? { background: "transparent", border: "none", boxShadow: "none", backdropFilter: "none", WebkitBackdropFilter: "none" } : {}),
  };
  const contentStyle: CSSProperties = {
    ...subtitleVars,
    fontSize: `${effectiveFontSize}px`,
    ...(settings.fontFamily ? { fontFamily: settings.fontFamily } : {}),
  };
  const renderText = (text: string, terms: string[]) => {
    if (!settings.highlightTerms || terms.length === 0) return text;
    return splitByTerms(text, terms).map((part, index) => part.match
      ? <mark key={index} className="rounded bg-accent-soft px-0.5 text-primary">{part.text}</mark>
      : <span key={index}>{part.text}</span>);
  };
  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const items: ContextMenuItem[] = [
      { label: panelOpen ? t("关闭悬浮窗设置") : t("悬浮窗设置"), icon: SettingsIcon, onSelect: () => setPanelOpen((open) => !open) },
      { label: settings.showTranslation ? t("隐藏译文") : t("显示译文"), icon: Languages, onSelect: onToggleShowTranslation },
      { label: settings.showOriginal ? t("隐藏原文") : t("显示原文"), icon: settings.showOriginal ? EyeOff : Eye, onSelect: onToggleShowOriginal },
      { label: settings.locked ? t("解锁位置") : t("锁定位置"), icon: settings.locked ? Unlock : Lock, onSelect: () => onPatchSettings({ locked: !settings.locked }) },
      { separator: true, label: "" },
      { label: state.running ? t("停止翻译") : t("开始翻译"), icon: state.running ? Square : Play, onSelect: state.running ? onStop : onStart },
      { label: t("打开主窗口"), icon: PanelTopOpen, onSelect: onOpenMain },
      { label: t("隐藏悬浮窗"), icon: PanelTopClose, onSelect: onHide },
    ];
    openContextMenu(event, items);
  };
  const visibleLineCount = Math.max(1, maxLines);
  const segmentHeightEm = settings.showTranslation && settings.showOriginal ? 2.85 : 1.65;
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
        className={cn("overlay-surface pointer-events-none absolute inset-0 overflow-hidden rounded-2xl", resolved.contrast === "high" && "overlay-contrast-high")}
        style={surfaceStyle}
      />
      <div
        data-testid="overlay-content"
        className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-2xl text-foreground"
        style={contentStyle}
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
            <span role="status" aria-live="polite" className="pointer-events-none shrink-0 font-medium text-ink/85">{t(meta.label)}</span>
            {state.running ? <LevelBars level={level} /> : null}
            {state.phase === "error" && state.error ? (
              <span title={state.error} className="pointer-events-none truncate text-destructive-text">{state.error}</span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <OverlayIconButton label={t("悬浮窗设置")} tooltip={panelOpen ? t("关闭设置") : t("调整颜色与外观")} pressed={panelOpen} onClick={() => setPanelOpen((open) => !open)}>
              <SettingsIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </OverlayIconButton>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={showTranslationLabel}
                  aria-pressed={settings.showTranslation}
                  onClick={onToggleShowTranslation}
                  className={cn(
                    toggleBtnCls,
                    settings.showTranslation
                      ? "bg-primary/20 text-primary"
                      : "bg-foreground/[0.06] text-ink-muted hover:bg-foreground/[0.12] hover:text-ink",
                  )}
                >
                  <Languages className="h-3 w-3" aria-hidden="true" />
                  {t("译文")}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{showTranslationLabel}</TooltipContent>
            </Tooltip>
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
                  {t("原文")}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{showOriginalLabel}</TooltipContent>
            </Tooltip>
            {state.running ? (
              <OverlayIconButton label={t("停止")} tooltip={t("停止会话")} onClick={onStop}>
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              </OverlayIconButton>
            ) : (
              <OverlayIconButton label={t("开始")} tooltip={t("开始监听")} onClick={onStart}>
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              </OverlayIconButton>
            )}
            <OverlayIconButton label={t("主窗口")} tooltip={t("打开主窗口")} onClick={onOpenMain}>
              <PanelTopOpen className="h-3.5 w-3.5" aria-hidden="true" />
            </OverlayIconButton>
            <OverlayIconButton label={t("隐藏")} tooltip={t("隐藏悬浮窗")} onClick={onHide}>
              <PanelTopClose className="h-3.5 w-3.5" aria-hidden="true" />
            </OverlayIconButton>
          </div>
        </div>
        {lines.length === 0 && interim === null ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <div className="flex items-center gap-2 text-ink-muted">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-foreground/[0.05]">
                <AudioLines className={cn("h-4 w-4", pulse ? "text-primary" : "opacity-70")} aria-hidden="true" />
              </span>
              <span className="overlay-text text-sm font-medium text-ink">{t("等待音频…")}</span>
            </div>
            <p className="overlay-text m-0 text-xs text-ink-muted">{t("开始监听后，识别与翻译结果会实时显示在这里")}</p>
            {!state.running ? (
              <button type="button" aria-label={t("开始监听")} onClick={onStart} className={startPillCls}>
                <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                {t("开始监听")}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="relative flex min-h-0 flex-1 flex-col justify-end pt-10">
            <div
              ref={scrollRef}
              data-testid="overlay-scroll"
              onScroll={handleScroll}
              className="min-h-0 overflow-y-auto px-5 pb-4 pt-2"
              style={{
                maxHeight: `min(100%, calc(${visibleLineCount} * ${segmentHeightEm}em + 24px))`,
                ...(overflowTop ? { maskImage: "linear-gradient(to bottom, transparent 0, black 2em)", WebkitMaskImage: "linear-gradient(to bottom, transparent 0, black 2em)" } : {}),
              }}
            >
              <div className="flex flex-col gap-2">
                <AnimatePresence initial={false}>
                  {lines.map((segment, index) => {
                    const isLatest = index === lines.length - 1;
                    const hasTranslation = settings.showTranslation && segment.translated !== null;
                    // 原文与译文完全相同时（同语种翻译）只显示一行，避免重复。
                    const duplicateOriginal = segment.translated !== null && segment.translated.trim() === segment.original.trim();
                    const speakerChip = settings.speakerLabels && segment.speaker ? (
                      <span data-testid="overlay-speaker" className="inline-flex shrink-0 items-center rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-[10px] font-medium leading-4 text-ink-muted">{segment.speaker}</span>
                    ) : null;
                    const directionChip = settings.directionLabels && segment.detectedLang && segment.targetLang ? (
                      <span data-testid="overlay-direction" className="inline-flex shrink-0 items-center rounded-full border border-foreground/[0.15] px-1.5 py-0.5 font-mono text-[9.5px] font-medium uppercase leading-4 text-ink-muted">{segment.detectedLang.toUpperCase()} → {segment.targetLang.toUpperCase()}</span>
                    ) : null;
                    return (
                      <motion.div
                        key={segment.id}
                        data-testid={`overlay-line-${segment.id}`}
                        initial={enter}
                        animate={{ opacity: isLatest ? 1 : 0.6, y: 0 }}
                        transition={transition}
                        className={cn("flex shrink-0 flex-col gap-0.5", isLatest ? "opacity-100" : "opacity-60")}
                      >
                        {speakerChip || (hasTranslation && directionChip) ? (
                          <div className="flex flex-wrap items-center gap-1.5">{speakerChip}{hasTranslation ? directionChip : null}</div>
                        ) : null}
                        {hasTranslation ? (
                          <>
                            <p
                              className={cn("overlay-text m-0 whitespace-pre-wrap break-words leading-snug tracking-[-0.01em]", isLatest ? "font-semibold" : "font-medium")}
                              style={{ fontSize: "1em", textShadow: primaryShadow }}
                            >
                              {renderText(segment.translated!, targetTerms)}
                            </p>
                            {segment.translatedSecondary ? (
                              <p
                                data-testid="overlay-secondary"
                                className={cn("overlay-text m-0 whitespace-pre-wrap break-words leading-snug tracking-[-0.01em]", isLatest ? "font-medium" : "font-normal")}
                                style={{ fontSize: "0.86em", textShadow: secondaryShadow }}
                              >
                                {renderText(segment.translatedSecondary, targetTerms)}
                              </p>
                            ) : null}
                          </>
                        ) : settings.showTranslation && segment.translated === null ? (
                          <div className="flex items-center gap-1.5">
                            <Badge variant="destructive" className="gap-1 px-2 py-0.5 text-[11px]">
                              <TriangleAlert className="h-3 w-3" aria-hidden="true" />
                              {t("翻译失败")}
                            </Badge>
                          </div>
                        ) : null}
                        {!settings.showTranslation || segment.translated === null || (settings.showOriginal && !duplicateOriginal) ? (
                          <p
                            className={cn(originalCls, !settings.showTranslation && "font-medium text-ink", !settings.showTranslation && isLatest && "font-semibold")}
                            style={{ fontSize: settings.showTranslation ? "0.78em" : "1em", textShadow: settings.showTranslation ? secondaryShadow : primaryShadow }}
                          >
                            {renderText(segment.original, sourceTerms)}
                          </p>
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
                      {settings.showTranslation ? <p className={interimCls} style={{ fontSize: "0.86em", textShadow: secondaryShadow }}>{t("翻译中…")}</p> : null}
                      <p className={originalCls} style={{ fontSize: "0.78em", textShadow: secondaryShadow }}>{interim.original}</p>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            </div>
            {!stickToBottom && lines.length > 0 ? (
              <button
                type="button"
                onClick={jumpToLatest}
                className="absolute bottom-2 right-4 z-20 inline-flex items-center gap-1 rounded-full border border-foreground/15 bg-[var(--overlay-bg)] px-2.5 py-1 text-[11px] font-medium text-ink shadow-panel transition-colors hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ArrowDown className="h-3 w-3" aria-hidden="true" />
                {t("回到最新")}
              </button>
            ) : null}
          </div>
        )}
        {settings.clickThrough ? (
          <div
            data-testid="overlay-click-through-badge"
            role="img"
            aria-label={t(CLICK_THROUGH_HINT)}
            title={t(CLICK_THROUGH_HINT)}
            className={cn(
              "pointer-events-none absolute right-3 top-3 z-30 inline-flex items-center gap-1.5 rounded-full border border-warning/40 bg-[var(--overlay-bg)] px-2 py-1 text-[11px] font-medium text-warning-text",
              resolved.contrast === "high" && "overlay-contrast-high",
            )}
          >
            <PointerOff className="h-3 w-3" aria-hidden="true" />
            {t("点击穿透")}
          </div>
        ) : null}
      </div>
      {panelOpen ? <OverlaySettingsPanel settings={settings} theme={theme} onPatch={onPatchSettings} onClose={() => setPanelOpen(false)} /> : null}
      <ContextMenu state={contextMenuState} onClose={closeContextMenu} />
    </div>
  );
}
