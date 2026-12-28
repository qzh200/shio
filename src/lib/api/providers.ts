import type { EngineReadiness, ModelDownloadSource, Settings, SpeechModelStatus } from "@/types";
import { invoke } from "@tauri-apps/api/core";
const optional = <T,>(cmd: string, args?: Record<string, unknown>, extra?: Record<string, unknown>) => {
  const merged = extra ? { ...args, ...extra } : args;
  return merged && Object.keys(merged).length > 0 ? invoke<T>(cmd, merged) : invoke<T>(cmd);
};
export const listSpeechModels = () => invoke<SpeechModelStatus[]>("list_speech_models"); export const downloadSpeechModel = (id: string, source?: ModelDownloadSource) => optional<string>("download_speech_model", { id }, source === undefined ? undefined : { source });
export const deleteSpeechModel = (id: string) => invoke<void>("delete_speech_model", { id });
export const downloadCudaRuntime = () => invoke<boolean>("download_cuda_runtime");
export const engineReadiness = (settings?: Settings) => optional<EngineReadiness>("engine_readiness", undefined, settings === undefined ? undefined : { settings });
export const clearTranslationCache = () => invoke<number>("clear_translation_cache");
