import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EN_MESSAGES, formatDateTime, formatDuration, translate } from "./i18n";

const SRC_ROOT = resolve(__dirname, "..");

function listSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "test" || entry === "node_modules") continue;
      listSourceFiles(full, out);
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry) && entry !== "i18n.ts") out.push(full);
  }
  return out;
}

function literalTranslationKeys(): Map<string, string[]> {
  const used = new Map<string, string[]>();
  for (const file of listSourceFiles(SRC_ROOT)) {
    const content = readFileSync(file, "utf8");
    for (const match of content.matchAll(/\bt\(\s*["']([^"']+)["']/g)) {
      const key = match[1];
      const files = used.get(key) ?? [];
      files.push(relative(SRC_ROOT, file));
      used.set(key, files);
    }
  }
  return used;
}

describe("i18n", () => {
  it("covers every literal t() key used in src with an English message", () => {
    const used = literalTranslationKeys();
    expect(used.size).toBeGreaterThan(100);
    const missing = [...used.entries()].filter(([key]) => !Object.prototype.hasOwnProperty.call(EN_MESSAGES, key));
    expect(missing.map(([key, files]) => `${key} (${files.join(", ")})`)).toEqual([]);
  });

  it("every EN_MESSAGES entry is non-empty and distinct from its Chinese key", () => {
    for (const [key, value] of Object.entries(EN_MESSAGES)) {
      expect(key.trim().length, `key ${JSON.stringify(key)}`).toBeGreaterThan(0);
      expect(value.trim().length, `value for ${JSON.stringify(key)}`).toBeGreaterThan(0);
      expect(value, `untranslated key ${JSON.stringify(key)}`).not.toBe(key);
    }
  });

  it("translate returns the English message, falls back to source, and keeps zh unchanged", () => {
    expect(translate("en", "取消")).toBe("Cancel");
    expect(translate("zh", "取消")).toBe("取消");
    expect(translate("en", "未收录的字符串")).toBe("未收录的字符串");
  });

  it("interpolates named parameters and leaves unknown placeholders intact", () => {
    expect(translate("en", "{prefix}：{error}", { prefix: "Copy failed", error: "denied" })).toBe("Copy failed: denied");
    expect(translate("zh", "读取音频设备失败：{error}", { error: "EACCES" })).toBe("读取音频设备失败：EACCES");
    expect(translate("en", "{seconds} 秒", { seconds: 7 })).toBe("7s");
    expect(translate("en", "{prefix}：{error}", { prefix: "x" })).toBe("x: {error}");
  });

  it("formats durations and dates with locale-aware fallbacks", () => {
    expect(formatDuration("zh", 65)).toBe("1 分 5 秒");
    expect(formatDuration("en", 65)).toBe("1m 5s");
    expect(formatDuration("en", 9)).toBe("9s");
    expect(formatDuration("en", Number.NaN)).toBe("0s");
    expect(formatDateTime("zh", "")).toBe("未知时间");
    expect(formatDateTime("en", "")).toBe("Unknown time");
    expect(formatDateTime("en", "not-a-date")).toBe("not-a-date");
    expect(formatDateTime("zh", "2026-12-26T09:05:00")).toMatch(/^2026-12-26 09:05$/);
  });
});
