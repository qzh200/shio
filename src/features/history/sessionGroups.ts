import type { SessionSummary } from "@/types";
export type SessionGroupKey = "today" | "yesterday" | "earlier";
export interface SessionGroup { key: SessionGroupKey; label: "今天" | "昨天" | "更早"; sessions: SessionSummary[]; }
const LABELS = { today: "今天", yesterday: "昨天", earlier: "更早" } as const, startOfLocalDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(), pad2 = (value: number) => String(value).padStart(2, "0");
/** 会话列表主标题时间：今天/昨天只显示 HH:mm；更早与搜索结果显示 MM-DD HH:mm。 */
export function formatSessionTimeLabel(startedAt: string, groupKey: SessionGroupKey | null): string | null {
  const date = new Date(startedAt);
  if (Number.isNaN(date.getTime())) return null;
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  return groupKey === "today" || groupKey === "yesterday" ? time : `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
}
export function groupSessionsByDay(sessions: SessionSummary[], now: Date = new Date()): SessionGroup[] {
  const todayStart = startOfLocalDay(now), buckets: Record<SessionGroupKey, SessionSummary[]> = { today: [], yesterday: [], earlier: [] };
  for (const session of sessions) { const started = new Date(session.startedAt), dayDiff = Number.isNaN(started.getTime()) ? NaN : Math.round((todayStart - startOfLocalDay(started)) / 86_400_000); buckets[dayDiff <= 0 ? "today" : dayDiff === 1 ? "yesterday" : "earlier"].push(session); }
  return (["today", "yesterday", "earlier"] as const).map((key) => ({ key, label: LABELS[key], sessions: buckets[key] })).filter((group) => group.sessions.length > 0);
}
