import type { ExportFormat, SessionSearchResult, SessionSummary, SubtitleSegment } from "@/types";
import { invoke } from "@tauri-apps/api/core";
export const listSessions = () => invoke<SessionSummary[]>("list_sessions");
export const sessionSegments = (sessionId: number, limit?: number, offset?: number) =>
  limit === undefined
    ? invoke<SubtitleSegment[]>("session_segments", { sessionId })
    : invoke<SubtitleSegment[]>("session_segments", { sessionId, limit, offset: offset ?? 0 });
export const retranslateSegment = (segmentId: number) =>
  invoke<SubtitleSegment>("retranslate_segment", { segmentId });
export const deleteSession = (sessionId: number) => invoke<void>("delete_session", { sessionId });
export const clearHistory = () => invoke<void>("clear_history");
export const searchHistory = (query: string) => invoke<SessionSearchResult[]>("search_history", { query });
export const renameSession = (sessionId: number, title: string | null) =>
  invoke<void>("rename_session", { sessionId, title });
export const exportSession = (sessionId: number, format: ExportFormat) =>
  invoke<string | null>("export_session", { sessionId, format });
export const setSessionFavorite = (sessionId: number, favorite: boolean) =>
  invoke<void>("set_session_favorite", { sessionId, favorite });
export const deleteSegment = (segmentId: number) => invoke<void>("delete_segment", { segmentId });
