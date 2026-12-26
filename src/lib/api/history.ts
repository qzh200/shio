import type { SessionSummary, SubtitleSegment } from "@/types";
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

export function sessionMarkdown(sessionId: number): Promise<string> {
  return invoke<string>("session_markdown", { sessionId });
}

/** 打开系统保存对话框并写文件；用户取消返回 `null`。 */
export function exportSessionMarkdown(sessionId: number): Promise<string | null> {
  return invoke<string | null>("export_session_markdown", { sessionId });
}
