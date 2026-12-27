import { useCallback, useRef, useState } from "react";
import { LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { useI18n, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
/** `t("下载模型失败：{error}", { error })` 形式。 */
export const errorText = (t: Translate, key: string, error: unknown) => t(key, { error: toErrorMessage(error) });
/** `t("{prefix}：{error}", { prefix: t(prefix), error })` 形式。 */
const prefixError = (t: Translate, prefix: string, error: unknown) => t("{prefix}：{error}", { prefix: t(prefix), error: typeof error === "string" ? error : toErrorMessage(error) });
export const toastPrefixError = (t: Translate, prefix: string, error: unknown) => toast.error(prefixError(t, prefix, error));
export const LoadingLine = ({ label, small, className }: { label: string; small?: boolean; className?: string }) => <p className={cn(small ? "flex items-center gap-1.5 text-[11.5px] text-ink-faint" : "flex items-center gap-2 text-[13px] text-ink-muted", className)}><LoaderCircle className={cn("animate-spin", small ? "h-3 w-3" : "h-4 w-4")} aria-hidden="true" />{label}</p>;
export function RetryError({ label, error, busy, onRetry }: { label: string; error: unknown; busy: boolean; onRetry: () => void }) {
  const { t } = useI18n();
  return <div className="flex flex-wrap items-center gap-2 text-[13px] text-destructive-text"><TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" /><span>{prefixError(t, label, error)}</span><Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void onRetry()} disabled={busy}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>;
}
export function QueryError({ label, error, busy, onRetry, className, compact }: { label: string; error: unknown; busy: boolean; onRetry: () => void; className?: string; compact?: boolean }) {
  const { t } = useI18n();
  return <div role="alert" className={cn("flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5", compact ? "py-2.5 text-xs" : "py-3 text-[13px]", className)}><span className="flex items-center gap-2 text-destructive-text"><TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />{errorText(t, label, error)}</span><Button size="sm" variant="outline" className={compact ? "h-6 px-2 text-[11px]" : undefined} onClick={() => void onRetry()} disabled={busy} aria-busy={busy}><RefreshCw className={cn(compact && "h-3 w-3", busy && "animate-spin")} aria-hidden="true" />{t("重试")}</Button></div>;
}
export interface RequestOptions { prefix?: string; fixed?: string; toast?: boolean; rawError?: boolean }
/** 单次异步操作：维护 busy 与错误状态，按前缀或固定文案提示失败。 */
export function useRequest() {
  const { t } = useI18n(), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), busyRef = useRef(false);
  const run = useCallback(async (task: () => Promise<void>, opts?: RequestOptions) => {
    if (busyRef.current) return; busyRef.current = true; setBusy(true); setError(null);
    try { await task(); } catch (caught) { const message = opts?.fixed ? errorText(t, opts.fixed, caught) : opts?.prefix ? prefixError(t, opts.prefix, caught) : toErrorMessage(caught); setError(opts?.rawError ? toErrorMessage(caught) : message); if (opts?.toast !== false && (opts?.prefix || opts?.fixed)) toast.error(message); } finally { busyRef.current = false; setBusy(false); }
  }, [t]); return { busy, error, setError, run };
}
