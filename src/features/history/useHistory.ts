import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { onPipelineState, onRetranslateProgress, onSubtitle, onSubtitleInterim, type UnlistenFn } from "@/lib/api/events";
import * as api from "@/lib/api/history";
import { useI18n, type Translate } from "@/lib/i18n";
import type { ExportFormat, ExportVariant, HistoryFilter, SessionSearchResult, SessionSummary, SubtitleSegment } from "@/types";
const SESSIONS_KEY = ["sessions"] as const;
const SEARCH_KEY = "history-search" as const;
const SEGMENTS_KEY = "session-segments" as const;
const AUDIO_KEY = "session-audio" as const;
const SESSION_PAGE_SIZE = 50;
const SEGMENT_PAGE_SIZE = 200;
const LIVE_INVALIDATE_MS = 250;
const EMPTY: never[] = [];
const EMPTY_PAGES: SessionsPageData[] = [];
interface SessionsPageData { items: SessionSummary[]; total: number; hasMore: boolean; nextOffset: number }
type SessionsInfinite = InfiniteData<SessionsPageData, number>;
export type ExportOutcome = "saved" | "cancelled" | "error";
export type DeleteSegmentOutcome = { ok: true } | { ok: false; error: unknown };
export interface UseHistoryOptions { live?: boolean; search?: string; favoritesOnly?: boolean; filter?: HistoryFilter }
export interface UseHistoryResult {
  searching: boolean; sessions: SessionSummary[]; totalSessions: number; searchResults: SessionSearchResult[];
  isLoadingSessions: boolean; isFetchingSessions: boolean; sessionsError: unknown; retrySessions: () => void;
  hasMoreSessions: boolean; isLoadingMoreSessions: boolean; loadMoreSessions: () => Promise<void>;
  isLoadingSearch: boolean; isFetchingSearch: boolean; searchError: unknown; retrySearch: () => void;
  selectedId: number | null; selectedSession: SessionSummary | null; selectSession: (sessionId: number) => void;
  segments: SubtitleSegment[]; isLoadingSegments: boolean; isFetchingSegments: boolean; segmentsError: unknown; retrySegments: () => void;
  hasMore: boolean; isLoadingMore: boolean; loadMore: () => Promise<void>;
  audioPath: string | null; isLoadingAudioPath: boolean; loadAudioPath: (sessionId: number) => Promise<string | null>;
  deletingId: number | null; isClearing: boolean; exportingId: number | null;
  removeSession: (sessionId: number) => Promise<boolean>; clearAll: () => Promise<boolean>; exportSession: (sessionId: number, format: ExportFormat, options?: api.ExportOptions) => Promise<ExportOutcome>;
  exportLibrary: (format: ExportFormat, variant?: ExportVariant) => Promise<ExportOutcome>; isExportingLibrary: boolean;
  updateSegment: (segmentId: number, patch: api.SegmentEditPatch) => Promise<SubtitleSegment | null>;
  cancelRetranslate: (sessionId: number) => Promise<boolean>;
  retranslateSegments: (sessionId: number, segmentIds: number[], force: boolean) => Promise<number | null>;
  renameSession: (sessionId: number, title: string | null) => Promise<boolean>;
  retryingIds: ReadonlySet<number>; retrySegment: (segmentId: number) => Promise<SubtitleSegment | null>;
  retranslatingId: number | null; retranslateSession: (sessionId: number, onlyFailed: boolean) => Promise<number | null>;
  favoritePendingId: number | null; toggleFavorite: (sessionId: number, favorite: boolean) => Promise<boolean>;
  deletingSegmentId: number | null; deleteSegment: (sessionId: number, segmentId: number) => Promise<DeleteSegmentOutcome>;
  deleteSegments: (sessionId: number, segmentIds: number[]) => Promise<number | null>;
  isPruningHistory: boolean; pruneHistory: () => Promise<number | null>;
  isBackingUp: boolean; backupData: () => Promise<ExportOutcome>;
  isRestoring: boolean; restoreBackup: () => Promise<ExportOutcome>;
}
function mapSessionPages(qc: QueryClient, update: (page: SessionsPageData) => SessionsPageData) {
  // 其他页面（如统计页的最近会话）也使用 ["sessions", ...] 前缀，只更新分页查询的数据形状。
  qc.setQueriesData<SessionsInfinite>({ queryKey: SESSIONS_KEY }, (previous) => (previous && Array.isArray(previous.pages) ? { ...previous, pages: previous.pages.map(update) } : previous));
}
function patchSession(qc: QueryClient, sessionId: number, patch: (session: SessionSummary) => SessionSummary) {
  mapSessionPages(qc, (page) => ({ ...page, items: page.items.map((session) => (session.id === sessionId ? patch(session) : session)) }));
  qc.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) => previous?.map((result) => (result.session.id === sessionId ? { ...result, session: patch(result.session) } : result)));
}
function updateSearchResults(qc: QueryClient, update: (result: SessionSearchResult) => SessionSearchResult) {
  qc.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) => previous?.map(update));
}
function refreshSummaries(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: SESSIONS_KEY });
  void qc.invalidateQueries({ queryKey: [SEARCH_KEY] });
}
/** 分页读取会话；收藏筛选时继续向后翻页直到凑满一页收藏或没有更多会话。 */
async function loadSessionsPage(offset: number, limit: number, favoritesOnly: boolean, filter?: HistoryFilter): Promise<SessionsPageData> {
  const first = await api.listSessionsPage(limit, offset, filter);
  if (!favoritesOnly) {
    const nextOffset = offset + first.items.length;
    return { items: first.items, total: first.total, hasMore: first.items.length > 0 && nextOffset < first.total, nextOffset };
  }
  const favorites = first.items.filter((session) => session.favorite);
  let cursor = offset + first.items.length;
  let total = first.total;
  let exhausted = first.items.length === 0 || cursor >= total;
  while (favorites.length < limit && !exhausted) {
    const page = await api.listSessionsPage(limit, cursor, filter);
    total = page.total;
    favorites.push(...page.items.filter((session) => session.favorite));
    cursor += page.items.length;
    exhausted = page.items.length === 0 || cursor >= total;
  }
  return { items: favorites, total, hasMore: cursor < total, nextOffset: cursor };
}
async function attempt<T>(fallback: T, label: string, run: () => Promise<T>, t: Translate): Promise<T> {
  try {
    return await run();
  } catch (error) {
    toast.error(t("{prefix}：{error}", { prefix: t(label), error: toErrorMessage(error) }));
    return fallback;
  }
}
export function useHistory({ live = false, search = "", favoritesOnly = false, filter }: UseHistoryOptions = {}): UseHistoryResult {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [manualSelectedId, setManualSelectedId] = useState<number | null>(null);
  const [hasMoreBySession, setHasMoreBySession] = useState<Record<number, boolean>>({});
  const [loadingMoreId, setLoadingMoreId] = useState<number | null>(null);
  const loadingMoreRef = useRef<Set<number>>(new Set());
  const [retryingIds, setRetryingIds] = useState<Set<number>>(() => new Set());
  const retranslatingRef = useRef<number | null>(null);
  const [retranslatingId, setRetranslatingId] = useState<number | null>(null);
  const trimmedSearch = search.trim();
  const searching = trimmedSearch.length > 0;
  const filterKey = filter === undefined ? "" : JSON.stringify(filter);
  const sessionsQuery = useInfiniteQuery({
    queryKey: [...SESSIONS_KEY, "page", favoritesOnly ? "favorites" : "all", filterKey] as const,
    queryFn: ({ pageParam }) => loadSessionsPage(pageParam, SESSION_PAGE_SIZE, favoritesOnly, filter),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextOffset : undefined),
    refetchOnMount: "always",
  });
  const sessionPages = sessionsQuery.data?.pages ?? EMPTY_PAGES;
  const baseSessions = sessionPages.flatMap((page) => page.items);
  const searchQuery = useQuery({ queryKey: [SEARCH_KEY, trimmedSearch, filterKey], queryFn: () => api.searchHistory(trimmedSearch, filter), enabled: searching });
  const rawSearchResults = searchQuery.data ?? EMPTY;
  const searchResults = !searching ? EMPTY : favoritesOnly ? rawSearchResults.filter((result) => result.session.favorite) : rawSearchResults;
  const sessions = searching ? searchResults.map((result) => result.session) : baseSessions;
  const selectedId = sessions.length === 0 ? null : manualSelectedId !== null && sessions.some((session) => session.id === manualSelectedId) ? manualSelectedId : (sessions[0]?.id ?? null);
  const selectedSession = sessions.find((session) => session.id === selectedId) ?? null;
  // 会话进行中改为事件驱动刷新：字幕/中间结果/管线状态变化后合并到 250ms 内的单次失效。
  useEffect(() => {
    if (!live) return;
    let disposed = false;
    let timer: number | null = null;
    const unlisteners: UnlistenFn[] = [];
    const schedule = () => {
      if (disposed || timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        if (disposed) return;
        void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
        void queryClient.invalidateQueries({ queryKey: [SEARCH_KEY] });
        void queryClient.invalidateQueries({ queryKey: [SEGMENTS_KEY] });
      }, LIVE_INVALIDATE_MS);
    };
    const add = (subscription: Promise<UnlistenFn>) => {
      subscription.then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten))).catch((error: unknown) => console.error("订阅历史刷新事件失败", error));
    };
    add(onSubtitle(schedule));
    add(onPipelineState(schedule));
    add(onSubtitleInterim(schedule));
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [live, queryClient]);
  const segmentsQuery = useQuery({
    queryKey: [SEGMENTS_KEY, selectedId], enabled: selectedId !== null,
    queryFn: async () => {
      const sessionId = selectedId as number;
      const cached = queryClient.getQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId]);
      const limit = cached && cached.length > 0 ? Math.max(cached.length, SEGMENT_PAGE_SIZE) : SEGMENT_PAGE_SIZE;
      const rows = await api.sessionSegments(sessionId, limit, 0);
      if (cached === undefined) setHasMoreBySession((previous) => ({ ...previous, [sessionId]: rows.length === SEGMENT_PAGE_SIZE }));
      return rows;
    },
  });
  const segments = segmentsQuery.data ?? EMPTY;
  const hasMore = selectedId !== null && hasMoreBySession[selectedId] === true;
  const isLoadingMore = selectedId !== null && loadingMoreId === selectedId;
  const audioPathQuery = useQuery({
    queryKey: [AUDIO_KEY, selectedId], enabled: selectedId !== null, staleTime: 30_000,
    queryFn: () => api.sessionAudioPath(selectedId as number),
  });
  const audioPath = selectedId !== null ? (audioPathQuery.data ?? null) : null;
  const loadAudioPath = (sessionId: number) =>
    queryClient.fetchQuery({ queryKey: [AUDIO_KEY, sessionId], queryFn: () => api.sessionAudioPath(sessionId), staleTime: 30_000 });
  const loadMore = async () => {
    if (selectedId === null || loadingMoreRef.current.has(selectedId)) return;
    const sessionId = selectedId;
    const loaded = queryClient.getQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId]) ?? [];
    loadingMoreRef.current.add(sessionId);
    setLoadingMoreId(sessionId);
    try {
      const page = await api.sessionSegments(sessionId, SEGMENT_PAGE_SIZE, loaded.length);
      queryClient.setQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId], (previous) => {
        const base = previous ?? loaded;
        const seen = new Set(base.map((segment) => segment.id));
        return [...base, ...page.filter((segment) => !seen.has(segment.id))];
      });
      setHasMoreBySession((previous) => ({ ...previous, [sessionId]: page.length === SEGMENT_PAGE_SIZE }));
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("加载更多失败"), error: toErrorMessage(error) }));
    } finally {
      loadingMoreRef.current.delete(sessionId);
      setLoadingMoreId((current) => (current === sessionId ? null : current));
    }
  };
  const loadMoreSessions = async () => {
    try {
      await sessionsQuery.fetchNextPage();
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("加载更多会话失败"), error: toErrorMessage(error) }));
    }
  };
  const retrySegment = async (segmentId: number): Promise<SubtitleSegment | null> => {
    setRetryingIds((previous) => new Set(previous).add(segmentId));
    try {
      const updated = await api.retranslateSegment(segmentId);
      queryClient.setQueryData<SubtitleSegment[]>([SEGMENTS_KEY, updated.sessionId], (previous) => previous?.map((segment) => (segment.id === updated.id ? updated : segment)));
      updateSearchResults(queryClient, (result) => result.matches.some((match) => match.id === updated.id) ? { ...result, matches: result.matches.map((match) => (match.id === updated.id ? updated : match)) } : result);
      toast.success(t("已重新翻译"));
      refreshSummaries(queryClient);
      void queryClient.invalidateQueries({ queryKey: [SEGMENTS_KEY] });
      return updated;
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("重新翻译失败"), error: toErrorMessage(error) }));
      return null;
    } finally {
      setRetryingIds((previous) => new Set([...previous].filter((id) => id !== segmentId)));
    }
  };
  const retranslateSession = async (sessionId: number, onlyFailed: boolean): Promise<number | null> => {
    if (retranslatingRef.current !== null) return null;
    retranslatingRef.current = sessionId;
    setRetranslatingId(sessionId);
    const toastId = toast.loading(t("正在重新翻译…"), { description: t("正在准备字幕段…") });
    let unlisten: UnlistenFn | undefined;
    try {
      unlisten = await onRetranslateProgress((payload) => {
        if (payload.sessionId !== sessionId) return;
        toast.loading(t("正在重新翻译…"), { id: toastId, description: t("{done}/{total} 段", { done: payload.done, total: payload.total }) });
      });
      const count = await api.retranslateSession(sessionId, onlyFailed);
      toast.success(t("已重新翻译 {count} 段", { count }), { id: toastId });
      void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
      void queryClient.invalidateQueries({ queryKey: [SEARCH_KEY] });
      void queryClient.invalidateQueries({ queryKey: [SEGMENTS_KEY, sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["usage-stats"] });
      return count;
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("重新翻译会话失败"), error: toErrorMessage(error) }), { id: toastId });
      return null;
    } finally {
      unlisten?.();
      retranslatingRef.current = null;
      setRetranslatingId(null);
    }
  };
  const deleteMutation = useMutation({
    mutationFn: (sessionId: number) => api.deleteSession(sessionId),
    onSuccess: (_data, sessionId) => {
      setManualSelectedId((current) => (current === sessionId ? null : current));
      mapSessionPages(queryClient, (page) => ({ ...page, items: page.items.filter((session) => session.id !== sessionId), total: Math.max(0, page.total - 1) }));
      queryClient.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, (previous) => previous?.filter((result) => result.session.id !== sessionId));
      queryClient.removeQueries({ queryKey: [SEGMENTS_KEY, sessionId] });
      queryClient.removeQueries({ queryKey: [AUDIO_KEY, sessionId] });
      setHasMoreBySession(({ [sessionId]: _removed, ...rest }) => rest);
      toast.success(t("已删除会话"));
      refreshSummaries(queryClient);
    },
  });
  const clearMutation = useMutation({
    mutationFn: () => api.clearHistory(),
    onSuccess: () => {
      setManualSelectedId(null);
      mapSessionPages(queryClient, (page) => ({ ...page, items: [], total: 0, hasMore: false }));
      queryClient.setQueriesData<SessionSearchResult[]>({ queryKey: [SEARCH_KEY] }, []);
      queryClient.removeQueries({ queryKey: [SEGMENTS_KEY] });
      queryClient.removeQueries({ queryKey: [AUDIO_KEY] });
      setHasMoreBySession({});
      toast.success(t("已清空历史记录"));
      refreshSummaries(queryClient);
    },
  });
  const exportMutation = useMutation({ mutationFn: ({ sessionId, format, options }: { sessionId: number; format: ExportFormat; options?: api.ExportOptions }) => api.exportSession(sessionId, format, options) });
  const libraryExportMutation = useMutation({ mutationFn: ({ format, variant }: { format: ExportFormat; variant?: ExportVariant }) => api.exportLibrary(format, variant) });
  const pruneMutation = useMutation({ mutationFn: () => api.pruneHistory() });
  const backupMutation = useMutation({ mutationFn: () => api.backupData() });
  const restoreMutation = useMutation({ mutationFn: () => api.restoreBackup() });
  const favoriteMutation = useMutation({ mutationFn: ({ sessionId, favorite }: { sessionId: number; favorite: boolean }) => api.setSessionFavorite(sessionId, favorite) });
  const segmentDeleteMutation = useMutation({ mutationFn: (segmentId: number) => api.deleteSegment(segmentId) });
  const removeSession = (sessionId: number) => attempt(false, "删除会话失败", () => deleteMutation.mutateAsync(sessionId).then(() => true), t);
  const clearAll = () => attempt(false, "清空历史失败", () => clearMutation.mutateAsync().then(() => true), t);
  const exportSession = (sessionId: number, format: ExportFormat, options?: api.ExportOptions): Promise<ExportOutcome> =>
    attempt<ExportOutcome>("error", "导出失败", async () => {
      const savedPath = await exportMutation.mutateAsync({ sessionId, format, options });
      if (savedPath === null) {
        toast.message(t("已取消"));
        return "cancelled";
      }
      toast.success(t("已导出到 {path}", { path: savedPath }));
      return "saved";
    }, t);
  const exportLibrary = (format: ExportFormat, variant?: ExportVariant): Promise<ExportOutcome> =>
    attempt<ExportOutcome>("error", "导出整库失败", async () => {
      const savedPath = await libraryExportMutation.mutateAsync({ format, variant });
      if (savedPath === null) {
        toast.message(t("已取消"));
        return "cancelled";
      }
      toast.success(t("已导出到 {path}", { path: savedPath }));
      return "saved";
    }, t);
  const pruneHistory = (): Promise<number | null> =>
    attempt<number | null>(null, "清理历史失败", async () => {
      const count = await pruneMutation.mutateAsync();
      toast.success(t("已清理 {count} 条历史会话", { count }));
      void queryClient.invalidateQueries({ queryKey: SESSIONS_KEY });
      void queryClient.invalidateQueries({ queryKey: [SEARCH_KEY] });
      void queryClient.invalidateQueries({ queryKey: [SEGMENTS_KEY] });
      void queryClient.invalidateQueries({ queryKey: ["data-stats"] });
      void queryClient.invalidateQueries({ queryKey: ["usage-stats"] });
      return count;
    }, t);
  const backupData = (): Promise<ExportOutcome> =>
    attempt<ExportOutcome>("error", "备份数据失败", async () => {
      const savedPath = await backupMutation.mutateAsync();
      if (savedPath === null) {
        toast.message(t("已取消"));
        return "cancelled";
      }
      toast.success(t("备份已保存到 {path}", { path: savedPath }));
      return "saved";
    }, t);
  const restoreBackup = (): Promise<ExportOutcome> =>
    attempt<ExportOutcome>("error", "恢复备份失败", async () => {
      const restoredPath = await restoreMutation.mutateAsync();
      if (restoredPath === null) {
        toast.message(t("已取消"));
        return "cancelled";
      }
      toast.success(t("已恢复备份，应用即将重启…"));
      return "saved";
    }, t);
  const toggleFavorite = (sessionId: number, favorite: boolean) =>
    attempt(false, "更新收藏失败", async () => {
      await favoriteMutation.mutateAsync({ sessionId, favorite });
      patchSession(queryClient, sessionId, (session) => ({ ...session, favorite }));
      refreshSummaries(queryClient);
      return true;
    }, t);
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
      toast.success(t("已删除字幕"));
      refreshSummaries(queryClient);
      return { ok: true };
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("删除字幕失败"), error: toErrorMessage(error) }));
      return { ok: false, error };
    }
  };
  const deleteSegments = async (sessionId: number, segmentIds: number[]): Promise<number | null> => {
    try {
      const count = await api.deleteSegments(segmentIds);
      const ids = new Set(segmentIds);
      queryClient.setQueryData<SubtitleSegment[]>([SEGMENTS_KEY, sessionId], (previous) => previous?.filter((segment) => !ids.has(segment.id)));
      patchSession(queryClient, sessionId, (session) => ({ ...session, segmentCount: Math.max(0, session.segmentCount - count) }));
      updateSearchResults(queryClient, (result) => {
        if (result.session.id !== sessionId) return result;
        const matches = result.matches.filter((match) => !ids.has(match.id));
        const removed = result.matches.length - matches.length;
        return {
          ...result,
          session: { ...result.session, segmentCount: Math.max(0, result.session.segmentCount - count) },
          matches,
          matchCount: Math.max(0, result.matchCount - removed),
        };
      });
      toast.success(t("已删除 {count} 段字幕", { count }));
      refreshSummaries(queryClient);
      return count;
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("删除字幕失败"), error: toErrorMessage(error) }));
      return null;
    }
  };
  const updateSegment = async (segmentId: number, patch: api.SegmentEditPatch): Promise<SubtitleSegment | null> => {
    try {
      const updated = await api.updateSegment(segmentId, patch);
      let merged = updated;
      if (patch.speaker !== undefined) {
        const speakerUpdated = await api.updateSegmentSpeaker(segmentId, patch.speaker.trim() || null);
        merged = { ...updated, speaker: speakerUpdated.speaker };
      }
      queryClient.setQueryData<SubtitleSegment[]>([SEGMENTS_KEY, merged.sessionId], (previous) => previous?.map((segment) => (segment.id === merged.id ? merged : segment)));
      updateSearchResults(queryClient, (result) => result.matches.some((match) => match.id === merged.id) ? { ...result, matches: result.matches.map((match) => (match.id === merged.id ? merged : match)) } : result);
      toast.success(t("已保存字幕修改"));
      refreshSummaries(queryClient);
      return merged;
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("保存字幕修改失败"), error: toErrorMessage(error) }));
      return null;
    }
  };
  const cancelRetranslate = async (sessionId: number): Promise<boolean> => {
    try {
      const cancelled = await api.cancelRetranslate(sessionId);
      if (cancelled) toast.message(t("正在取消重译…"));
      return cancelled;
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("取消重译失败"), error: toErrorMessage(error) }));
      return false;
    }
  };
  const retranslateSegments = async (sessionId: number, segmentIds: number[], force: boolean): Promise<number | null> => {
    if (retranslatingRef.current !== null) return null;
    retranslatingRef.current = sessionId;
    setRetranslatingId(sessionId);
    const toastId = toast.loading(t("正在重新翻译…"), { description: t("正在准备字幕段…") });
    let unlisten: UnlistenFn | undefined;
    try {
      unlisten = await onRetranslateProgress((payload) => {
        if (payload.sessionId !== sessionId) return;
        toast.loading(t("正在重新翻译…"), { id: toastId, description: t("{done}/{total} 段", { done: payload.done, total: payload.total }) });
      });
      const count = await api.retranslateSegments(sessionId, segmentIds, force);
      toast.success(t("已重新翻译 {count} 段", { count }), { id: toastId });
      void queryClient.invalidateQueries({ queryKey: [SEGMENTS_KEY, sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["usage-stats"] });
      refreshSummaries(queryClient);
      return count;
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("重新翻译会话失败"), error: toErrorMessage(error) }), { id: toastId });
      return null;
    } finally {
      unlisten?.();
      retranslatingRef.current = null;
      setRetranslatingId(null);
    }
  };
  const renameSession = (sessionId: number, title: string | null): Promise<boolean> =>
    attempt(false, "重命名失败", async () => {
      const normalized = title?.trim() || null;
      await api.renameSession(sessionId, normalized);
      patchSession(queryClient, sessionId, (session) => ({ ...session, title: normalized }));
      toast.success(t(normalized === null ? "已清除会话标题" : "已更新会话标题"));
      refreshSummaries(queryClient);
      return true;
    }, t);
  return {
    searching, sessions, totalSessions: sessionPages[0]?.total ?? 0, searchResults,
    isLoadingSessions: sessionsQuery.isLoading, isFetchingSessions: sessionsQuery.isFetching, sessionsError: sessionsQuery.error, retrySessions: () => void sessionsQuery.refetch(),
    hasMoreSessions: sessionsQuery.hasNextPage ?? false, isLoadingMoreSessions: sessionsQuery.isFetchingNextPage, loadMoreSessions,
    isLoadingSearch: searchQuery.isLoading, isFetchingSearch: searchQuery.isFetching, searchError: searchQuery.error, retrySearch: () => void searchQuery.refetch(),
    selectedId, selectedSession, selectSession: setManualSelectedId,
    segments, isLoadingSegments: segmentsQuery.isLoading, isFetchingSegments: segmentsQuery.isFetching, segmentsError: segmentsQuery.error, retrySegments: () => void segmentsQuery.refetch(),
    hasMore, isLoadingMore, loadMore,
    audioPath, isLoadingAudioPath: audioPathQuery.isLoading, loadAudioPath,
    deletingId: deleteMutation.isPending ? (deleteMutation.variables ?? null) : null, isClearing: clearMutation.isPending,
    exportingId: exportMutation.isPending ? (exportMutation.variables?.sessionId ?? null) : null,
    removeSession, clearAll, exportSession, exportLibrary, isExportingLibrary: libraryExportMutation.isPending,
    renameSession, retryingIds, retrySegment, retranslatingId, retranslateSession, updateSegment, cancelRetranslate, retranslateSegments,
    favoritePendingId: favoriteMutation.isPending ? (favoriteMutation.variables?.sessionId ?? null) : null, toggleFavorite,
    deletingSegmentId: segmentDeleteMutation.isPending ? (segmentDeleteMutation.variables ?? null) : null, deleteSegment, deleteSegments,
    isPruningHistory: pruneMutation.isPending, pruneHistory,
    isBackingUp: backupMutation.isPending, backupData,
    isRestoring: restoreMutation.isPending, restoreBackup,
  };
}
