import type { QueryClient } from "@tanstack/react-query"; import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import type { Translate } from "@/lib/i18n";
import type { ExportFormat, ExportVariant } from "@/types";

export const EXPORT_FORMAT_OPTIONS: ReadonlyArray<{ value: ExportFormat; label: string; hint: string }> = [
  { value: "md", label: "Markdown (.md)", hint: "保留标题、语言与逐行字幕" },
  { value: "srt", label: "SRT 字幕 (.srt)", hint: "通用播放器字幕，时间相对会话开始" },
  { value: "txt", label: "纯文本 (.txt)", hint: "按段输出的纯文本字幕" },
];
export const EXPORT_VARIANT_OPTIONS: ReadonlyArray<{ value: ExportVariant; label: string }> = [
  { value: "bilingual", label: "双语" }, { value: "original", label: "仅原文" }, { value: "translated", label: "仅译文" },
];
export interface ExportConfig { format: ExportFormat; variant: ExportVariant }
export const DEFAULT_EXPORT_CONFIG: ExportConfig = { format: "md", variant: "bilingual" };
export function toastError(t: Translate, label: string, error: unknown, options?: { id?: string | number }): void { toast.error(t("{prefix}：{error}", { prefix: t(label), error: toErrorMessage(error) }), options); }
export function toastSavedPath(t: Translate, savedPath: string | null): "saved" | "cancelled" {
  if (savedPath === null) { toast.message(t("已取消")); return "cancelled"; }
  toast.success(t("已导出到 {path}", { path: savedPath }));
  return "saved";
}
export function invalidateQueries(queryClient: QueryClient, ...queryKeys: (readonly unknown[])[]): void { for (const queryKey of queryKeys) void queryClient.invalidateQueries({ queryKey }); }
export function toggleSet<T>(set: ReadonlySet<T>, value: T): Set<T> { const next = new Set(set); if (next.has(value)) next.delete(value); else next.add(value); return next; }
