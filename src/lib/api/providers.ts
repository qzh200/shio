import type { WhisperModelStatus } from "@/types";
import { invoke } from "@tauri-apps/api/core";

export function listWhisperModels(): Promise<WhisperModelStatus[]> {
  return invoke<WhisperModelStatus[]>("list_whisper_models");
}

/** 下载指定模型，返回最终文件路径；进度通过 `model-download` 事件推送。 */
export function downloadWhisperModel(name: string): Promise<string> {
  return invoke<string>("download_whisper_model", { name });
}
