import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import {
  clearHistory as clearHistoryApi,
  deleteSession as deleteSessionApi,
  exportSessionMarkdown,
  listSessions,
  sessionSegments,
} from "@/lib/api/history";
import type { SessionSummary, SubtitleSegment } from "@/types";

const SESSIONS_KEY = ["sessions"] as const;
const SEGMENTS_KEY = "session-segments" as const;

const EMPTY_SESSIONS: SessionSummary[] = [];
const EMPTY_SEGMENTS: SubtitleSegment[] = [];

export interface UseHistoryResult {
  sessions: SessionSummary[];
  isLoadingSessions: boolean;
  isFetchingSessions: boolean;
  sessionsError: unknown;
  retrySessions: () => void;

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
  exportSession: (sessionId: number) => Promise<void>;
}

export function useHistory(): UseHistoryResult {
  const queryClient = useQueryClient();
  const [manualSelectedId, setManualSelectedId] = useState<number | null>(null);

  const sessionsQuery = useQuery({
    queryKey: SESSIONS_KEY,
    queryFn: listSessions,
  });
  const sessions = sessionsQuery.data ?? EMPTY_SESSIONS;

  // 列表加载或刷新后自动选中第一条；手动选择仅在会话仍存在时生效。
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
  });
  const segments = segmentsQuery.data ?? EMPTY_SEGMENTS;

  const deleteMutation = useMutation({
    mutationFn: (sessionId: number) => deleteSessionApi(sessionId),
    onSuccess: (_data, sessionId) => {
      setManualSelectedId((current) => (current === sessionId ? null : current));
      queryClient.setQueryData<SessionSummary[]>(SESSIONS_KEY, (previous) =>
        previous ? previous.filter((session) => session.id !== sessionId) : previous,
      );
      queryClient.removeQueries({ queryKey: [SEGMENTS_KEY, sessionId] });
      toast.success("已删除会话");
      void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
  });

  const clearMutation = useMutation({
    mutationFn: clearHistoryApi,
    onSuccess: () => {
      setManualSelectedId(null);
      queryClient.setQueryData<SessionSummary[]>(SESSIONS_KEY, []);
      queryClient.removeQueries({ queryKey: [SEGMENTS_KEY] });
      toast.success("已清空历史记录");
      void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
  });

  const exportMutation = useMutation({
    mutationFn: (sessionId: number) => exportSessionMarkdown(sessionId),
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
    async (sessionId: number): Promise<void> => {
      try {
        const savedPath = await exportSessionAsync(sessionId);
        if (savedPath === null) {
          toast.message("已取消");
        } else {
          toast.success(`已导出到 ${savedPath}`);
        }
      } catch (error) {
        toast.error(`导出失败：${toErrorMessage(error)}`);
      }
    },
    [exportSessionAsync],
  );

  return {
    sessions,
    isLoadingSessions: sessionsQuery.isLoading,
    isFetchingSessions: sessionsQuery.isFetching,
    sessionsError: sessionsQuery.error,
    retrySessions: sessionsQuery.refetch,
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
    exportingId: exportMutation.isPending ? (exportMutation.variables ?? null) : null,
    removeSession,
    clearAll,
    exportSession,
  };
}
