import type { EngineReadiness, WhisperModelStatus } from "@/types";
import { invoke } from "@tauri-apps/api/core";

export function listWhisperModels(): Promise<WhisperModelStatus[]> {
  return invoke<WhisperModelStatus[]>("list_whisper_models");
}

/** 下载指定模型，返回最终文件路径；进度通过 `model-download` 事件推送。 */
export function downloadWhisperModel(name: string): Promise<string> {
  return invoke<string>("download_whisper_model", { name });
}

/** 删除已下载的模型文件；当前正在使用的模型会被后端拒绝。 */
export function deleteWhisperModel(name: string): Promise<void> {
  return invoke<void>("delete_whisper_model", { name });
}

/** 评估当前设置下「现在能不能开始翻译」，供实时页预检与设置页就绪卡使用。 */
export function engineReadiness(): Promise<EngineReadiness> {
  return invoke<EngineReadiness>("engine_readiness");
}
