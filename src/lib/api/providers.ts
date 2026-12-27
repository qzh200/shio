import type { EngineReadiness, GlossaryProfile, ModelDownloadSource, ModelRecommendation, Settings, SpeechModelStatus } from "@/types";
import { invoke } from "@tauri-apps/api/core";
const optional = <T,>(cmd: string, args?: Record<string, unknown>, extra?: Record<string, unknown>) => {
  const merged = extra ? { ...args, ...extra } : args;
  return merged && Object.keys(merged).length > 0 ? invoke<T>(cmd, merged) : invoke<T>(cmd);
};
export const listSpeechModels = () => invoke<SpeechModelStatus[]>("list_speech_models"); export const downloadSpeechModel = (id: string, source?: ModelDownloadSource) => optional<string>("download_speech_model", { id }, source === undefined ? undefined : { source });
export const deleteSpeechModel = (id: string) => invoke<void>("delete_speech_model", { id });
/** 导入本地 ggml-*.bin Whisper 模型；不传路径时打开系统文件选择器，取消返回 null。 */
export const importSpeechModel = (path?: string) => optional<SpeechModelStatus | null>("import_speech_model", undefined, path === undefined ? undefined : { path });
export const recommendSpeechModel = () => invoke<ModelRecommendation>("recommend_speech_model"); export const engineReadiness = (settings?: Settings) => optional<EngineReadiness>("engine_readiness", undefined, settings === undefined ? undefined : { settings });
export const importGlossary = () => invoke<GlossaryProfile[]>("import_glossary"); export const exportGlossary = (profiles: GlossaryProfile[]) => invoke<string | null>("export_glossary", { profiles });
export const clearTranslationCache = () => invoke<number>("clear_translation_cache"); export const detectDocker = () => invoke<string | null>("detect_docker");
