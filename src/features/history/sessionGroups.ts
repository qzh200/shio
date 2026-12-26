import type { SessionSummary } from "@/types";

export type SessionGroupKey = "today" | "yesterday" | "earlier";

export interface SessionGroup {
  key: SessionGroupKey;
  label: "今天" | "昨天" | "更早";
  sessions: SessionSummary[];
}

/** 取本地时区当天零点的时间戳，用于按自然日比较。 */
function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * 按会话开始时间的本地自然日分组为 今天 / 昨天 / 更早。
 * 空分组会被省略；组内保持传入顺序。`now` 可注入以便单元测试。
 */
export function groupSessionsByDay(
  sessions: SessionSummary[],
  now: Date = new Date(),
): SessionGroup[] {
  const todayStart = startOfLocalDay(now);
  const buckets: Record<SessionGroupKey, SessionSummary[]> = {
    today: [],
    yesterday: [],
    earlier: [],
  };

  for (const session of sessions) {
    const started = new Date(session.startedAt);
    if (Number.isNaN(started.getTime())) {
      buckets.earlier.push(session);
      continue;
    }
    const dayDiff = Math.round((todayStart - startOfLocalDay(started)) / 86_400_000);
    if (dayDiff <= 0) {
      buckets.today.push(session);
    } else if (dayDiff === 1) {
      buckets.yesterday.push(session);
    } else {
      buckets.earlier.push(session);
    }
  }

  return (
    [
      { key: "today", label: "今天", sessions: buckets.today },
      { key: "yesterday", label: "昨天", sessions: buckets.yesterday },
      { key: "earlier", label: "更早", sessions: buckets.earlier },
    ] as SessionGroup[]
  ).filter((group) => group.sessions.length > 0);
}
