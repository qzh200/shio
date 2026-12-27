import type {
  Bookmark,
  ExportFormat,
  ExportVariant,
  GlossaryCandidate,
  HistoryFilter,
  SessionDiagnostics,
  SessionPage,
  SessionSearchResult,
  SessionSummary,
  SubtitleSegment,
  SummaryResult,
  TranslationMemoryEntry,
  UsageReport,
  UsageStats,
  VoiceprintInfo,
} from "@/types";
import { invoke } from "@tauri-apps/api/core";

export interface SegmentEditPatch {
  original?: string;
  translated?: string;
  translatedSecondary?: string;
  translatedExtra?: string[];
  speaker?: string;
}
export interface ExportOptions {
  variant?: ExportVariant;
  startMs?: number;
  endMs?: number;
}
export type ImportFormat = "srt" | "vtt" | "json";
export type UsageReportFormat = "csv" | "json";

/** 过滤条件为空时不下发 filter 字段，保持与旧调用一致的 invoke 参数。 */
function hasFilter(filter?: HistoryFilter): filter is HistoryFilter {
  if (!filter) return false;
  return filter.tags.length > 0 || Boolean(filter.from) || Boolean(filter.to) || Boolean(filter.language) || Boolean(filter.speaker);
}

export const listSessionsPage = (limit: number, offset: number, filter?: HistoryFilter) =>
  hasFilter(filter)
    ? invoke<SessionPage>("list_sessions_page", { limit, offset, filter })
    : invoke<SessionPage>("list_sessions_page", { limit, offset });
export const sessionSegments = (sessionId: number, limit?: number, offset?: number) =>
  limit === undefined
    ? invoke<SubtitleSegment[]>("session_segments", { sessionId })
    : invoke<SubtitleSegment[]>("session_segments", { sessionId, limit, offset: offset ?? 0 });
export const retranslateSegment = (segmentId: number) =>
  invoke<SubtitleSegment>("retranslate_segment", { segmentId });
export const retranslateSession = (sessionId: number, onlyFailed: boolean) =>
  invoke<number>("retranslate_session", { sessionId, onlyFailed });
export const retranslateSegments = (sessionId: number, segmentIds: number[], force: boolean) =>
  invoke<number>("retranslate_segments", { sessionId, segmentIds, force });
export const cancelRetranslate = (sessionId: number) =>
  invoke<boolean>("cancel_retranslate", { sessionId });
export const updateSegment = (segmentId: number, patch: SegmentEditPatch) =>
  invoke<SubtitleSegment>("update_segment", { segmentId, ...patch });
export const deleteSession = (sessionId: number) => invoke<void>("delete_session", { sessionId });
export const clearHistory = () => invoke<void>("clear_history");
export const searchHistory = (query: string, filter?: HistoryFilter) =>
  hasFilter(filter)
    ? invoke<SessionSearchResult[]>("search_history", { query, filter })
    : invoke<SessionSearchResult[]>("search_history", { query });
export const renameSession = (sessionId: number, title: string | null) =>
  invoke<void>("rename_session", { sessionId, title });
export const exportSession = (sessionId: number, format: ExportFormat, options?: ExportOptions) => {
  const args: Record<string, unknown> = { sessionId, format };
  if (options?.variant !== undefined) args.variant = options.variant;
  if (options?.startMs !== undefined) args.startMs = options.startMs;
  if (options?.endMs !== undefined) args.endMs = options.endMs;
  return invoke<string | null>("export_session", args);
};
export const exportLibrary = (format: ExportFormat, variant?: ExportVariant) =>
  variant !== undefined
    ? invoke<string | null>("export_library", { format, variant })
    : invoke<string | null>("export_library", { format });
export const setSessionFavorite = (sessionId: number, favorite: boolean) =>
  invoke<void>("set_session_favorite", { sessionId, favorite });
export const deleteSegment = (segmentId: number) => invoke<void>("delete_segment", { segmentId });
export const deleteSessions = (ids: number[]) => invoke<number>("delete_sessions", { ids });
export const deleteSegments = (ids: number[]) => invoke<number>("delete_segments", { ids });
export const setSessionsTags = (ids: number[], tags: string[]) =>
  invoke<number>("set_sessions_tags", { ids, tags });
