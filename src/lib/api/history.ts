import type {
  ExportFormat,
  SessionSearchResult,
  SessionSummary,
  SubtitleSegment,
} from "@/types";
import { invoke } from "@tauri-apps/api/core";

export function listSessions(): Promise<SessionSummary[]> {
  return invoke<SessionSummary[]>("list_sessions");
}

export function sessionSegments(sessionId: number): Promise<SubtitleSegment[]> {
  return invoke<SubtitleSegment[]>("session_segments", { sessionId });
}

export function deleteSession(sessionId: number): Promise<void> {
  return invoke<void>("delete_session", { sessionId });
}

export function clearHistory(): Promise<void> {
  return invoke<void>("clear_history");
}

/** 全文搜索会话（标题、原文、译文、日期、语言码）；命中结果含匹配的字幕段。 */
export function searchHistory(query: string): Promise<SessionSearchResult[]> {
  return invoke<SessionSearchResult[]>("search_history", { query });
}

/** 设置会话标题；`null` 或空白表示清除标题。 */
export function renameSession(sessionId: number, title: string | null): Promise<void> {
  return invoke<void>("rename_session", { sessionId, title });
}

/** 打开系统保存对话框并按格式导出（md / srt / vtt）；用户取消返回 `null`。 */
export function exportSession(sessionId: number, format: ExportFormat): Promise<string | null> {
  return invoke<string | null>("export_session", { sessionId, format });
}
