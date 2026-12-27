import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, type UIEvent } from "react";
import { AnimatePresence, motion, useReducedMotion, type Transition } from "framer-motion";
import { ArrowDown, AudioLines, Eye, EyeOff, GripHorizontal, Languages, Lock, Minus, PanelTopClose, PanelTopOpen, Pause, Pin, PinOff, Play, Plus, PointerOff, Settings as SettingsIcon, ShieldOff, Square, TriangleAlert, Unlock, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/layout/ContextMenu";
import { useI18n } from "@/lib/i18n";
import { PHASE_META } from "@/lib/pipeline-status";
import { cn } from "@/lib/utils";
import type { ResolvedTheme } from "@/lib/theme";
import type { InterimSubtitle, OverlaySettings, OverlaySnap, PipelineState, SubtitleSegment } from "@/types";
import { OverlaySettingsPanel } from "./OverlaySettingsPanel";
import { parseGlossary, splitByTerms } from "./glossary";
import { backdropBlurFilter, resolveOverlayStyle, resolveOverlayTextEffects, textDirection } from "./overlayStyle";
const CLICK_THROUGH_HINT = "点击穿透已开启，可在主窗口或托盘关闭";
const IDLE_FADE_MS = 15_000;
const iconBtnCls =
  "relative inline-flex h-6 w-6 items-center justify-center rounded-full bg-foreground/[0.06] text-ink-muted transition-[background-color,color,transform] duration-150 after:absolute after:-inset-1 after:content-[''] hover:bg-foreground/[0.12] hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-transparent disabled:pointer-events-none disabled:opacity-35";
const toggleBtnCls =
  "relative inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-[background-color,color,transform] duration-150 after:absolute after:-inset-1 after:content-[''] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-transparent";
const topBarCls =
  "absolute inset-x-0 top-0 z-20 flex h-10 select-none items-center gap-2 px-3.5 text-[11px] text-ink-muted";
const startPillCls =
  "mt-1 inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const originalCls = "overlay-text m-0 whitespace-pre-wrap break-words font-normal text-ink-muted";
const interimCls = "overlay-text m-0 font-medium tracking-[-0.01em] text-ink-muted motion-safe:animate-pulse";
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
function OverlayIconButton({ label, tooltip, onClick, pressed, disabled, children }: { label: string; tooltip: string; onClick: () => void; pressed?: boolean; disabled?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick} className={cn(iconBtnCls, pressed && "bg-primary/20 text-primary hover:bg-primary/25 hover:text-primary")}>{children}</button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tooltip}</TooltipContent>
    </Tooltip>
  );
}
interface OverlayCardProps {
  settings: OverlaySettings; glossary?: string; lines: SubtitleSegment[]; interim: InterimSubtitle | null; state: PipelineState; level: number; theme: ResolvedTheme;
  privacyMode?: boolean; pinned?: SubtitleSegment | null; secondary?: boolean;
  onStart: () => void; onStop: () => void; onHide: () => void; onOpenMain: () => void; onToggleShowOriginal: () => void; onToggleShowTranslation: () => void;
  onPatchSettings: (patch: Partial<OverlaySettings>) => void;
  onPin?: (segmentId: number | null) => void;
  onSnap?: (slot: OverlaySnap) => void;
  onCycleTargetLanguage?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onAdjustFontSize?: (delta: number) => void;
}
export function OverlayCard({
  settings, glossary = "", lines, interim, state, level, theme, privacyMode = false, pinned = null, secondary = false,
  onStart, onStop, onHide, onOpenMain, onToggleShowOriginal, onToggleShowTranslation, onPatchSettings, onPin, onSnap,
  onCycleTargetLanguage, onPause, onResume, onAdjustFontSize,
}: OverlayCardProps) {
  const { t } = useI18n();
  const reducedMotion = useReducedMotion() ?? false;
  const meta = PHASE_META[state.phase];
  const pulse = state.running && state.phase !== "idle" && state.phase !== "error" && state.phase !== "paused";
  const dragAttr = settings.locked ? {} : { "data-tauri-drag-region": "" };
  const maxLines = Math.max(0, Math.floor(settings.maxLines));
  const resolved = resolveOverlayStyle(settings, theme);
  const effects = resolveOverlayTextEffects(settings, resolved.darkSurface);
  const blur = backdropBlurFilter(settings, resolved.transparent);
  const effectiveFontSize = settings.autoFont
    ? Math.min(48, Math.max(14, settings.height / (Math.max(1, maxLines) * 1.7)))
    : settings.fontSize;
  const enter = reducedMotion ? false : { opacity: 0, y: 6 };
  const transition: Transition = reducedMotion ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] };
  const [idle, setIdle] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [stickToBottom, setStickToBottom] = useState(true);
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
    if (!stickToBottom) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, interim, stickToBottom]);
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    setStickToBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 16);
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
    ...(blur ? { backdropFilter: blur, WebkitBackdropFilter: blur } : {}),
    ...(resolved.transparent ? { background: "transparent", border: "none", boxShadow: "none", backdropFilter: "none", WebkitBackdropFilter: "none" } : {}),
  };
  const contentStyle: CSSProperties = {
    ...subtitleVars,
    fontSize: `${effectiveFontSize}px`,
    lineHeight: effects.lineHeight,
    ...(settings.fontFamily ? { fontFamily: settings.fontFamily } : {}),
  };
  const textEffectStyle = (fontSize: string | number): CSSProperties => ({
    fontSize,
    lineHeight: effects.lineHeight,
    textShadow: effects.textShadow,
    ...(effects.textStroke ? { WebkitTextStroke: effects.textStroke } : {}),
  });
  const renderText = (text: string, terms: string[]) => {
    if (!settings.highlightTerms || terms.length === 0) return text;
    return splitByTerms(text, terms).map((part, index) => part.match
      ? <mark key={index} className="rounded bg-accent-soft px-0.5 text-primary">{part.text}</mark>
      : <span key={index}>{part.text}</span>);
  };
  const privacyBadge = privacyMode ? (
    <span
      data-testid="overlay-privacy-badge"
      title={t("隐私模式：不保存历史与音频")}
      className="pointer-events-none inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium leading-4 text-warning-text"
    >
      <ShieldOff className="h-2.5 w-2.5" aria-hidden="true" />
      {t("隐私模式")}
    </span>
  ) : null;
  if (secondary) {
    return (
      <div data-testid="overlay-frame" data-secondary="true" className="relative h-full w-full" onContextMenu={(event) => event.preventDefault()}>
        <div
          data-testid="overlay-card"
          aria-hidden="true"
          className={cn("overlay-surface pointer-events-none absolute inset-0 overflow-hidden rounded-2xl", resolved.contrast === "high" && "overlay-contrast-high")}
          style={surfaceStyle}
        />
        <div data-testid="overlay-content" className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-2xl text-foreground" style={contentStyle}>
          <div
            data-testid="overlay-top-bar"
            {...dragAttr}
            className={cn("flex h-6 shrink-0 select-none items-center justify-center gap-2 px-3", settings.locked ? "cursor-default" : "cursor-grab active:cursor-grabbing")}
          >
            <GripHorizontal className="h-3 w-3 opacity-40" aria-hidden="true" />
            {privacyBadge}
          </div>
          {lines.length === 0 && interim === null ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-4 text-center">
              <span className="overlay-text text-sm text-ink-muted">{t("等待译文…")}</span>
            </div>
          ) : (
            <div ref={scrollRef} data-testid="overlay-scroll" onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-1">
              <div className="flex flex-col gap-1.5">
                {lines.map((segment, index) => {
                  const isLatest = index === lines.length - 1;
                  const dimmed = settings.highlightCurrent && !isLatest;
                  const failed = segment.translated === null && !segment.translationSkipped;
                  return (
                    <motion.p
                      key={segment.id}
                      data-testid={`overlay-line-${segment.id}`}
                      initial={enter}
                      animate={{ opacity: dimmed ? 0.55 : 1, y: 0 }}
                      transition={transition}
                      dir={textDirection(segment.targetLang, settings.autoDirection)}
                      className={cn("overlay-text m-0 whitespace-pre-wrap break-words", dimmed ? "opacity-55" : "opacity-100", isLatest && settings.highlightCurrent ? "font-semibold" : "font-medium", failed && "text-ink-muted")}
                      style={textEffectStyle("1em")}
                    >
                      {segment.translated ?? (failed ? t("翻译失败") : "")}
                    </motion.p>
                  );
                })}
                {interim ? (
                  <motion.p
                    key={`interim-${interim.sessionId}-${interim.interimId}`}
                    data-testid="overlay-interim"
                    initial={enter}
                    animate={{ opacity: 0.9, y: 0 }}
                    transition={transition}
                    dir={textDirection(interim.targetLang, settings.autoDirection)}
                    className={interimCls}
                    style={textEffectStyle("1em")}
                  >
                    {interim.translated && interim.translated.trim().length > 0 ? interim.translated : t("翻译中…")}
                  </motion.p>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }
  const showTranslationLabel = settings.showTranslation ? t("隐藏译文") : t("显示译文");
  const showOriginalLabel = settings.showOriginal ? t("隐藏原文") : t("显示原文");
  const latestLine = lines.length > 0 ? lines[lines.length - 1] : null;
  const pinLabel = pinned ? t("取消固定") : t("固定当前字幕");
  const canPin = pinned !== null || latestLine !== null;
  const togglePin = () => {
    if (pinned) onPin?.(null);
    else if (latestLine) onPin?.(latestLine.id);
  };
  const paused = state.phase === "paused";
  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const items: ContextMenuItem[] = [
      { label: panelOpen ? t("关闭悬浮窗设置") : t("悬浮窗设置"), icon: SettingsIcon, onSelect: () => setPanelOpen((open) => !open) },
      { label: pinLabel, icon: pinned ? PinOff : Pin, onSelect: togglePin },
      { label: settings.showTranslation ? t("隐藏译文") : t("显示译文"), icon: Languages, onSelect: onToggleShowTranslation },
      { label: settings.showOriginal ? t("隐藏原文") : t("显示原文"), icon: settings.showOriginal ? EyeOff : Eye, onSelect: onToggleShowOriginal },
      { label: t("切换目标语言"), icon: Languages, onSelect: onCycleTargetLanguage },
      { label: t("字号增大"), icon: Plus, disabled: settings.autoFont, onSelect: () => onAdjustFontSize?.(1) },
      { label: t("字号减小"), icon: Minus, disabled: settings.autoFont, onSelect: () => onAdjustFontSize?.(-1) },
      { label: settings.locked ? t("解锁位置") : t("锁定位置"), icon: settings.locked ? Unlock : Lock, onSelect: () => onPatchSettings({ locked: !settings.locked }) },
      { separator: true, label: "" },
      ...(state.running ? [{ label: paused ? t("继续") : t("暂停"), icon: paused ? Play : Pause, onSelect: paused ? onResume : onPause }] : []),
      { label: state.running ? t("停止翻译") : t("开始翻译"), icon: state.running ? Square : Play, onSelect: state.running ? onStop : onStart },
      { label: t("打开主窗口"), icon: PanelTopOpen, onSelect: onOpenMain },
      { label: t("隐藏悬浮窗"), icon: PanelTopClose, onSelect: onHide },
    ];
    openContextMenu(event, items);
  };
  const visibleLineCount = Math.max(1, maxLines);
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
            {privacyBadge}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <OverlayIconButton label={pinLabel} tooltip={pinLabel} pressed={pinned !== null} disabled={!canPin} onClick={togglePin}>
              {pinned ? <PinOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Pin className="h-3.5 w-3.5" aria-hidden="true" />}
            </OverlayIconButton>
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
              paused ? (
                <OverlayIconButton label={t("继续")} tooltip={t("继续会话")} onClick={() => onResume?.()} disabled={!onResume}>
                  <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                </OverlayIconButton>
              ) : (
                <OverlayIconButton label={t("暂停")} tooltip={t("暂停会话")} onClick={() => onPause?.()} disabled={!onPause}>
                  <Pause className="h-3 w-3 fill-current" aria-hidden="true" />
                </OverlayIconButton>
              )
            ) : null}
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
        {lines.length === 0 && interim === null && !pinned ? (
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
            {pinned ? (
              <div
                data-testid="overlay-pin-bar"
                className="relative z-10 mx-4 mb-1.5 flex shrink-0 items-start gap-2 rounded-lg border border-primary/30 bg-[var(--surface-2)] px-2.5 py-1.5"
              >
                <Pin className="mt-0.5 h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  {pinned.translated ? (
                    <p
                      dir={textDirection(pinned.targetLang, settings.autoDirection)}
                      className="overlay-text m-0 whitespace-pre-wrap break-words font-medium text-ink"
                      style={textEffectStyle("0.82em")}
                    >
                      {pinned.translated}
                    </p>
                  ) : null}
                  <p
                    dir={textDirection(pinned.detectedLang, settings.autoDirection)}
                    className="overlay-text m-0 whitespace-pre-wrap break-words text-ink-muted"
                    style={textEffectStyle("0.72em")}
                  >
                    {pinned.original}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={t("取消固定")}
                  onClick={() => onPin?.(null)}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-[var(--surface-3)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ) : null}
            <div
              ref={scrollRef}
              data-testid="overlay-scroll"
              onScroll={handleScroll}
              className="min-h-0 overflow-y-auto px-5 pb-4 pt-2"
              style={{ maxHeight: `min(100%, ${(visibleLineCount * effects.lineHeight + 0.35).toFixed(2)}em)` }}
            >
              <div className="flex flex-col gap-2">
                <AnimatePresence initial={false}>
                  {lines.map((segment, index) => {
                    const isLatest = index === lines.length - 1;
                    const dimmed = settings.highlightCurrent && !isLatest;
                    const hasTranslation = settings.showTranslation && segment.translated !== null;
                    const failed = settings.showTranslation && segment.translated === null && !segment.translationSkipped;
                    const showOriginalLine = !settings.showTranslation || settings.showOriginal || segment.translated === null;
                    const sideBySide = settings.layout === "side-by-side" && settings.showTranslation && settings.showOriginal && segment.translated !== null;
                    const speakerChip = settings.speakerLabels && segment.speaker ? (
                      <span data-testid="overlay-speaker" className="inline-flex shrink-0 items-center rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-[10px] font-medium leading-4 text-ink-muted">{segment.speaker}</span>
                    ) : null;
                    const directionChip = settings.directionLabels && segment.detectedLang && segment.targetLang ? (
                      <span data-testid="overlay-direction" className="inline-flex shrink-0 items-center rounded-full border border-foreground/[0.15] px-1.5 py-0.5 font-mono text-[9.5px] font-medium uppercase leading-4 text-ink-muted">{segment.detectedLang.toUpperCase()} → {segment.targetLang.toUpperCase()}</span>
                    ) : null;
                    const translatedBlock = hasTranslation ? (
                      <>
                        <p
                          className={cn("overlay-text m-0 whitespace-pre-wrap break-words tracking-[-0.01em]", isLatest && settings.highlightCurrent ? "font-semibold" : "font-medium")}
                          style={textEffectStyle("1em")}
                          dir={textDirection(segment.targetLang, settings.autoDirection)}
                        >
                          {renderText(segment.translated!, targetTerms)}
                        </p>
                        {segment.translatedSecondary ? (
                          <p
                            data-testid="overlay-secondary"
                            className="overlay-text m-0 whitespace-pre-wrap break-words font-normal tracking-[-0.01em]"
                            style={textEffectStyle("0.86em")}
                            dir="auto"
                          >
                            {renderText(segment.translatedSecondary, targetTerms)}
                          </p>
                        ) : null}
                        {segment.translatedExtra.map((text, extraIndex) => (
                          <p
                            key={extraIndex}
                            data-testid="overlay-extra"
                            className="overlay-text m-0 whitespace-pre-wrap break-words font-normal tracking-[-0.01em]"
                            style={textEffectStyle("0.78em")}
                            dir="auto"
                          >
                            {renderText(text, targetTerms)}
                          </p>
                        ))}
                      </>
                    ) : failed ? (
                      <div className="flex items-center gap-1.5">
                        <Badge variant="destructive" className="gap-1 px-2 py-0.5 text-[11px]">
                          <TriangleAlert className="h-3 w-3" aria-hidden="true" />
                          {t("翻译失败")}
                        </Badge>
                      </div>
                    ) : null;
                    const originalBlock = showOriginalLine ? (
                      <p
                        className={cn(originalCls, !settings.showTranslation && "font-medium text-ink", !settings.showTranslation && isLatest && settings.highlightCurrent && "font-semibold")}
                        style={textEffectStyle(settings.showTranslation ? "0.78em" : "1em")}
                        dir={textDirection(segment.detectedLang, settings.autoDirection)}
                      >
                        {renderText(segment.original, sourceTerms)}
                      </p>
                    ) : null;
                    return (
                      <motion.div
                        key={segment.id}
                        data-testid={`overlay-line-${segment.id}`}
                        initial={enter}
                        animate={{ opacity: dimmed ? 0.6 : 1, y: 0 }}
                        transition={transition}
                        className={cn("flex shrink-0 flex-col gap-0.5", dimmed ? "opacity-60" : "opacity-100", sideBySide && "grid grid-cols-2 items-start gap-x-4 gap-y-0.5")}
                      >
                        {speakerChip || (hasTranslation && directionChip) ? (
                          <div className={cn("flex flex-wrap items-center gap-1.5", sideBySide && "col-span-2")}>{speakerChip}{hasTranslation ? directionChip : null}</div>
                        ) : null}
                        {sideBySide ? (
                          <>
                            {originalBlock}
                            <div className="flex min-w-0 flex-col gap-0.5">{translatedBlock}</div>
                          </>
                        ) : (
                          <>
                            {translatedBlock}
                            {originalBlock}
                          </>
                        )}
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
                      {settings.showTranslation ? (
                        <p
                          className={interimCls}
                          style={textEffectStyle("0.86em")}
                          dir={textDirection(interim.targetLang, settings.autoDirection)}
                        >
                          {interim.translated && interim.translated.trim().length > 0 ? interim.translated : t("翻译中…")}
                        </p>
                      ) : null}
                      {!settings.showTranslation || settings.showOriginal ? (
                        <p className={originalCls} style={textEffectStyle("0.78em")} dir={textDirection(interim.detectedLang, settings.autoDirection)}>{interim.original}</p>
                      ) : null}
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
      {panelOpen ? <OverlaySettingsPanel settings={settings} theme={theme} onPatch={onPatchSettings} onSnap={onSnap} onClose={() => setPanelOpen(false)} /> : null}
      <ContextMenu state={contextMenuState} onClose={closeContextMenu} />
    </div>
  );
}
