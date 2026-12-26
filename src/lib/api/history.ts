import type {
  ExportFormat,
  SessionDiagnostics,
  SessionPage,
  SessionSearchResult,
  SessionSummary,
  SubtitleSegment,
  UsageStats,
} from "@/types";
import { invoke } from "@tauri-apps/api/core";
export const listSessionsPage = (limit: number, offset: number) =>
  invoke<SessionPage>("list_sessions_page", { limit, offset });
export const sessionSegments = (sessionId: number, limit?: number, offset?: number) =>
  limit === undefined
    ? invoke<SubtitleSegment[]>("session_segments", { sessionId })
    : invoke<SubtitleSegment[]>("session_segments", { sessionId, limit, offset: offset ?? 0 });
export const retranslateSegment = (segmentId: number) =>
  invoke<SubtitleSegment>("retranslate_segment", { segmentId });
export const retranslateSession = (sessionId: number, onlyFailed: boolean) =>
  invoke<number>("retranslate_session", { sessionId, onlyFailed });
export const deleteSession = (sessionId: number) => invoke<void>("delete_session", { sessionId });
export const clearHistory = () => invoke<void>("clear_history");
export const searchHistory = (query: string) => invoke<SessionSearchResult[]>("search_history", { query });
export const renameSession = (sessionId: number, title: string | null) =>
  invoke<void>("rename_session", { sessionId, title });
export const exportSession = (sessionId: number, format: ExportFormat) =>
  invoke<string | null>("export_session", { sessionId, format });
export const exportLibrary = (format: ExportFormat) =>
  invoke<string | null>("export_library", { format });
export const setSessionFavorite = (sessionId: number, favorite: boolean) =>
  invoke<void>("set_session_favorite", { sessionId, favorite });
export const deleteSegment = (segmentId: number) => invoke<void>("delete_segment", { segmentId });
export const usageStats = (days: number) => invoke<UsageStats>("usage_stats", { days });
export const sessionDiagnostics = (sessionId: number) =>
  invoke<SessionDiagnostics>("session_diagnostics", { sessionId });
export const pruneHistory = () => invoke<number>("prune_history");
export const backupData = () => invoke<string | null>("backup_data");
export const restoreBackup = () => invoke<string | null>("restore_backup");
export const sessionAudioPath = (sessionId: number) =>
  invoke<string | null>("session_audio_path", { sessionId });
export const lastOpenSession = () => invoke<SessionSummary | null>("last_open_session");
export const endOpenSession = () => invoke<void>("end_open_session");
