import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "@/test/render";
import type { SubtitleSegment } from "@/types";
import { TranscriptItem } from "./TranscriptItem";

const baseSegment: SubtitleSegment = {
  id: 1, sessionId: 1, tsMs: 1_700_000_000_000, original: "hello", translated: "你好", translatedSecondary: null,
  detectedLang: "en", targetLang: "zh-CN", durationMs: 900, latencyMs: 200,
  translatedExtra: [], edited: false, translationSkipped: false, asrMs: 0, translateMs: 0,
};

function makeSegment(overrides: Partial<SubtitleSegment> = {}): SubtitleSegment {
  return { ...baseSegment, ...overrides };
}

describe("TranscriptItem", () => {
  it("shows no latency ms text on a normal row", () => {
    const { container } = renderWithProviders(<TranscriptItem segment={makeSegment({ latencyMs: 488 })} />);
    expect(screen.queryByTestId("transcript-slow-latency")).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\d+\s*ms/i);
  });

  it("does not flag a row at the 1500 ms threshold", () => {
    renderWithProviders(<TranscriptItem segment={makeSegment({ latencyMs: 1500 })} />);
    expect(screen.queryByTestId("transcript-slow-latency")).not.toBeInTheDocument();
  });

  it("shows a warning chip with seconds for slow rows", () => {
    renderWithProviders(<TranscriptItem segment={makeSegment({ latencyMs: 1800 })} />);
    const warning = screen.getByTestId("transcript-slow-latency");
    expect(warning).toHaveTextContent("1.8 s");
    expect(warning).toHaveAccessibleName("识别延迟较高，耗时 1.8 s");
    expect(warning).toHaveAttribute("title", "识别延迟较高，耗时 1.8 s");
  });

  it("renders the language badge in the left metadata column under the clock", () => {
    renderWithProviders(<TranscriptItem segment={makeSegment({ detectedLang: "zh-CN" })} />);
    const badge = screen.getByTestId("transcript-lang");
    expect(badge).toHaveTextContent("ZH-CN");
    const leftColumn = badge.parentElement;
    expect(leftColumn).not.toBeNull();
    expect(leftColumn).toHaveTextContent(/\d{2}:\d{2}:\d{2}/);
    expect(leftColumn).not.toHaveTextContent("你好");
  });

  it("respects showLang for the left-column language badge", () => {
    renderWithProviders(<TranscriptItem segment={makeSegment({ detectedLang: "en" })} showLang={false} />);
    expect(screen.queryByTestId("transcript-lang")).not.toBeInTheDocument();
  });

  it("hides the untranslated badge when hideSkippedBadge is set", () => {
    const skipped = makeSegment({ translated: null, translationSkipped: true });
    const { unmount } = renderWithProviders(<TranscriptItem segment={skipped} />);
    expect(screen.getByText("未翻译")).toBeInTheDocument();
    unmount();
    renderWithProviders(<TranscriptItem segment={skipped} hideSkippedBadge />);
    expect(screen.queryByText("未翻译")).not.toBeInTheDocument();
  });

  it("marks manually edited rows and renders secondary and extra translations", () => {
    renderWithProviders(<TranscriptItem segment={makeSegment({ edited: true, translatedSecondary: "次译", translatedExtra: ["补充一", " "] })} />);
    expect(screen.getByTestId("transcript-edited")).toHaveTextContent("已人工编辑");
    expect(screen.getByTestId("transcript-translated-secondary")).toHaveTextContent("次译");
    expect(screen.getAllByTestId("transcript-translated-extra")).toHaveLength(1);
    expect(screen.getByTestId("transcript-translated-extra")).toHaveTextContent("补充一");
  });
});
