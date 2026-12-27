import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { copyToClipboard, formatSegmentForCopy, formatSegmentsForCopy } from "./clipboard";
import type { SubtitleSegment } from "@/types";

const segment = (original: string, translated: string | null): SubtitleSegment => ({
  id: 1, sessionId: 1, tsMs: 0, original, translated, translatedSecondary: null, detectedLang: null, targetLang: null, speaker: null, durationMs: 0, latencyMs: 0, translatedExtra: [], edited: false, translationSkipped: false, asrMs: 0, translateMs: 0,
});
afterEach(() => { vi.restoreAllMocks(); });

describe("clipboard helpers", () => {
  it("formats segments with and without translations", () => {
    expect(formatSegmentForCopy(segment("hello", "你好"))).toBe("hello\n你好");
    expect(formatSegmentForCopy(segment("hello", null))).toBe("hello");
    expect(formatSegmentsForCopy([segment("a", "甲"), segment("b", null)])).toBe("a\n甲\n\nb");
  });
  it("copies text and reports success", async () => {
    const writeText = vi.fn(async () => {}), success = vi.spyOn(toast, "success").mockImplementation(() => "" as never);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await expect(copyToClipboard("hello")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello");
    expect(success).toHaveBeenCalledWith("已复制到剪贴板");
  });
  it("reports unsupported clipboard and write failures", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "" as never);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    await expect(copyToClipboard("hello", (text, params) => `T:${text.replace("{error}", String(params?.error ?? ""))}`)).resolves.toBe(false);
    expect(error).toHaveBeenLastCalledWith("T:复制失败：T:当前环境不支持剪贴板");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => { throw new Error("denied"); }) } });
    await expect(copyToClipboard("hello")).resolves.toBe(false);
    expect(error).toHaveBeenLastCalledWith("复制失败：denied");
  });
});
