import { describe, expect, it } from "vitest";
import { formatDbfs, LEVEL_FLOOR_DBFS, levelDbfs, levelPercent, levelRatio, THRESHOLD_MAX_DBFS, THRESHOLD_MIN_DBFS, thresholdFromDbfs, thresholdToDbfs } from "./audioLevel";

describe("audio level normalization", () => {
  it("maps RMS to a dBFS scale with a -60 dBFS floor", () => {
    expect(LEVEL_FLOOR_DBFS).toBe(-60);
    expect(levelRatio(0)).toBe(0);
    expect(levelRatio(-0.5)).toBe(0);
    expect(levelRatio(Number.NaN)).toBe(0);
    expect(levelRatio(Number.POSITIVE_INFINITY)).toBe(0);
    expect(levelRatio(0.001)).toBe(0);
    expect(levelPercent(0.012)).toBe(36);
    expect(levelPercent(0.06)).toBe(59);
    expect(levelPercent(0.5)).toBe(90);
    expect(levelPercent(1)).toBe(100);
    expect(levelPercent(2)).toBe(100);
    expect(levelDbfs(0)).toBe(LEVEL_FLOOR_DBFS);
    expect(formatDbfs(0.012)).toBe("-38 dBFS");
    expect(formatDbfs(0.2)).toBe("-14 dBFS");
    expect(formatDbfs(2)).toBe("0 dBFS");
  });

  it("converts the speech threshold between RMS and dBFS within backend bounds", () => {
    expect(THRESHOLD_MIN_DBFS).toBe(-60);
    expect(THRESHOLD_MAX_DBFS).toBe(-14);
    expect(thresholdToDbfs(0.012)).toBe(-38);
    expect(thresholdToDbfs(0.0005)).toBe(-60);
    expect(thresholdToDbfs(0.5)).toBe(-14);
    expect(thresholdFromDbfs(-38)).toBe(0.01259);
    expect(thresholdFromDbfs(-60)).toBe(0.001);
    expect(thresholdFromDbfs(-14)).toBeLessThanOrEqual(0.2);
  });
});
