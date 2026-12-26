import type { SessionSummary } from "@/types";
export type SessionGroupKey = "today" | "yesterday" | "earlier";
export interface SessionGroup { key: SessionGroupKey; label: "今天" | "昨天" | "更早"; sessions: SessionSummary[]; }
function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}
export function groupSessionsByDay(sessions: SessionSummary[], now: Date = new Date()): SessionGroup[] {
  const todayStart = startOfLocalDay(now);
  const buckets: Record<SessionGroupKey, SessionSummary[]> = { today: [], yesterday: [], earlier: [] };
  for (const session of sessions) {
    const started = new Date(session.startedAt);
    const dayDiff = Number.isNaN(started.getTime()) ? NaN : Math.round((todayStart - startOfLocalDay(started)) / 86_400_000);
    buckets[dayDiff <= 0 ? "today" : dayDiff === 1 ? "yesterday" : "earlier"].push(session);
  }
  return ([{ key: "today", label: "今天", sessions: buckets.today }, { key: "yesterday", label: "昨天", sessions: buckets.yesterday }, { key: "earlier", label: "更早", sessions: buckets.earlier }] as SessionGroup[]).filter((group) => group.sessions.length > 0);
}
