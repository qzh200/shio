import type {
  ExportFormat, ExportVariant, SessionPage, SessionSearchResult, SessionSummary, SubtitleSegment, TranslationMemoryEntry, UsageStats,
} from "@/types";
import { invoke } from "@tauri-apps/api/core";
export interface SegmentEditPatch { original?: string; translated?: string; translatedSecondary?: string; translatedExtra?: string[] }
export const listSessionsPage = (limit: number, offset: number, favoriteOnly?: boolean) => invoke<SessionPage>("list_sessions_page", { limit, offset, ...(favoriteOnly ? { favoriteOnly } : {}) });
export const sessionSegments = (sessionId: number, limit?: number, offset?: number) => limit === undefined ? invoke<SubtitleSegment[]>("session_segments", { sessionId }) : invoke<SubtitleSegment[]>("session_segments", { sessionId, limit, offset: offset ?? 0 });
export const retranslateSegment = (segmentId: number) => invoke<SubtitleSegment>("retranslate_segment", { segmentId }); export const retranslateSession = (sessionId: number, onlyFailed: boolean) => invoke<number>("retranslate_session", { sessionId, onlyFailed });
export const retranslateSegments = (sessionId: number, segmentIds: number[], force: boolean) => invoke<number>("retranslate_segments", { sessionId, segmentIds, force }); export const cancelRetranslate = (sessionId: number) => invoke<boolean>("cancel_retranslate", { sessionId });
export const updateSegment = (segmentId: number, patch: SegmentEditPatch) => invoke<SubtitleSegment>("update_segment", { segmentId, ...patch }); export const deleteSession = (sessionId: number) => invoke<void>("delete_session", { sessionId });
export const clearHistory = () => invoke<void>("clear_history"); export const searchHistory = (query: string) => invoke<SessionSearchResult[]>("search_history", { query });
export const renameSession = (sessionId: number, title: string | null) => invoke<void>("rename_session", { sessionId, title });
export const exportSession = (sessionId: number, format: ExportFormat, variant?: ExportVariant) => invoke<string | null>("export_session", { sessionId, format, ...(variant ? { variant } : {}) });
export const exportLiveSubtitles = (startedAtMs: number, segments: readonly SubtitleSegment[], format: "srt" | "txt") => invoke<string | null>("export_live_subtitles", { startedAtMs, segments, format });
export const retryLiveSegments = (sessionId: number, selection?: { segmentIds: number[] } | { segments: SubtitleSegment[] }) => invoke<SubtitleSegment[]>("retry_live_segments", { sessionId, ...selection });
export const setSessionFavorite = (sessionId: number, favorite: boolean) => invoke<void>("set_session_favorite", { sessionId, favorite }); export const deleteSegment = (segmentId: number) => invoke<void>("delete_segment", { segmentId });
export const deleteSessions = (ids: number[]) => invoke<number>("delete_sessions", { ids }); export const deleteSegments = (ids: number[]) => invoke<number>("delete_segments", { ids });
export const exportSessions = (ids: number[], format: ExportFormat, variant?: ExportVariant) => variant === undefined ? invoke<string | null>("export_sessions", { ids, format }) : invoke<string | null>("export_sessions", { ids, format, variant });
export const listTranslationMemory = () => invoke<TranslationMemoryEntry[]>("list_translation_memory"); export const deleteTranslationMemory = (id: number) => invoke<void>("delete_translation_memory", { id });
export const clearTranslationMemory = () => invoke<number>("clear_translation_memory"); export const usageStats = (days: number) => invoke<UsageStats>("usage_stats", { days });
export const backupData = (passphrase?: string) => passphrase ? invoke<string | null>("backup_data", { passphrase }) : invoke<string | null>("backup_data"); export const restoreBackup = (passphrase?: string) => passphrase ? invoke<string | null>("restore_backup", { passphrase }) : invoke<string | null>("restore_backup");
export const sessionAudioPath = (sessionId: number) => invoke<string | null>("session_audio_path", { sessionId }); export const lastOpenSession = () => invoke<SessionSummary | null>("last_open_session"); export const endOpenSession = () => invoke<void>("end_open_session");
