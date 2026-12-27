import { describe, expect, it } from "vitest";
import { formatBytes, formatClock, formatDateTime, formatElapsed } from "./format";
describe("format", () => {
  it("formats clock and elapsed time", () => {
    expect(formatClock(new Date(2026, 0, 2, 3, 4, 5).getTime())).toBe("03:04:05");
    expect(formatClock(Number.NaN)).toBe("--:--:--");
    expect([0, -5, 59.9, 61, 3599, 3661].map(formatElapsed)).toEqual(["00:00", "00:00", "00:59", "01:01", "59:59", "61:01"]);
  });
  it("formats bytes with binary units", () => {
    const cases: Array<[number, string]> = [[0, "0 B"], [-10, "0 B"], [Number.NaN, "0 B"], [512, "512 B"], [1024, "1.0 KB"], [1536, "1.5 KB"], [1024 * 1024, "1.0 MB"], [3.5 * 1024 ** 3, "3.5 GB"], [1024 ** 4, "1024.0 GB"], [1024 ** 5, "1048576.0 GB"]];
    for (const [input, expected] of cases) expect(formatBytes(input)).toBe(expected);
  });
  it("formats ISO timestamps and locale-aware fallbacks", () => {
    const local = new Date(2026, 11, 26, 9, 5, 7).toISOString();
    expect([formatDateTime(local, "zh"), formatDateTime(local, "en"), formatDateTime("", "zh"), formatDateTime("", "en"), formatDateTime("not-a-date", "en")]).toEqual(["2026-12-26 09:05", "2026-12-26 09:05", "未知时间", "Unknown time", "not-a-date"]);
  });
});
