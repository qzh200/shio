import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import * as api from "@/lib/api/history";
import type { ExportFormat, SessionSearchResult, SessionSummary, SubtitleSegment } from "@/types";
const SESSIONS_KEY = ["sessions"] as const;
const SEARCH_KEY = "history-search" as const;
const SEGMENTS_KEY = "session-segments" as const;
const LIVE_REFETCH_MS = 1500;
const PAGE_SIZE = 200;
const EMPTY: never[] = [];
export type ExportOutcome = "saved" | "cancelled" | "error";
export type DeleteSegmentOutcome = { ok: true } | { ok: false; error: unknown };
export interface UseHistoryOptions { live?: boolean; search?: string; favoritesOnly?: boolean }
export interface UseHistoryResult {
  searching: boolean; sessions: SessionSummary[]; totalSessions: number; searchResults: SessionSearchResult[];
  isLoadingSessions: boolean; isFetchingSessions: boolean; sessionsError: unknown; retrySessions: () => void;
  isLoadingSearch: boolean; isFetchingSearch: boolean; searchError: unknown; retrySearch: () => void;
  selectedId: number | null; selectedSession: SessionSummary | null; selectSession: (sessionId: number) => void;
  segments: SubtitleSegment[]; isLoadingSegments: boolean; isFetchingSegments: boolean; segmentsError: unknown; retrySegments: () => void;
  hasMore: boolean; isLoadingMore: boolean; loadMore: () => Promise<void>;
  deletingId: number | null; isClearing: boolean; exportingId: number | null;
  removeSession: (sessionId: number) => Promise<boolean>; clearAll: () => Promise<boolean>; exportSession: (sessionId: number, format: ExportFormat) => Promise<ExportOutcome>;
  renameSession: (sessionId: number, title: string | null) => Promise<boolean>;
  retryingIds: ReadonlySet<number>; retrySegment: (segmentId: number) => Promise<SubtitleSegment | null>;
  favoritePendingId: number | null; toggleFavorite: (sessionId: number, favorite: boolean) => Promise<boolean>;
  deletingSegmentId: number | null; deleteSegment: (sessionId: number, segmentId: number) => Promise<DeleteSegmentOutcome>;
}
function patchSession(qc: QueryClient, sessionId: number, patch: (session: SessionSummary) => SessionSummary) {
  qc.setQueryData<SessionSummary[]>(SESSIONS_KEY, (previous) => previous?.map((session) => (session.id === sessionId ? patch(session) : session)));
  qc.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) => previous?.map((result) => (result.session.id === sessionId ? { ...result, session: patch(result.session) } : result)));
}
function updateSearchResults(qc: QueryClient, update: (result: SessionSearchResult) => SessionSearchResult) {
  qc.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) => previous?.map(update));
}
function refreshSummaries(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: SESSIONS_KEY });
  void qc.invalidateQueries({ queryKey: [SEARCH_KEY] });
}
async function attempt<T>(fallback: T, label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    toast.error(`${label}：${toErrorMessage(error)}`);
    return fallback;
  }
}
export function useHistory({ live = false, search = "", favoritesOnly = false }: UseHistoryOptions = {}): UseHistoryResult {
  const queryClient = useQueryClient();
  const [manualSelectedId, setManualSelectedId] = useState<number | null>(null);
  const [hasMoreBySession, setHasMoreBySession] = useState<Record<number, boolean>>({});
  const [loadingMoreId, setLoadingMoreId] = useState<number | null>(null);
  const loadingMoreRef = useRef<Set<number>>(new Set());
  const [retryingIds, setRetryingIds] = useState<Set<number>>(() => new Set());
  const trimmedSearch = search.trim();
  const searching = trimmedSearch.length > 0;
  const refetchInterval = live ? LIVE_REFETCH_MS : false;
  const sessionsQuery = useQuery({ queryKey: SESSIONS_KEY, queryFn: api.listSessions, refetchInterval });
  const baseSessions = sessionsQuery.data ?? EMPTY;
  const searchQuery = useQuery({ queryKey: [SEARCH_KEY, trimmedSearch], queryFn: () => api.searchHistory(trimmedSearch), enabled: searching, refetchInterval: searching ? refetchInterval : false });
  const rawSearchResults = searchQuery.data ?? EMPTY;
  const searchResults = !searching ? EMPTY : favoritesOnly ? rawSearchResults.filter((result) => result.session.favorite) : rawSearchResults;
  const sessions = searching ? searchResults.map((result) => result.session) : favoritesOnly ? baseSessions.filter((session) => session.favorite) : baseSessions;
  const selectedId = sessions.length === 0 ? null : manualSelectedId !== null && sessions.some((session) => session.id === manualSelectedId) ? manualSelectedId : (sessions[0]?.id ?? null);
  const selectedSession = sessions.find((session) => session.id === selectedId) ?? null;
  const segmentsQuery = useQuery({
    queryKey: [SEGMENTS_KEY, selectedId], enabled: selectedId !== null, refetchInterval,
    queryFn: async () => {
      const sessionId = selectedId as number;
      const cached = queryClient.getQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId]);
      const limit = cached && cached.length > 0 ? Math.max(cached.length, PAGE_SIZE) : PAGE_SIZE;
      const rows = await api.sessionSegments(sessionId, limit, 0);
      if (cached === undefined) setHasMoreBySession((previous) => ({ ...previous, [sessionId]: rows.length === PAGE_SIZE }));
      return rows;
    },
  });
  const segments = segmentsQuery.data ?? EMPTY;
  const hasMore = selectedId !== null && hasMoreBySession[selectedId] === true;
  const isLoadingMore = selectedId !== null && loadingMoreId === selectedId;
  const loadMore = async () => {
    if (selectedId === null || loadingMoreRef.current.has(selectedId)) return;
    const sessionId = selectedId;
    const loaded = queryClient.getQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId]) ?? [];
    loadingMoreRef.current.add(sessionId);
    setLoadingMoreId(sessionId);
    try {
      const page = await api.sessionSegments(sessionId, PAGE_SIZE, loaded.length);
      queryClient.setQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId], (previous) => {
        const base = previous ?? loaded;
        const seen = new Set(base.map((segment) => segment.id));
        return [...base, ...page.filter((segment) => !seen.has(segment.id))];
      });
      setHasMoreBySession((previous) => ({ ...previous, [sessionId]: page.length === PAGE_SIZE }));
    } catch (error) {
      toast.error(`加载更多失败：${toErrorMessage(error)}`);
    } finally {
      loadingMoreRef.current.delete(sessionId);
      setLoadingMoreId((current) => (current === sessionId ? null : current));
    }
  };
  const retrySegment = async (segmentId: number): Promise<SubtitleSegment | null> => {
    setRetryingIds((previous) => new Set(previous).add(segmentId));
    try {
      const updated = await api.retranslateSegment(segmentId);
      queryClient.setQueryData<SubtitleSegment[]>([SEGMENTS_KEY, updated.sessionId], (previous) => previous?.map((segment) => (segment.id === updated.id ? updated : segment)));
      updateSearchResults(queryClient, (result) => result.matches.some((match) => match.id === updated.id) ? { ...result, matches: result.matches.map((match) => (match.id === updated.id ? updated : match)) } : result);
      toast.success("已重新翻译");
      refreshSummaries(queryClient);
      void queryClient.invalidateQueries({ queryKey: [SEGMENTS_KEY] });
      return updated;
    } catch (error) {
      toast.error(`重新翻译失败：${toErrorMessage(error)}`);
      return null;
    } finally {
      setRetryingIds((previous) => new Set([...previous].filter((id) => id !== segmentId)));
    }
  };
  const deleteMutation = useMutation({
    mutationFn: (sessionId: number) => api.deleteSession(sessionId),
    onSuccess: (_data, sessionId) => {
      setManualSelectedId((current) => (current === sessionId ? null : current));
      queryClient.setQueryData<SessionSummary[]>(SESSIONS_KEY, (previous) => previous?.filter((session) => session.id !== sessionId));
      queryClient.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) => previous?.filter((result) => result.session.id !== sessionId));
      queryClient.removeQueries({ queryKey: [SEGMENTS_KEY, sessionId] });
      setHasMoreBySession(({ [sessionId]: _removed, ...rest }) => rest);
      toast.success("已删除会话");
      refreshSummaries(queryClient);
    },
  });
  const clearMutation = useMutation({
    mutationFn: () => api.clearHistory(),
    onSuccess: () => {
      setManualSelectedId(null);
      queryClient.setQueryData<SessionSummary[]>(SESSIONS_KEY, []);
      queryClient.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, []);
      queryClient.removeQueries({ queryKey: [SEGMENTS_KEY] });
      setHasMoreBySession({});
      toast.success("已清空历史记录");
      refreshSummaries(queryClient);
    },
  });
  const exportMutation = useMutation({ mutationFn: ({ sessionId, format }: { sessionId: number; format: ExportFormat }) => api.exportSession(sessionId, format) });
  const favoriteMutation = useMutation({ mutationFn: ({ sessionId, favorite }: { sessionId: number; favorite: boolean }) => api.setSessionFavorite(sessionId, favorite) });
  const segmentDeleteMutation = useMutation({ mutationFn: (segmentId: number) => api.deleteSegment(segmentId) });
  const removeSession = (sessionId: number) => attempt(false, "删除会话失败", () => deleteMutation.mutateAsync(sessionId).then(() => true));
  const clearAll = () => attempt(false, "清空历史失败", () => clearMutation.mutateAsync().then(() => true));
  const exportSession = (sessionId: number, format: ExportFormat): Promise<ExportOutcome> =>
    attempt<ExportOutcome>("error", "导出失败", async () => {
      const savedPath = await exportMutation.mutateAsync({ sessionId, format });
      if (savedPath === null) {
        toast.message("已取消");
        return "cancelled";
      }
      toast.success(`已导出到 ${savedPath}`);
      return "saved";
    });
  const toggleFavorite = (sessionId: number, favorite: boolean) =>
    attempt(false, "更新收藏失败", async () => {
      await favoriteMutation.mutateAsync({ sessionId, favorite });
      patchSession(queryClient, sessionId, (session) => ({ ...session, favorite }));
      refreshSummaries(queryClient);
      return true;
    });
  const deleteSegment = async (sessionId: number, segmentId: number): Promise<DeleteSegmentOutcome> => {
    try {
      await segmentDeleteMutation.mutateAsync(segmentId);
      queryClient.setQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId], (previous) => previous?.filter((segment) => segment.id !== segmentId));
      patchSession(queryClient, sessionId, (session) => ({ ...session, segmentCount: Math.max(0, session.segmentCount - 1) }));
      updateSearchResults(queryClient, (result) => {
        if (result.session.id !== sessionId) return result;
        const hadMatch = result.matches.some((match) => match.id === segmentId);
        return {
          ...result,
          session: { ...result.session, segmentCount: Math.max(0, result.session.segmentCount - 1) },
          matches: hadMatch ? result.matches.filter((match) => match.id !== segmentId) : result.matches,
          matchCount: hadMatch ? Math.max(0, result.matchCount - 1) : result.matchCount,
        };
      });
      toast.success("已删除字幕");
      refreshSummaries(queryClient);
      return { ok: true };
    } catch (error) {
      toast.error(`删除字幕失败：${toErrorMessage(error)}`);
      return { ok: false, error };
    }
  };
  const renameSession = (sessionId: number, title: string | null): Promise<boolean> =>
    attempt(false, "重命名失败", async () => {
      const normalized = title?.trim() || null;
      await api.renameSession(sessionId, normalized);
      patchSession(queryClient, sessionId, (session) => ({ ...session, title: normalized }));
      toast.success(normalized === null ? "已清除会话标题" : "已更新会话标题");
      refreshSummaries(queryClient);
      return true;
    });
  return {
    searching, sessions, totalSessions: baseSessions.length, searchResults,
    isLoadingSessions: sessionsQuery.isLoading, isFetchingSessions: sessionsQuery.isFetching, sessionsError: sessionsQuery.error, retrySessions: sessionsQuery.refetch,
    isLoadingSearch: searchQuery.isLoading, isFetchingSearch: searchQuery.isFetching, searchError: searchQuery.error, retrySearch: searchQuery.refetch,
    selectedId, selectedSession, selectSession: setManualSelectedId,
    segments, isLoadingSegments: segmentsQuery.isLoading, isFetchingSegments: segmentsQuery.isFetching, segmentsError: segmentsQuery.error, retrySegments: segmentsQuery.refetch,
    hasMore, isLoadingMore, loadMore,
    deletingId: deleteMutation.isPending ? (deleteMutation.variables ?? null) : null, isClearing: clearMutation.isPending,
    exportingId: exportMutation.isPending ? (exportMutation.variables?.sessionId ?? null) : null,
    removeSession, clearAll, exportSession, renameSession, retryingIds, retrySegment,
    favoritePendingId: favoriteMutation.isPending ? (favoriteMutation.variables?.sessionId ?? null) : null, toggleFavorite,
    deletingSegmentId: segmentDeleteMutation.isPending ? (segmentDeleteMutation.variables ?? null) : null, deleteSegment,
  };
}
