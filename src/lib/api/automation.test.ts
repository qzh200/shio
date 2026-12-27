import { describe, expect, it } from "vitest";
import { normalizeAppRule, normalizeProcessName, removeAppRule, upsertAppRule } from "./automation";

describe("automation helpers", () => {
  it("normalizes process names to lowercase basenames without .exe", () => {
    expect([normalizeProcessName("  C:\\Program Files\\Game.EXE  "), normalizeProcessName("/usr/bin/Code"), normalizeProcessName("   "), normalizeProcessName("chrome.exe.exe")]).toEqual(["game", "code", "", "chrome.exe"]);
  });
  it("normalizes app rules and rejects empty names or presets", () => {
    expect(normalizeAppRule({ processName: " C:\\Games\\Foo.EXE ", presetId: " gaming " })).toEqual({ processName: "Foo.EXE", presetId: "gaming" });
    expect([normalizeAppRule({ processName: "  ", presetId: "gaming" }), normalizeAppRule({ processName: "foo", presetId: "  " })]).toEqual([null, null]);
  });
  it("upserts rules by normalized process name and ignores invalid rules", () => {
    const initial = [{ processName: "Chrome.exe", presetId: "video" }];
    expect(upsertAppRule(initial, { processName: "  ", presetId: "video" })).toBe(initial);
    expect(upsertAppRule(initial, { processName: "code.exe", presetId: "gaming" })).toEqual([...initial, { processName: "code.exe", presetId: "gaming" }]);
    expect(upsertAppRule(initial, { processName: "C:\\Apps\\CHROME.exe", presetId: "meeting" })).toEqual([{ processName: "CHROME.exe", presetId: "meeting" }]);
    expect(upsertAppRule([], { processName: "foo", presetId: "video" })).toEqual([{ processName: "foo", presetId: "video" }]);
  });
  it("removes rules matching a normalized process name", () => {
    const rules = [{ processName: "Chrome.exe", presetId: "video" }, { processName: "code.exe", presetId: "gaming" }];
    expect(removeAppRule(rules, " C:\\Program Files\\chrome.EXE ")).toEqual([{ processName: "code.exe", presetId: "gaming" }]);
    expect(removeAppRule(rules, "not-present")).toEqual(rules);
  });
});
