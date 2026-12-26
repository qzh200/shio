import { formatDateTime as formatDateTimeLocalized, type Locale } from "@/lib/i18n";
const pad = (value: number) => String(value).padStart(2, "0");
export function formatClock(tsMs: number): string {
  const date = new Date(tsMs);
  return Number.isNaN(date.getTime())
    ? "--:--:--"
    : `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
export function formatDateTime(value: string, locale: Locale = "zh"): string {
  return formatDateTimeLocalized(locale, value);
}
export function formatElapsed(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  return `${pad(Math.floor(safe / 60))}:${pad(safe % 60)}`;
}
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** exponent).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}
