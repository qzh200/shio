import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import type { SubtitleSegment } from "@/types";

/** 单条字幕复制文本：原文 + 译文；翻译失败时仅保留原文。 */
export function formatSegmentForCopy(segment: SubtitleSegment): string {
  return segment.translated === null ? segment.original : `${segment.original}\n${segment.translated}`;
}

/** 多条字幕复制文本：每条字幕块之间空一行。 */
export function formatSegmentsForCopy(segments: SubtitleSegment[]): string {
  return segments.map(formatSegmentForCopy).join("\n\n");
}

/** 写入系统剪贴板并弹出结果提示；失败不抛出，返回是否成功。 */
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
