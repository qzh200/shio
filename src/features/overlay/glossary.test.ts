import { describe, expect, it } from "vitest";
import { parseGlossary, splitByTerms } from "./glossary";

describe("parseGlossary", () => {
  it("parses arrow, equals, comma and tab separated lines", () => {
    const text = [
      "# 注释行",
      "",
      "OpenAI => OpenAI",
      "Shio = 潮",
      "GPU, 显卡",
      "token\t词元",
      "  两端空格   =>   译文  ",
      "没有分隔符",
      "=> 缺少原文",
      "缺译文 =>",
      "A=>B=>C",
    ].join("\n");
    expect(parseGlossary(text)).toEqual([
      { source: "OpenAI", target: "OpenAI" },
      { source: "Shio", target: "潮" },
      { source: "GPU", target: "显卡" },
      { source: "token", target: "词元" },
      { source: "两端空格", target: "译文" },
      { source: "A", target: "B=>C" },
    ]);
  });

  it("returns an empty list for empty input", () => {
    expect(parseGlossary("")).toEqual([]);
    expect(parseGlossary("   \n# only comment\n")).toEqual([]);
  });
});

describe("splitByTerms", () => {
  it("marks case-insensitive literal matches and prefers the longest term", () => {
    const parts = splitByTerms("OpenAI and openai GPT", ["openai", "OpenAI GPT"]);
    expect(parts).toEqual([
      { text: "OpenAI", match: true },
      { text: " and ", match: false },
      { text: "openai GPT", match: true },
    ]);
  });

  it("handles regex metacharacters and Unicode terms literally", () => {
    const parts = splitByTerms("C++ 与 潮汐 (test)", ["C++", "潮汐", "(test)"]);
    expect(parts.filter((part) => part.match).map((part) => part.text)).toEqual(["C++", "潮汐", "(test)"]);
    expect(parts.map((part) => part.text).join("")).toBe("C++ 与 潮汐 (test)");
  });

  it("returns the full text unmatched when there are no terms or no hits", () => {
    expect(splitByTerms("hello", [])).toEqual([{ text: "hello", match: false }]);
    expect(splitByTerms("hello", ["  ", ""])).toEqual([{ text: "hello", match: false }]);
    expect(splitByTerms("hello", ["world"])).toEqual([{ text: "hello", match: false }]);
    expect(splitByTerms("", ["hello"])).toEqual([{ text: "", match: false }]);
  });

  it("handles adjacent matches without empty fragments", () => {
    expect(splitByTerms("ABAB", ["ab"])).toEqual([
      { text: "AB", match: true },
      { text: "AB", match: true },
    ]);
  });
});
