import { describe, expect, it } from "vitest";
import { toErrorMessage } from "./errors";

describe("toErrorMessage", () => {
  it("extracts message from tauri error payloads", () => {
    expect(toErrorMessage({ kind: "provider", message: "google: HTTP 429" })).toBe("google: HTTP 429");
    expect(toErrorMessage("plain")).toBe("plain");
    expect(toErrorMessage(new Error("boom"))).toBe("boom");
    expect(toErrorMessage(null)).toBe("未知错误");
  });

  it("falls back for empty messages", () => {
    expect(toErrorMessage({ kind: "io", message: "" })).toBe("未知错误");
    expect(toErrorMessage("   ")).toBe("未知错误");
    expect(toErrorMessage(new Error("  "))).toBe("未知错误");
    expect(toErrorMessage(42)).toBe("未知错误");
    expect(toErrorMessage({})).toBe("未知错误");
  });
});
