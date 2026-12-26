import type { EngineReadiness, ModelDownloadSource, Settings, WhisperModelStatus } from "@/types";
import { invoke } from "@tauri-apps/api/core";
export const listWhisperModels = () => invoke<WhisperModelStatus[]>("list_whisper_models");
export const downloadWhisperModel = (name: string, source?: ModelDownloadSource) =>
  source === undefined
    ? invoke<string>("download_whisper_model", { name })
    : invoke<string>("download_whisper_model", { name, source });
export const deleteWhisperModel = (name: string) => invoke<void>("delete_whisper_model", { name });
export const engineReadiness = (settings?: Settings) =>
  settings === undefined
    ? invoke<EngineReadiness>("engine_readiness")
    : invoke<EngineReadiness>("engine_readiness", { settings });
