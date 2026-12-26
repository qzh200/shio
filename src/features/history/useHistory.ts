import { useCallback, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import {
  clearHistory as clearHistoryApi,
  deleteSegment as deleteSegmentApi,
  deleteSession as deleteSessionApi,
  exportSession as exportSessionApi,
  listSessions,
  renameSession as renameSessionApi,
  retranslateSegment as retranslateSegmentApi,
  searchHistory,
  sessionSegments,
  setSessionFavorite as setSessionFavoriteApi,
} from "@/lib/api/history";
import type {
  ExportFormat,
  SessionSearchResult,
  SessionSummary,
  SubtitleSegment,
} from "@/types";

const SESSIONS_KEY = ["sessions"] as const;
const SEARCH_KEY = "history-search" as const;
const SEGMENTS_KEY = "session-segments" as const;
const LIVE_REFETCH_MS = 1500;
const PAGE_SIZE = 200;

const EMPTY_SESSIONS: SessionSummary[] = [];
const EMPTY_SEARCH_RESULTS: SessionSearchResult[] = [];
const EMPTY_SEGMENTS: SubtitleSegment[] = [];

export type ExportOutcome = "saved" | "cancelled" | "error";

export interface UseHistoryOptions {
  /** 会话进行中时按 1.5s 周期刷新会话列表、搜索结果与当前字幕。 */
  live?: boolean;
  /** 已防抖的全文搜索关键字；空白表示浏览全部会话。 */
  search?: string;
  /** 仅展示已收藏会话；同时作用于会话列表与搜索结果。 */
  favoritesOnly?: boolean;
}

export type DeleteSegmentOutcome = { ok: true } | { ok: false; error: unknown };

export interface UseHistoryResult {
  searching: boolean;
  /** 当前列表展示的会话（搜索时为命中的会话，否则为全部会话）。 */
  sessions: SessionSummary[];
  totalSessions: number;
  searchResults: SessionSearchResult[];

  isLoadingSessions: boolean;
  isFetchingSessions: boolean;
  sessionsError: unknown;
  retrySessions: () => void;

  isLoadingSearch: boolean;
  isFetchingSearch: boolean;
  searchError: unknown;
  retrySearch: () => void;

  selectedId: number | null;
  selectedSession: SessionSummary | null;
  selectSession: (sessionId: number) => void;

  segments: SubtitleSegment[];
  isLoadingSegments: boolean;
  isFetchingSegments: boolean;
  segmentsError: unknown;
  retrySegments: () => void;
  /** 当前详情列表是否已加载完整页，可继续加载下一页。 */
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMore: () => Promise<void>;

  deletingId: number | null;
  isClearing: boolean;
  exportingId: number | null;

  removeSession: (sessionId: number) => Promise<boolean>;
  clearAll: () => Promise<boolean>;
  exportSession: (sessionId: number, format: ExportFormat) => Promise<ExportOutcome>;
  renameSession: (sessionId: number, title: string | null) => Promise<boolean>;
  retryingIds: ReadonlySet<number>;
  /** 重新翻译单条失败字幕；成功后就地替换详情与搜索命中缓存并返回新字幕。 */
  retrySegment: (segmentId: number) => Promise<SubtitleSegment | null>;

  /** 正在更新收藏状态的会话 id。 */
  favoritePendingId: number | null;
  /** 收藏 / 取消收藏会话；成功后就地更新列表与搜索缓存并失效重取。 */
  toggleFavorite: (sessionId: number, favorite: boolean) => Promise<boolean>;

  /** 正在删除的字幕段 id。 */
  deletingSegmentId: number | null;
  /** 删除单条字幕；成功后就地从详情与搜索缓存移除并失效会话列表与搜索。 */
  deleteSegment: (sessionId: number, segmentId: number) => Promise<DeleteSegmentOutcome>;
}

export function useHistory(
  { live = false, search = "", favoritesOnly = false }: UseHistoryOptions = {},
): UseHistoryResult {
  const queryClient = useQueryClient();
  const [manualSelectedId, setManualSelectedId] = useState<number | null>(null);
  const [hasMoreBySession, setHasMoreBySession] = useState<Record<number, boolean>>({});
  const [loadingMoreId, setLoadingMoreId] = useState<number | null>(null);
  const loadingMoreRef = useRef<Set<number>>(new Set());
  const [retryingIds, setRetryingIds] = useState<Set<number>>(() => new Set());
  const trimmedSearch = search.trim();
  const searching = trimmedSearch.length > 0;
  const refetchInterval = live ? LIVE_REFETCH_MS : false;

  const sessionsQuery = useQuery({
    queryKey: SESSIONS_KEY,
    queryFn: listSessions,
    refetchInterval,
  });
  const baseSessions = sessionsQuery.data ?? EMPTY_SESSIONS;

  const searchQuery = useQuery({
    queryKey: [SEARCH_KEY, trimmedSearch],
    queryFn: () => searchHistory(trimmedSearch),
    enabled: searching,
    refetchInterval: searching ? refetchInterval : false,
  });
  const searchResults = useMemo(() => {
    if (!searching) return EMPTY_SEARCH_RESULTS;
    const raw = searchQuery.data ?? EMPTY_SEARCH_RESULTS;
    return favoritesOnly ? raw.filter((result) => result.session.favorite) : raw;
  }, [favoritesOnly, searchQuery.data, searching]);

  const sessions = useMemo(
    () =>
      searching
        ? searchResults.map((result) => result.session)
        : favoritesOnly
          ? baseSessions.filter((session) => session.favorite)
          : baseSessions,
    [baseSessions, favoritesOnly, searching, searchResults],
  );

  // 列表加载、搜索或刷新后自动选中第一条；手动选择仅在会话仍存在于当前列表时生效。
  const selectedId = useMemo(() => {
    if (sessions.length === 0) return null;
    if (manualSelectedId !== null && sessions.some((session) => session.id === manualSelectedId)) {
      return manualSelectedId;
    }
    return sessions[0]?.id ?? null;
  }, [sessions, manualSelectedId]);

  const selectedSession = useMemo(
    () => sessions.find((session) => session.id === selectedId) ?? null,
    [sessions, selectedId],
  );

  const segmentsQuery = useQuery({
    queryKey: [SEGMENTS_KEY, selectedId],
    queryFn: async () => {
      const sessionId = selectedId as number;
      const cached = queryClient.getQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId]);
      // 首次加载固定取第一页；运行中轮询/失效重取刷新已加载范围（offset 0），
      // 已加载不足一页时仍按整页请求，以便新产生的字幕实时出现。
      const limit =
        cached && cached.length > 0 ? Math.max(cached.length, PAGE_SIZE) : PAGE_SIZE;
      const rows = await sessionSegments(sessionId, limit, 0);
      if (cached === undefined) {
        const hasMore = rows.length === PAGE_SIZE;
        setHasMoreBySession((previous) =>
          previous[sessionId] === hasMore ? previous : { ...previous, [sessionId]: hasMore },
        );
      }
      return rows;
    },
    enabled: selectedId !== null,
    refetchInterval,
  });
  const segments = segmentsQuery.data ?? EMPTY_SEGMENTS;

  const hasMore = selectedId !== null && hasMoreBySession[selectedId] === true;
  const isLoadingMore = selectedId !== null && loadingMoreId === selectedId;

  const loadMore = useCallback(async () => {
    if (selectedId === null || loadingMoreRef.current.has(selectedId)) return;
    const sessionId = selectedId;
    const loaded = queryClient.getQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId]) ?? [];
    loadingMoreRef.current.add(sessionId);
    setLoadingMoreId(sessionId);
    try {
      const page = await sessionSegments(sessionId, PAGE_SIZE, loaded.length);
      queryClient.setQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId], (previous) => {
        const base = previous ?? loaded;
        const seen = new Set(base.map((segment) => segment.id));
        const appended = page.filter((segment) => !seen.has(segment.id));
        return appended.length === 0 ? base : [...base, ...appended];
      });
      setHasMoreBySession((previous) => ({
        ...previous,
        [sessionId]: page.length === PAGE_SIZE,
      }));
    } catch (error) {
      toast.error(`加载更多失败：${toErrorMessage(error)}`);
    } finally {
      loadingMoreRef.current.delete(sessionId);
      setLoadingMoreId((current) => (current === sessionId ? null : current));
    }
  }, [queryClient, selectedId]);

  const retrySegment = useCallback(
    async (segmentId: number): Promise<SubtitleSegment | null> => {
      setRetryingIds((previous) => {
        const next = new Set(previous);
        next.add(segmentId);
        return next;
      });
      try {
        const updated = await retranslateSegmentApi(segmentId);
        queryClient.setQueryData<SubtitleSegment[]>(
          [SEGMENTS_KEY, updated.sessionId],
          (previous) =>
            previous
              ? previous.map((segment) => (segment.id === updated.id ? updated : segment))
              : previous,
        );
        queryClient.setQueriesData<SessionSearchResult[]>(
          { queryKey: [SEARCH_KEY] },
          (previous) =>
            previous
              ? previous.map((result) =>
                  result.matches.some((match) => match.id === updated.id)
                    ? {
                        ...result,
                        matches: result.matches.map((match) =>
                          match.id === updated.id ? updated : match,
                        ),
                      }
                    : result,
                )
              : previous,
        );
        toast.success("已重新翻译");
        void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
        void queryClient.invalidateQueries({ queryKey: [SEARCH_KEY] });
        void queryClient.invalidateQueries({ queryKey: [SEGMENTS_KEY] });
        return updated;
      } catch (error) {
        toast.error(`重新翻译失败：${toErrorMessage(error)}`);
        return null;
      } finally {
        setRetryingIds((previous) => {
          if (!previous.has(segmentId)) return previous;
          const next = new Set(previous);
          next.delete(segmentId);
          return next;
        });
      }
    },
    [queryClient],
  );

  const deleteMutation = useMutation({
    mutationFn: (sessionId: number) => deleteSessionApi(sessionId),
    onSuccess: (_data, sessionId) => {
      setManualSelectedId((current) => (current === sessionId ? null : current));
      queryClient.setQueryData<SessionSummary[]>(SESSIONS_KEY, (previous) =>
        previous ? previous.filter((session) => session.id !== sessionId) : previous,
      );
      queryClient.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) =>
        previous ? previous.filter((result) => result.session.id !== sessionId) : previous,
      );
      queryClient.removeQueries({ queryKey: [SEGMENTS_KEY, sessionId] });
      setHasMoreBySession((previous) => {
        if (!(sessionId in previous)) return previous;
        const next = { ...previous };
        delete next[sessionId];
        return next;
      });
      toast.success("已删除会话");
      void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
      void queryClient.invalidateQueries({ queryKey: [SEARCH_KEY] });
    },
  });

  const clearMutation = useMutation({
    mutationFn: clearHistoryApi,
    onSuccess: () => {
      setManualSelectedId(null);
      queryClient.setQueryData<SessionSummary[]>(SESSIONS_KEY, []);
      queryClient.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, []);
      queryClient.removeQueries({ queryKey: [SEGMENTS_KEY] });
      setHasMoreBySession({});
      toast.success("已清空历史记录");
      void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
      void queryClient.invalidateQueries({ queryKey: [SEARCH_KEY] });
    },
  });

  const exportMutation = useMutation({
    mutationFn: ({ sessionId, format }: { sessionId: number; format: ExportFormat }) =>
      exportSessionApi(sessionId, format),
  });

  const renameMutation = useMutation({
    mutationFn: ({ sessionId, title }: { sessionId: number; title: string | null }) =>
      renameSessionApi(sessionId, title),
  });

  const { mutateAsync: deleteSessionAsync } = deleteMutation;
  const removeSession = useCallback(
    async (sessionId: number): Promise<boolean> => {
      try {
        await deleteSessionAsync(sessionId);
        return true;
      } catch (error) {
        toast.error(`删除会话失败：${toErrorMessage(error)}`);
        return false;
      }
    },
    [deleteSessionAsync],
  );

  const { mutateAsync: clearHistoryAsync } = clearMutation;
  const clearAll = useCallback(async (): Promise<boolean> => {
    try {
      await clearHistoryAsync();
      return true;
    } catch (error) {
      toast.error(`清空历史失败：${toErrorMessage(error)}`);
      return false;
    }
  }, [clearHistoryAsync]);

  const { mutateAsync: exportSessionAsync } = exportMutation;
  const exportSession = useCallback(
    async (sessionId: number, format: ExportFormat): Promise<ExportOutcome> => {
      try {
        const savedPath = await exportSessionAsync({ sessionId, format });
        if (savedPath === null) {
          toast.message("已取消");
          return "cancelled";
        }
        toast.success(`已导出到 ${savedPath}`);
        return "saved";
      } catch (error) {
        toast.error(`导出失败：${toErrorMessage(error)}`);
        return "error";
      }
    },
    [exportSessionAsync],
  );

  const favoriteMutation = useMutation({
    mutationFn: ({ sessionId, favorite }: { sessionId: number; favorite: boolean }) =>
      setSessionFavoriteApi(sessionId, favorite),
  });
  const { mutateAsync: favoriteAsync } = favoriteMutation;
  const toggleFavorite = useCallback(
    async (sessionId: number, favorite: boolean): Promise<boolean> => {
      try {
        await favoriteAsync({ sessionId, favorite });
        queryClient.setQueryData<SessionSummary[]>(SESSIONS_KEY, (previous) =>
          previous
            ? previous.map((session) =>
                session.id === sessionId ? { ...session, favorite } : session,
              )
            : previous,
        );
        queryClient.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) =>
          previous
            ? previous.map((result) =>
                result.session.id === sessionId
                  ? { ...result, session: { ...result.session, favorite } }
                  : result,
              )
            : previous,
        );
        void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
        void queryClient.invalidateQueries({ queryKey: [SEARCH_KEY] });
        return true;
      } catch (error) {
        toast.error(`更新收藏失败：${toErrorMessage(error)}`);
        return false;
      }
    },
    [favoriteAsync, queryClient],
  );

  const segmentDeleteMutation = useMutation({
    mutationFn: (segmentId: number) => deleteSegmentApi(segmentId),
  });
  const { mutateAsync: deleteSegmentAsync } = segmentDeleteMutation;
  const deleteSegment = useCallback(
    async (sessionId: number, segmentId: number): Promise<DeleteSegmentOutcome> => {
      try {
        await deleteSegmentAsync(segmentId);
        queryClient.setQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId], (previous) =>
          previous ? previous.filter((segment) => segment.id !== segmentId) : previous,
        );
        queryClient.setQueryData<SessionSummary[]>(SESSIONS_KEY, (previous) =>
          previous
            ? previous.map((session) =>
                session.id === sessionId
                  ? { ...session, segmentCount: Math.max(0, session.segmentCount - 1) }
                  : session,
              )
            : previous,
        );
        queryClient.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) =>
          previous
            ? previous.map((result) => {
                if (result.session.id !== sessionId) return result;
                const hadMatch = result.matches.some((match) => match.id === segmentId);
                return {
                  ...result,
                  session: {
                    ...result.session,
                    segmentCount: Math.max(0, result.session.segmentCount - 1),
                  },
                  matches: hadMatch
                    ? result.matches.filter((match) => match.id !== segmentId)
                    : result.matches,
                  matchCount: hadMatch ? Math.max(0, result.matchCount - 1) : result.matchCount,
                };
              })
            : previous,
        );
        toast.success("已删除字幕");
        void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
        void queryClient.invalidateQueries({ queryKey: [SEARCH_KEY] });
        return { ok: true };
      } catch (error) {
        toast.error(`删除字幕失败：${toErrorMessage(error)}`);
        return { ok: false, error };
      }
    },
    [deleteSegmentAsync, queryClient],
  );

  const { mutateAsync: renameSessionAsync } = renameMutation;
  const renameSession = useCallback(
    async (sessionId: number, title: string | null): Promise<boolean> => {
      const trimmed = title?.trim() ?? "";
      const normalized = trimmed === "" ? null : trimmed;
      try {
        await renameSessionAsync({ sessionId, title: normalized });
        queryClient.setQueryData<SessionSummary[]>(SESSIONS_KEY, (previous) =>
          previous
            ? previous.map((session) =>
                session.id === sessionId ? { ...session, title: normalized } : session,
              )
            : previous,
        );
        queryClient.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) =>
          previous
            ? previous.map((result) =>
                result.session.id === sessionId
                  ? { ...result, session: { ...result.session, title: normalized } }
                  : result,
              )
            : previous,
        );
        toast.success(normalized === null ? "已清除会话标题" : "已更新会话标题");
        void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
        void queryClient.invalidateQueries({ queryKey: [SEARCH_KEY] });
        return true;
      } catch (error) {
        toast.error(`重命名失败：${toErrorMessage(error)}`);
        return false;
      }
    },
    [renameSessionAsync, queryClient],
  );

  return {
    searching,
    sessions,
    totalSessions: baseSessions.length,
    searchResults,
    isLoadingSessions: sessionsQuery.isLoading,
    isFetchingSessions: sessionsQuery.isFetching,
    sessionsError: sessionsQuery.error,
    retrySessions: sessionsQuery.refetch,
    isLoadingSearch: searchQuery.isLoading,
    isFetchingSearch: searchQuery.isFetching,
    searchError: searchQuery.error,
    retrySearch: searchQuery.refetch,
    selectedId,
    selectedSession,
    selectSession: setManualSelectedId,
    segments,
    isLoadingSegments: segmentsQuery.isLoading,
    isFetchingSegments: segmentsQuery.isFetching,
    segmentsError: segmentsQuery.error,
    retrySegments: segmentsQuery.refetch,
    hasMore,
    isLoadingMore,
    loadMore,
    deletingId: deleteMutation.isPending ? (deleteMutation.variables ?? null) : null,
    isClearing: clearMutation.isPending,
    exportingId: exportMutation.isPending
      ? (exportMutation.variables?.sessionId ?? null)
      : null,
    removeSession,
    clearAll,
    exportSession,
    renameSession,
    retryingIds,
    retrySegment,
    favoritePendingId: favoriteMutation.isPending
      ? (favoriteMutation.variables?.sessionId ?? null)
      : null,
    toggleFavorite,
    deletingSegmentId: segmentDeleteMutation.isPending
      ? (segmentDeleteMutation.variables ?? null)
      : null,
    deleteSegment,
  };
}
