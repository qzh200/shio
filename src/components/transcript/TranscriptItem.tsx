import type { CSSProperties, ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Copy, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { formatClock } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { speakerPalette } from "@/lib/speakers";
import { cn } from "@/lib/utils";
import type { SubtitleSegment } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
export interface TranscriptItemProps {
  segment: SubtitleSegment; highlight?: boolean; onCopy?: () => void; showLang?: boolean; onRetry?: () => void; retrying?: boolean;
  /** 字幕流内搜索关键词：在原文、译文与额外译文里高亮命中片段。 */
  highlightQuery?: string;
  /** 虚拟列表接入：行元素挂载测量回调、序号与绝对定位样式。 */
  measureRef?: (element: HTMLLIElement | null) => void; virtualIndex?: number; style?: CSSProperties; virtualized?: boolean;
}
function Highlighted({ text, query }: { text: string; query?: string }) {
  const needle = query?.trim();
  if (!needle) return <>{text}</>;
  const lower = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let match = lower.indexOf(lowerNeedle, cursor);
  if (match < 0) return <>{text}</>;
  while (match >= 0) {
    if (match > cursor) parts.push(text.slice(cursor, match));
    parts.push(<mark key={match} className="rounded bg-warning/25 px-0.5 text-ink">{text.slice(match, match + needle.length)}</mark>);
    cursor = match + needle.length;
    match = lower.indexOf(lowerNeedle, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}
export function TranscriptItem({ segment, highlight = false, onCopy, onRetry, retrying = false, showLang = true, highlightQuery, measureRef, virtualIndex, style, virtualized = false }: TranscriptItemProps) {
  const { t } = useI18n();
  const speakerStyle = segment.speaker ? speakerPalette(segment.speaker) : null;
  const reducedMotion = useReducedMotion() ?? false;
  const skipped = segment.translated === null && segment.translationSkipped;
  const failed = segment.translated === null && !skipped;
  const showDirection = Boolean(segment.detectedLang && segment.targetLang && segment.detectedLang.toLowerCase() !== segment.targetLang.toLowerCase());
  const hasBreakdown = segment.asrMs > 0 || segment.translateMs > 0;
  const extraTranslations = segment.translatedExtra.filter((text) => text.trim().length > 0);
  const hasMeta = (showLang && segment.detectedLang) || segment.speaker || showDirection || failed || skipped || segment.edited || hasBreakdown || extraTranslations.length > 0;
  return <motion.li ref={measureRef} data-segment-id={segment.id} data-index={virtualIndex} data-highlighted={highlight ? "true" : undefined} style={style}
      initial={reducedMotion ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className={cn(
        "group relative grid grid-cols-[54px_minmax(0,1fr)] gap-4 px-5 py-4 transition-colors sm:grid-cols-[62px_minmax(0,1fr)]",
        !virtualized && "virtual-row",
        failed ? "bg-destructive/[0.05]" : "hover:bg-[color-mix(in_srgb,var(--surface-2)_50%,transparent)]",
        highlight && "border-l-2 border-l-primary bg-accent-soft/60 hover:bg-accent-soft/60", onCopy && "pr-12",
      )}>
      {onCopy ? <Button variant="ghost" size="icon-sm" aria-label={t("复制字幕")} onClick={onCopy} className="absolute right-3 top-3 text-ink-faint opacity-100 transition-opacity duration-150 hover:text-ink md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 md:focus-visible:opacity-100"><Copy aria-hidden="true" /></Button> : null}
      <div className="flex flex-col gap-1 pt-0.5 font-mono text-[11px] leading-4 tabular-nums text-ink-faint">
        <span>{formatClock(segment.tsMs)}</span>
        <span className={cn("w-fit rounded-md px-1 py-0.5 text-[10.5px]", segment.latencyMs > 1500 ? "bg-warning/12 text-warning-text" : "bg-[var(--surface-2)] text-ink-faint")}>{segment.latencyMs} ms</span>
        {hasBreakdown ? <span data-testid="transcript-latency-breakdown" className="text-[10px] leading-3 text-ink-faint">{t("识别 {asr} · 翻译 {translate}", { asr: `${segment.asrMs} ms`, translate: `${segment.translateMs} ms` })}</span> : null}
      </div>
      <div className="min-w-0 space-y-1.5">
        {hasMeta ? (
          <div className="flex flex-wrap items-center gap-2">
            {segment.speaker && speakerStyle ? <span data-testid="transcript-speaker" style={{ color: speakerStyle.color, backgroundColor: speakerStyle.background, borderColor: speakerStyle.border }} className="rounded-full border px-2 py-0.5 text-[10.5px] leading-4 font-medium">{segment.speaker}</span> : null}
            {showLang && segment.detectedLang ? <span className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] leading-4 text-ink-muted">{segment.detectedLang.toUpperCase()}</span> : null}
            {showDirection ? <span data-testid="transcript-direction" className="rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] leading-4 text-ink-muted">{segment.detectedLang!.toUpperCase()} → {segment.targetLang!.toUpperCase()}</span> : null}
            {segment.edited ? <span data-testid="transcript-edited" className="rounded-md border border-primary/30 bg-accent-soft px-1.5 py-0.5 text-[10px] leading-4 text-primary-text">{t("已人工编辑")}</span> : null}
            {skipped ? <Badge variant="outline">{t("未翻译")}</Badge> : null}
            {failed ? <Badge variant="destructive"><TriangleAlert className="h-3 w-3" aria-hidden="true" />{t("翻译失败")}</Badge> : null}
            {failed && onRetry ? (
              <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying} aria-busy={retrying ? true : undefined} className="h-6 gap-1 px-2 text-[11px]">
                {retrying ? <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-3 w-3" aria-hidden="true" />}{t("重试翻译")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {failed ? <p className="text-[13px] leading-relaxed text-destructive-text">{t("翻译未完成，已保留识别原文。")}</p> : skipped ? null : <p className="text-[15px] font-medium leading-relaxed tracking-[-0.01em] text-ink"><Highlighted text={segment.translated ?? ""} query={highlightQuery} /></p>}
        {!failed && segment.translatedSecondary ? <p data-testid="transcript-translated-secondary" className="text-[13px] leading-relaxed text-ink-muted"><Highlighted text={segment.translatedSecondary} query={highlightQuery} /></p> : null}
        {!failed ? extraTranslations.map((text, index) => <p key={index} data-testid="transcript-translated-extra" className="text-[13px] leading-relaxed text-ink-muted"><Highlighted text={text} query={highlightQuery} /></p>) : null}
        <p className={cn("text-[12.5px] leading-relaxed", failed ? "text-ink/80" : "text-ink-muted")}><Highlighted text={segment.original} query={highlightQuery} /></p>
      </div>
  </motion.li>;
}