export const replaceInSession = (
  sessionId: number,
  query: string,
  replacement: string,
  fields: "original" | "translated" | "both",
) => invoke<number>("replace_in_session", { sessionId, query, replacement, fields });
export const updateSegmentSpeaker = (segmentId: number, speaker: string | null) =>
  invoke<SubtitleSegment>("update_segment_speaker", { segmentId, speaker });
export const exportSessions = (ids: number[], format: ExportFormat, variant?: ExportVariant) =>
  variant !== undefined
    ? invoke<string | null>("export_sessions", { ids, format, variant })
    : invoke<string | null>("export_sessions", { ids, format });
export const listTranslationMemory = () =>
  invoke<TranslationMemoryEntry[]>("list_translation_memory");
export const deleteTranslationMemory = (id: number) =>
  invoke<void>("delete_translation_memory", { id });
export const clearTranslationMemory = () => invoke<number>("clear_translation_memory");
export const usageStats = (days: number) => invoke<UsageStats>("usage_stats", { days });
export const usageReport = (days: number) => invoke<UsageReport>("usage_report", { days });
export const exportUsageReport = (format: UsageReportFormat) =>
  invoke<string | null>("export_usage_report", { format });
export const sessionDiagnostics = (sessionId: number) =>
  invoke<SessionDiagnostics>("session_diagnostics", { sessionId });
export const pruneHistory = () => invoke<number>("prune_history");
export const backupData = (passphrase?: string) =>
  passphrase ? invoke<string | null>("backup_data", { passphrase }) : invoke<string | null>("backup_data");
export const restoreBackup = (passphrase?: string) =>
  passphrase ? invoke<string | null>("restore_backup", { passphrase }) : invoke<string | null>("restore_backup");
export const sessionAudioPath = (sessionId: number) =>
  invoke<string | null>("session_audio_path", { sessionId });
export const lastOpenSession = () => invoke<SessionSummary | null>("last_open_session");
export const endOpenSession = () => invoke<void>("end_open_session");

export const listTags = () => invoke<string[]>("list_tags");
export const setSessionTags = (sessionId: number, tags: string[]) =>
  invoke<string[]>("set_session_tags", { sessionId, tags });
export const listBookmarks = (sessionId: number) =>
  invoke<Bookmark[]>("list_bookmarks", { sessionId });
export const addBookmark = (sessionId: number, tsMs: number, label: string) =>
  invoke<Bookmark>("add_bookmark", { sessionId, tsMs, label });
export const deleteBookmark = (bookmarkId: number) =>
  invoke<void>("delete_bookmark", { bookmarkId });
export const renameSpeaker = (sessionId: number, from: string, to: string) =>
  invoke<number>("rename_speaker", { sessionId, from, to });
export const glossaryCandidates = (sessionId?: number | null, limit?: number) => {
  const args: Record<string, unknown> = {};
  if (sessionId !== undefined && sessionId !== null) args.sessionId = sessionId;
  if (limit !== undefined) args.limit = limit;
  return Object.keys(args).length > 0
    ? invoke<GlossaryCandidate[]>("glossary_candidates", args)
    : invoke<GlossaryCandidate[]>("glossary_candidates");
};
export const mergeSessions = (sessionIds: number[], title?: string | null) =>
  title ? invoke<number>("merge_sessions", { sessionIds, title }) : invoke<number>("merge_sessions", { sessionIds });
export const splitSession = (sessionId: number, atSegmentId: number) =>
  invoke<number>("split_session", { sessionId, atSegmentId });
export const importSubtitles = (format: ImportFormat, content: string) =>
  invoke<number>("import_subtitles", { format, content });
export const summarizeSession = (sessionId: number) =>
  invoke<SummaryResult>("summarize_session", { sessionId });
export const listVoiceprints = () => invoke<VoiceprintInfo[]>("list_voiceprints");
export const registerVoiceprint = (name: string, segmentId: number) =>
  invoke<VoiceprintInfo>("register_voiceprint", { name, segmentId });
export const deleteVoiceprint = (id: number) => invoke<void>("delete_voiceprint", { id });
