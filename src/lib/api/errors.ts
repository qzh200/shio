import type { AppErrorPayload } from "@/types";

export const UNKNOWN_ERROR_MESSAGE = "未知错误";

function isAppErrorPayload(value: unknown): value is AppErrorPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "message" in value &&
    typeof value.message === "string"
  );
}

/** 把 Tauri invoke reject 的 `{ kind, message }`、Error、字符串统一转成可展示文案。 */
export function toErrorMessage(err: unknown): string {
  if (typeof err === "string") {
    return err.trim() ? err : UNKNOWN_ERROR_MESSAGE;
  }
  if (err instanceof Error) {
    return err.message.trim() ? err.message : UNKNOWN_ERROR_MESSAGE;
  }
  if (isAppErrorPayload(err)) {
    return err.message.trim() ? err.message : UNKNOWN_ERROR_MESSAGE;
  }
  return UNKNOWN_ERROR_MESSAGE;
}
