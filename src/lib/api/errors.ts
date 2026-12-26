import type { AppErrorPayload } from "@/types";
export const UNKNOWN_ERROR_MESSAGE = "未知错误";
/** 把 Tauri invoke reject 的 `{ kind, message }`、Error、字符串统一转成可展示文案。 */
export function toErrorMessage(err: unknown): string {
  if (typeof err === "string" || err instanceof Error) {
    return err instanceof Error ? err.message.trim() || UNKNOWN_ERROR_MESSAGE : err.trim() || UNKNOWN_ERROR_MESSAGE;
  }
  if (typeof err === "object" && err !== null && "message" in err) {
    const message = (err as AppErrorPayload).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return UNKNOWN_ERROR_MESSAGE;
}
