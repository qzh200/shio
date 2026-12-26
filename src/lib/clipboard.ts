import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import type { SubtitleSegment } from "@/types";
export function formatSegmentForCopy(segment: SubtitleSegment): string {
  return segment.translated === null ? segment.original : `${segment.original}\n${segment.translated}`;
}
export function formatSegmentsForCopy(segments: SubtitleSegment[]): string {
  return segments.map(formatSegmentForCopy).join("\n\n");
}
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator.clipboard?.writeText !== "function") {
      throw new Error("当前环境不支持剪贴板");
    }
    await navigator.clipboard.writeText(text);
    toast.success("已复制到剪贴板");
    return true;
  } catch (error) {
    toast.error(`复制失败：${toErrorMessage(error)}`);
    return false;
  }
}
