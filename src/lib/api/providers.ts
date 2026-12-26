import type {
  EngineReadiness,
  ModelDownloadSource,
  Settings,
  WhisperModelStatus,
} from "@/types";
import { invoke } from "@tauri-apps/api/core";

export function listWhisperModels(): Promise<WhisperModelStatus[]> {
  return invoke<WhisperModelStatus[]>("list_whisper_models");
}

/**
 * 下载指定模型，返回最终文件路径；进度通过 `model-download` 事件推送。
 * `source` 指定下载源（未传时后端使用已保存设置中的下载源）。
 */
export function downloadWhisperModel(
  name: string,
  source?: ModelDownloadSource,
): Promise<string> {
  return source === undefined
    ? invoke<string>("download_whisper_model", { name })
    : invoke<string>("download_whisper_model", { name, source });
}

/** 删除已下载的模型文件；当前正在使用的模型会被后端拒绝。 */
export function deleteWhisperModel(name: string): Promise<void> {
  return invoke<void>("delete_whisper_model", { name });
}

/**
 * 评估「现在能不能开始翻译」，供实时页预检与设置页就绪卡使用。
 * 传入草稿设置时按草稿评估（空 API Key 沿用已保存密钥）。
 */
export function engineReadiness(settings?: Settings): Promise<EngineReadiness> {
  return settings === undefined
    ? invoke<EngineReadiness>("engine_readiness")
    : invoke<EngineReadiness>("engine_readiness", { settings });
}
