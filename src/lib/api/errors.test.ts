import { describe, expect, it } from "vitest";
import { errorMessageForCode, toErrorMessage, UNKNOWN_ERROR_MESSAGE } from "./errors";
describe("toErrorMessage", () => {
  it("extracts message from tauri error payloads", () => {
    expect([toErrorMessage({ kind: "provider", message: "google: HTTP 429" }), toErrorMessage("plain"), toErrorMessage(new Error("boom")), toErrorMessage(null)]).toEqual(["google: HTTP 429", "plain", "boom", "未知错误"]);
  });
  it("falls back for empty messages", () => {
    for (const value of [{ kind: "io", message: "" }, "   ", new Error("  "), 42, {}]) expect(toErrorMessage(value)).toBe("未知错误");
  });
  it("maps stable error codes to localized messages and falls back to payload message", () => {
    expect(errorMessageForCode("provider.rate_limited")).toBe("请求过于频繁，请稍后重试");
    expect(errorMessageForCode("provider.rate_limited", "en")).toBe("Rate limited. Please try again later.");
    expect(errorMessageForCode("provider.unknown")).toBeNull();
    expect(toErrorMessage({ kind: "provider", code: "provider.auth", message: "raw" })).toBe("服务商凭据无效，请检查 API Key 或密钥");
    expect(toErrorMessage({ kind: "provider", code: "provider.auth", message: "raw" }, )).toContain("服务商");
    expect(toErrorMessage({ kind: "provider", code: "unknown.code", message: "raw message" })).toBe("raw message");
    expect(toErrorMessage({ kind: "provider", code: "unknown.code", message: "   " })).toBe(UNKNOWN_ERROR_MESSAGE);
    expect(toErrorMessage({ kind: "provider", code: "", message: "raw" })).toBe("raw");
  });
  it("uses the document language to choose localized code messages", () => {
    const previous = document.documentElement.lang;
    try {
      document.documentElement.lang = "en-US";
      expect(toErrorMessage({ kind: "provider", code: "provider.timeout", message: "x" })).toBe("Provider request timed out.");
      document.documentElement.lang = "zh-CN";
      expect(toErrorMessage({ kind: "provider", code: "provider.timeout", message: "x" })).toBe("服务商请求超时");
    } finally { document.documentElement.lang = previous; }
  });
});
