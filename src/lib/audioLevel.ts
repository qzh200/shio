/** 输入电平显示映射：原始 RMS 振幅按 dBFS（-60..0）归一化到 0..1，-60 dBFS 为 0，0 dBFS 为 1。 */
export const LEVEL_FLOOR_DBFS = -60;
/** 语音检测阈值控件的 dBFS 范围，对应后端 0.001..0.2 的 RMS 约束。 */
export const THRESHOLD_MIN_DBFS = -60;
export const THRESHOLD_MAX_DBFS = -14;

export function levelDbfs(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return LEVEL_FLOOR_DBFS;
  return Math.min(0, Math.max(LEVEL_FLOOR_DBFS, 20 * Math.log10(Math.min(1, rms))));
}

export function levelRatio(rms: number): number {
  return (levelDbfs(rms) - LEVEL_FLOOR_DBFS) / -LEVEL_FLOOR_DBFS;
}

export function levelPercent(rms: number): number {
  return Math.round(levelRatio(rms) * 100);
}

export function formatDbfs(rms: number): string {
  return `${Math.round(levelDbfs(rms))} dBFS`;
}

export function thresholdToDbfs(threshold: number): number {
  const dbfs = threshold > 0 && Number.isFinite(threshold) ? 20 * Math.log10(threshold) : THRESHOLD_MIN_DBFS;
  return Math.round(Math.min(THRESHOLD_MAX_DBFS, Math.max(THRESHOLD_MIN_DBFS, dbfs)));
}

export function thresholdFromDbfs(dbfs: number): number {
  return Number((10 ** (dbfs / 20)).toFixed(5));
}
