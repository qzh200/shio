import { describe, expect, it } from "vitest";
import type { SessionSummary } from "@/types";
import { groupSessionsByDay } from "./sessionGroups";

function makeSession(id: number, startedAt: string): SessionSummary {
  return {
    id,
    startedAt,
    endedAt: null,
    sourceLang: "en",
    targetLang: "zh-CN",
    title: null,
    favorite: false,
    segmentCount: 0,
    preview: null,
    tags: [],
    summary: null,
  };
}

describe("groupSessionsByDay", () => {
  it("groups sessions into today, yesterday and earlier by local calendar day", () => {
    const now = new Date(2026, 11, 26, 15, 30, 0);
    const sessions = [
      makeSession(1, new Date(2026, 11, 26, 0, 5, 0).toISOString()),
      makeSession(2, new Date(2026, 11, 25, 23, 59, 59).toISOString()),
      makeSession(3, new Date(2026, 11, 26, 14, 0, 0).toISOString()),
      makeSession(4, new Date(2026, 11, 24, 23, 59, 59).toISOString()),
      makeSession(5, new Date(2026, 10, 1, 9, 0, 0).toISOString()),
    ];

    const groups = groupSessionsByDay(sessions, now);

    expect(groups.map((group) => group.label)).toEqual(["今天", "昨天", "更早"]);
    expect(groups.map((group) => group.key)).toEqual(["today", "yesterday", "earlier"]);
    expect(groups[0]?.sessions.map((session) => session.id)).toEqual([1, 3]);
    expect(groups[1]?.sessions.map((session) => session.id)).toEqual([2]);
    expect(groups[2]?.sessions.map((session) => session.id)).toEqual([4, 5]);
  });

  it("omits empty groups and handles month, year and empty-input boundaries", () => {
    const now = new Date(2026, 0, 1, 8, 0, 0);
    const groups = groupSessionsByDay(
      [
        makeSession(1, new Date(2025, 11, 31, 22, 0, 0).toISOString()),
        makeSession(2, new Date(2025, 11, 30, 23, 0, 0).toISOString()),
      ],
      now,
    );

    expect(groups.map((group) => group.label)).toEqual(["昨天", "更早"]);
    expect(groups[0]?.sessions.map((session) => session.id)).toEqual([1]);
    expect(groups[1]?.sessions.map((session) => session.id)).toEqual([2]);

    const earlierOnly = groupSessionsByDay(
      [makeSession(3, new Date(2025, 5, 1, 0, 0, 0).toISOString())],
      now,
    );
    expect(earlierOnly.map((group) => group.label)).toEqual(["更早"]);

    expect(groupSessionsByDay([], now)).toEqual([]);
  });

  it("treats invalid timestamps as earlier", () => {
    const now = new Date(2026, 11, 26, 12, 0, 0);
    const groups = groupSessionsByDay([makeSession(1, "not-a-date")], now);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.label).toBe("更早");
    expect(groups[0]?.sessions.map((session) => session.id)).toEqual([1]);
  });
});
