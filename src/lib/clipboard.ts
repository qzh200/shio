import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { translate, type Translate } from "@/lib/i18n";
import type { SubtitleSegment } from "@/types";
export function formatSegmentForCopy(segment: SubtitleSegment): string {
  return segment.translated === null ? segment.original : `${segment.original}\n${segment.translated}`;
}
export function formatSegmentsForCopy(segments: SubtitleSegment[]): string {
  return segments.map(formatSegmentForCopy).join("\n\n");
}
export async function copyToClipboard(text: string, t: Translate = (text, params) => translate("zh", text, params)): Promise<boolean> {
  try {
    if (typeof navigator.clipboard?.writeText !== "function") {
      throw new Error(t("当前环境不支持剪贴板"));
    }
    await navigator.clipboard.writeText(text);
    toast.success(t("已复制到剪贴板"));
    return true;
  } catch (error) {
    toast.error(t("复制失败：{error}", { error: toErrorMessage(error) }));
    return false;
  }
}
