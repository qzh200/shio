import type { SessionSummary } from "@/types";
export type SessionGroupKey = "today" | "yesterday" | "earlier";
export interface SessionGroup { key: SessionGroupKey; label: "今天" | "昨天" | "更早"; sessions: SessionSummary[]; }
const LABELS = { today: "今天", yesterday: "昨天", earlier: "更早" } as const, startOfLocalDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
export function groupSessionsByDay(sessions: SessionSummary[], now: Date = new Date()): SessionGroup[] {
  const todayStart = startOfLocalDay(now), buckets: Record<SessionGroupKey, SessionSummary[]> = { today: [], yesterday: [], earlier: [] };
  for (const session of sessions) { const started = new Date(session.startedAt), dayDiff = Number.isNaN(started.getTime()) ? NaN : Math.round((todayStart - startOfLocalDay(started)) / 86_400_000); buckets[dayDiff <= 0 ? "today" : dayDiff === 1 ? "yesterday" : "earlier"].push(session); }
  return (["today", "yesterday", "earlier"] as const).map((key) => ({ key, label: LABELS[key], sessions: buckets[key] })).filter((group) => group.sessions.length > 0);
}
