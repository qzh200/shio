import { describe, expect, it } from "vitest";
import { formatBytes, formatClock, formatDateTime, formatElapsed } from "./format";

describe("formatClock", () => {
  it("formats a local timestamp as HH:MM:SS", () => {
    const date = new Date(2026, 0, 2, 3, 4, 5);
    expect(formatClock(date.getTime())).toBe("03:04:05");
  });

  it("returns placeholder for invalid timestamps", () => {
    expect(formatClock(Number.NaN)).toBe("--:--:--");
  });
});

describe("formatElapsed", () => {
  it("clamps negatives, floors fractions and pads minutes/seconds", () => {
    expect(formatElapsed(0)).toBe("00:00");
    expect(formatElapsed(-5)).toBe("00:00");
    expect(formatElapsed(59.9)).toBe("00:59");
    expect(formatElapsed(61)).toBe("01:01");
    expect(formatElapsed(3599)).toBe("59:59");
    expect(formatElapsed(3661)).toBe("61:01");
  });
});

describe("formatBytes", () => {
  it("formats bytes with binary units", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-10)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(3.5 * 1024 ** 3)).toBe("3.5 GB");
    expect(formatBytes(1024 ** 4)).toBe("1024.0 GB");
    expect(formatBytes(1024 ** 5)).toBe("1048576.0 GB");
  });
});

describe("formatDateTime", () => {
  it("formats valid ISO timestamps using local time", () => {
    const local = new Date(2026, 11, 26, 9, 5, 7);
    expect(formatDateTime(local.toISOString(), "zh")).toBe("2026-12-26 09:05");
    expect(formatDateTime(local.toISOString(), "en")).toBe("2026-12-26 09:05");
  });

  it("uses locale-aware fallbacks for empty or invalid values", () => {
    expect(formatDateTime("", "zh")).toBe("未知时间");
    expect(formatDateTime("", "en")).toBe("Unknown time");
    expect(formatDateTime("not-a-date", "en")).toBe("not-a-date");
  });
});
