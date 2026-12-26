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

/** 读取会话字幕段；传入 `limit` 时分页返回（`offset` 默认 0）。 */
export function sessionSegments(
  sessionId: number,
  limit?: number,
  offset?: number,
): Promise<SubtitleSegment[]> {
  return limit === undefined
    ? invoke<SubtitleSegment[]>("session_segments", { sessionId })
    : invoke<SubtitleSegment[]>("session_segments", { sessionId, limit, offset: offset ?? 0 });
}

/** 用当前翻译设置重新翻译单条失败字幕；返回更新后的字幕段。 */
export function retranslateSegment(segmentId: number): Promise<SubtitleSegment> {
  return invoke<SubtitleSegment>("retranslate_segment", { segmentId });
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

/** 收藏 / 取消收藏会话。 */
export function setSessionFavorite(sessionId: number, favorite: boolean): Promise<void> {
  return invoke<void>("set_session_favorite", { sessionId, favorite });
}

/** 删除单条字幕段。 */
export function deleteSegment(segmentId: number): Promise<void> {
  return invoke<void>("delete_segment", { segmentId });
}
