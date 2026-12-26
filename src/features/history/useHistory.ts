import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import {
  clearHistory as clearHistoryApi,
  deleteSession as deleteSessionApi,
  exportSession as exportSessionApi,
  listSessions,
  renameSession as renameSessionApi,
  searchHistory,
  sessionSegments,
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

const EMPTY_SESSIONS: SessionSummary[] = [];
const EMPTY_SEARCH_RESULTS: SessionSearchResult[] = [];
const EMPTY_SEGMENTS: SubtitleSegment[] = [];

export type ExportOutcome = "saved" | "cancelled" | "error";

export interface UseHistoryOptions {
  /** 会话进行中时按 1.5s 周期刷新会话列表、搜索结果与当前字幕。 */
  live?: boolean;
  /** 已防抖的全文搜索关键字；空白表示浏览全部会话。 */
  search?: string;
}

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

  deletingId: number | null;
  isClearing: boolean;
  exportingId: number | null;

  removeSession: (sessionId: number) => Promise<boolean>;
  clearAll: () => Promise<boolean>;
  exportSession: (sessionId: number, format: ExportFormat) => Promise<ExportOutcome>;
  renameSession: (sessionId: number, title: string | null) => Promise<boolean>;
}

export function useHistory(
  { live = false, search = "" }: UseHistoryOptions = {},
): UseHistoryResult {
  const queryClient = useQueryClient();
  const [manualSelectedId, setManualSelectedId] = useState<number | null>(null);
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
  const searchResults = searching
    ? (searchQuery.data ?? EMPTY_SEARCH_RESULTS)
    : EMPTY_SEARCH_RESULTS;

  const sessions = useMemo(
    () => (searching ? searchResults.map((result) => result.session) : baseSessions),
    [searching, searchResults, baseSessions],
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
    queryFn: () => sessionSegments(selectedId as number),
    enabled: selectedId !== null,
    refetchInterval,
  });
  const segments = segmentsQuery.data ?? EMPTY_SEGMENTS;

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
    deletingId: deleteMutation.isPending ? (deleteMutation.variables ?? null) : null,
    isClearing: clearMutation.isPending,
    exportingId: exportMutation.isPending
      ? (exportMutation.variables?.sessionId ?? null)
      : null,
    removeSession,
    clearAll,
    exportSession,
    renameSession,
  };
}
