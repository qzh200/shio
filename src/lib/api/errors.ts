import type { AppErrorPayload } from "@/types";
export const UNKNOWN_ERROR_MESSAGE = "未知错误";

/** 稳定错误码 → 用户可读文案（后端 `AppError::coded` 使用；未知 code 回退到后端 message）。 */
const ERROR_CODE_MESSAGES: Record<string, { zh: string; en: string }> = {
  "provider.rate_limited": { zh: "请求过于频繁，请稍后重试", en: "Rate limited. Please try again later." },
  "provider.auth": { zh: "服务商凭据无效，请检查 API Key 或密钥", en: "Invalid provider credentials. Check the API key or secret." },
  "provider.timeout": { zh: "服务商请求超时", en: "Provider request timed out." },
  "provider.network": { zh: "网络请求失败，请检查网络或代理设置", en: "Network request failed. Check the network or proxy settings." },
  "provider.quota": { zh: "服务商额度不足或已达上限", en: "Provider quota exceeded." },
  "keyring.unavailable": { zh: "系统凭据库不可用，无法保存密钥或启用加密", en: "System credential store unavailable; cannot save secrets or enable encryption." },
  "audio.no_device": { zh: "未找到可用的音频设备", en: "No audio device available." },
  "model.missing": { zh: "模型文件缺失，请先下载模型", en: "Model file is missing. Download a model first." },
  "storage.encrypted": { zh: "历史库已加密，当前无法读取", en: "History database is encrypted and cannot be read." },
  "sync.failed": { zh: "同步失败", en: "Sync failed." },
  "glossary.invalid": { zh: "术语表格式无效", en: "Invalid glossary format." },
  "media.decode_failed": { zh: "无法解码媒体文件", en: "Failed to decode the media file." },
  "overlay.port_in_use": { zh: "端口已被占用，请更换 Web 悬浮窗端口", en: "Port is already in use; choose another web overlay port." },
};

function currentLocale(): "zh" | "en" {
  if (typeof document !== "undefined" && document.documentElement.lang.toLowerCase().startsWith("en")) return "en";
  return "zh";
}

export function errorMessageForCode(code: string, locale: "zh" | "en" = currentLocale()): string | null {
  const entry = ERROR_CODE_MESSAGES[code];
  return entry ? entry[locale] : null;
}

/** 把 Tauri invoke reject 的 `{ kind, code, message }`、Error、字符串统一转成可展示文案。 */
export function toErrorMessage(err: unknown): string {
  if (typeof err === "string" || err instanceof Error) {
    return err instanceof Error ? err.message.trim() || UNKNOWN_ERROR_MESSAGE : err.trim() || UNKNOWN_ERROR_MESSAGE;
  }
  if (typeof err === "object" && err !== null) {
    const payload = err as Partial<AppErrorPayload>;
    if (typeof payload.code === "string" && payload.code) {
      const localized = errorMessageForCode(payload.code);
      if (localized) return localized;
    }
    if (typeof payload.message === "string" && payload.message.trim()) return payload.message;
  }
  return UNKNOWN_ERROR_MESSAGE;
}
