import { describe, expect, it } from "vitest";
import { toErrorMessage } from "./errors";
describe("toErrorMessage", () => {
  it("extracts message from tauri error payloads", () => {
    expect([toErrorMessage({ kind: "provider", message: "google: HTTP 429" }), toErrorMessage("plain"), toErrorMessage(new Error("boom")), toErrorMessage(null)]).toEqual(["google: HTTP 429", "plain", "boom", "未知错误"]);
  });
  it("falls back for empty messages", () => {
    for (const value of [{ kind: "io", message: "" }, "   ", new Error("  "), 42, {}]) expect(toErrorMessage(value)).toBe("未知错误");
  });
});
