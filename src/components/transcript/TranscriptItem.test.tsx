import { describe, expect, it } from "vitest";
import { renderWithProviders } from "@/test/render";
import type { SubtitleSegment } from "@/types";
import { TranscriptItem } from "./TranscriptItem";

const SEGMENT: SubtitleSegment = {
  id: 1,
  sessionId: 1,
  tsMs: 1_700_000_000_000,
  original: "hello",
  translated: "你好",
  translatedSecondary: null,
  detectedLang: "en",
  targetLang: "zh-CN",
  speaker: null,
  durationMs: 900,
  latencyMs: 200,
};

describe("TranscriptItem", () => {
  it("shows translated and original text for different languages", () => {
    const { container } = renderWithProviders(<TranscriptItem segment={SEGMENT} />);
    expect(container).toHaveTextContent("你好");
    expect(container).toHaveTextContent("hello");
  });

  it("does not repeat the original when the translation is identical", () => {
    const { container } = renderWithProviders(
      <TranscriptItem segment={{ ...SEGMENT, original: "是时候该让这个传送带运转一会", translated: "是时候该让这个传送带运转一会" }} />,
    );
    expect(container.querySelectorAll("p")).toHaveLength(1);
    expect(container).toHaveTextContent("是时候该让这个传送带运转一会");
  });

  it("keeps the original text when translation failed", () => {
    const { container } = renderWithProviders(<TranscriptItem segment={{ ...SEGMENT, translated: null }} />);
    expect(container).toHaveTextContent("翻译未完成，已保留识别原文。");
    expect(container).toHaveTextContent("hello");
  });
});
