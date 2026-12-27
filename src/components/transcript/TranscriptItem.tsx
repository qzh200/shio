import type { CSSProperties, ReactNode } from "react";
import { Copy, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { formatClock } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { SubtitleSegment } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
export interface TranscriptItemProps {
  segment: SubtitleSegment; highlight?: boolean; onCopy?: () => void; showLang?: boolean; onRetry?: () => void; retrying?: boolean; highlightQuery?: string;
  measureRef?: (element: HTMLDivElement | null) => void; virtualIndex?: number; style?: CSSProperties; virtualized?: boolean;
  /** 全局关闭翻译时隐藏逐条「未翻译」标记，避免每行重复提示。 */
  hideSkippedBadge?: boolean;
}
function Highlighted({ text, query }: { text: string; query?: string }) {
  const needle = query?.trim();
  if (!needle) return <>{text}</>;
  const lower = text.toLowerCase(), lowerNeedle = needle.toLowerCase(), parts: ReactNode[] = [];
  let cursor = 0, match = lower.indexOf(lowerNeedle, cursor);
  if (match < 0) return <>{text}</>;
  while (match >= 0) {
    if (match > cursor) parts.push(text.slice(cursor, match));
    parts.push(<mark key={match} className="rounded bg-warning/25 px-0.5 text-ink">{text.slice(match, match + needle.length)}</mark>);
    cursor = match + needle.length; match = lower.indexOf(lowerNeedle, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}
export function TranscriptItem({ segment, highlight = false, onCopy, onRetry, retrying = false, showLang = true, highlightQuery, measureRef, virtualIndex, style, virtualized = false, hideSkippedBadge = false }: TranscriptItemProps) {
  const { t } = useI18n();
  const skipped = segment.translated === null && segment.translationSkipped, failed = segment.translated === null && !skipped;
  const showSkippedBadge = skipped && !hideSkippedBadge;
  const extraTranslations = segment.translatedExtra.filter((text) => text.trim().length > 0);
  const hasMeta = failed || showSkippedBadge || segment.edited || extraTranslations.length > 0;
  const slowLatency = segment.latencyMs > 1500;
  const slowSeconds = `${(segment.latencyMs / 1000).toFixed(1)} s`;
  const slowLatencyLabel = t("识别延迟较高，耗时 {seconds}", { seconds: slowSeconds });
  return (
    <div ref={measureRef} data-segment-id={segment.id} data-index={virtualIndex} data-highlighted={highlight ? "true" : undefined} style={style} className={cn("group relative grid grid-cols-[54px_minmax(0,1fr)] gap-4 px-5 py-4 transition-colors sm:grid-cols-[62px_minmax(0,1fr)]", !virtualized && "virtual-row", failed ? "bg-destructive/[0.05]" : "hover:bg-[color-mix(in_srgb,var(--surface-2)_50%,transparent)]", highlight && "border-l-2 border-l-primary bg-accent-soft/60 hover:bg-accent-soft/60", onCopy && "pr-12")}>
      {onCopy ? <Button variant="ghost" size="icon-sm" aria-label={t("复制字幕")} onClick={onCopy} className="absolute right-3 top-3 text-ink-faint opacity-100 transition-opacity duration-150 hover:text-ink md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 md:focus-visible:opacity-100"><Copy aria-hidden="true" /></Button> : null}
      <div className="flex flex-col items-start gap-1 pt-0.5 font-mono text-[11.5px] leading-4 tabular-nums text-ink-muted">
        <span>{formatClock(segment.tsMs)}</span>
        {slowLatency ? <span data-testid="transcript-slow-latency" role="img" aria-label={slowLatencyLabel} title={slowLatencyLabel} className="inline-flex w-fit items-center gap-0.5 rounded-md bg-warning/12 px-1 py-0.5 text-[10.5px] leading-4 text-warning-text"><TriangleAlert className="h-3 w-3 shrink-0" aria-hidden="true" /><span>{slowSeconds}</span></span> : null}
        {showLang && segment.detectedLang ? <span data-testid="transcript-lang" className="w-fit rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px] leading-4 text-ink-muted">{segment.detectedLang.toUpperCase()}</span> : null}
      </div>
      <div className="min-w-0 space-y-1.5">
        {hasMeta ? <div className="flex flex-wrap items-center gap-2">
          {segment.edited ? <span data-testid="transcript-edited" className="rounded-md border border-primary/30 bg-accent-soft px-1.5 py-0.5 text-[10px] leading-4 text-primary-text">{t("已人工编辑")}</span> : null}
          {showSkippedBadge ? <Badge variant="outline">{t("未翻译")}</Badge> : null}
          {failed ? <Badge variant="destructive"><TriangleAlert className="h-3 w-3" aria-hidden="true" />{t("翻译失败")}</Badge> : null}
          {failed && onRetry ? <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying} aria-busy={retrying ? true : undefined} className="h-6 gap-1 px-2 text-[11px]">{retrying ? <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-3 w-3" aria-hidden="true" />}{t("重试翻译")}</Button> : null}
        </div> : null}
        {skipped || failed ? null : <p className="text-[15px] font-medium leading-relaxed tracking-[-0.01em] text-ink"><Highlighted text={segment.translated ?? ""} query={highlightQuery} /></p>}
        {!failed && segment.translatedSecondary ? <p data-testid="transcript-translated-secondary" className="text-[13px] leading-relaxed text-ink-muted"><Highlighted text={segment.translatedSecondary} query={highlightQuery} /></p> : null}
        {!failed ? extraTranslations.map((text, index) => <p key={index} data-testid="transcript-translated-extra" className="text-[13px] leading-relaxed text-ink-muted"><Highlighted text={text} query={highlightQuery} /></p>) : null}
        <p className={cn("leading-relaxed", skipped ? "text-[15px] font-medium tracking-[-0.01em] text-ink" : failed ? "text-[12.5px] text-ink/80" : "text-[12.5px] text-ink-muted")}><Highlighted text={segment.original} query={highlightQuery} /></p>
      </div>
    </div>
  );
}
