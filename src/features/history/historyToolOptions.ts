import { useQueryClient, type QueryClient } from "@tanstack/react-query"; import { toast } from "sonner"; import { toErrorMessage } from "@/lib/api/errors"; import { getSettings } from "@/lib/api/settings"; import { useI18n, type Translate } from "@/lib/i18n"; import type { ExportFormat, ExportVariant, Settings, SettingsPatch } from "@/types"; import { usePatchSettings } from "@/features/settings/useSettings";

export const EXPORT_FORMAT_OPTIONS: ReadonlyArray<{ value: ExportFormat; label: string; hint: string }> = [
  { value: "md", label: "Markdown (.md)", hint: "保留标题、语言与逐行字幕" }, { value: "srt", label: "SRT 字幕 (.srt)", hint: "通用播放器字幕，时间相对会话开始" }, { value: "vtt", label: "WebVTT (.vtt)", hint: "网页视频字幕格式" },
  { value: "ass", label: "ASS 字幕 (.ass)", hint: "带基础样式的播放器 / 剪辑软件字幕" }, { value: "txt", label: "纯文本 (.txt)", hint: "按段输出的纯文本字幕" }, { value: "json", label: "JSON (.json)", hint: "完整字幕段字段，可再次导入" },
];
export const EXPORT_VARIANT_OPTIONS: ReadonlyArray<{ value: ExportVariant; label: string }> = [
  { value: "bilingual", label: "双语" }, { value: "original", label: "仅原文" }, { value: "translated", label: "仅译文" }, { value: "side-by-side", label: "并排" },
];
export interface ExportConfig { format: ExportFormat; variant: ExportVariant; startSec: string; endSec: string }
export const DEFAULT_EXPORT_CONFIG: ExportConfig = { format: "md", variant: "bilingual", startSec: "", endSec: "" };
export interface HistoryFilterValue { tag: string; from: string; to: string; language: string; speaker: string }
export const EMPTY_FILTER: HistoryFilterValue = { tag: "", from: "", to: "", language: "", speaker: "" };
export function isFilterActive(value: HistoryFilterValue): boolean { return value.tag !== "" || value.from !== "" || value.to !== "" || value.language !== "" || value.speaker.trim() !== ""; }
export function countActiveFilters(value: HistoryFilterValue): number { return [value.tag, value.from, value.to, value.language, value.speaker.trim()].filter((item) => item !== "").length; }
export function toastError(t: Translate, label: string, error: unknown, options?: { id?: string | number }): void { toast.error(t("{prefix}：{error}", { prefix: t(label), error: toErrorMessage(error) }), options); }
export function toastSavedPath(t: Translate, savedPath: string | null): "saved" | "cancelled" {
  if (savedPath === null) { toast.message(t("已取消")); return "cancelled"; }
  toast.success(t("已导出到 {path}", { path: savedPath }));
  return "saved";
}
export function invalidateQueries(queryClient: QueryClient, ...queryKeys: (readonly unknown[])[]): void { for (const queryKey of queryKeys) void queryClient.invalidateQueries({ queryKey }); }
export function toggleSet<T>(set: ReadonlySet<T>, value: T): Set<T> { const next = new Set(set); if (next.has(value)) next.delete(value); else next.add(value); return next; }

type PatchSettings = (patch: SettingsPatch) => Promise<Settings | null>;
/** 把若干行追加到当前术语表设置（去重，保留已有内容）。 */
async function appendGlossaryLines(queryClient: QueryClient, lines: string[], patch: PatchSettings): Promise<boolean> {
  if (lines.length === 0) return false;
  const cached = queryClient.getQueryData<Settings>(["settings"]);
  let existing = cached?.translation.glossary ?? "";
  if (cached === undefined) { try { existing = (await getSettings()).translation.glossary; } catch { existing = ""; } }
  const present = new Set(existing.split("\n").map((line) => line.trim()).filter(Boolean)), additions = lines.map((line) => line.trim()).filter((line) => line.length > 0 && !present.has(line));
  if (additions.length === 0) return false;
  const merged = existing.trim().length > 0 ? `${existing.trimEnd()}\n${additions.join("\n")}` : additions.join("\n");
  return (await patch({ translation: { glossary: merged } })) !== null;
}
/** 返回把若干「原文 => 译文」行追加到当前术语表的操作，带成功 / 失败提示。 */
export function useAppendGlossary() {
  const queryClient = useQueryClient(), patch = usePatchSettings(), { t } = useI18n();
  return async (lines: string[]): Promise<boolean> => {
    try { const ok = await appendGlossaryLines(queryClient, lines, patch); toast.success(t(ok ? "已加入术语表" : "术语表已包含这些条目")); return ok; } catch (error) { toastError(t, "加入术语表失败", error); return false; }
  };
}
