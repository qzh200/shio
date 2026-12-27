import type {
  BenchmarkResult,
  EngineReadiness,
  GlossaryProfile,
  ModelDownloadSource,
  ModelRecommendation,
  Settings,
  SpeechModelStatus,
} from "@/types";
import { invoke } from "@tauri-apps/api/core";
export const listSpeechModels = () => invoke<SpeechModelStatus[]>("list_speech_models");
export const downloadSpeechModel = (id: string, source?: ModelDownloadSource) =>
  source === undefined
    ? invoke<string>("download_speech_model", { id })
    : invoke<string>("download_speech_model", { id, source });
export const deleteSpeechModel = (id: string) => invoke<void>("delete_speech_model", { id });
/** 导入本地 ggml-*.bin Whisper 模型；不传路径时打开系统文件选择器，取消返回 null。 */
export const importSpeechModel = (path?: string) =>
  path === undefined
    ? invoke<SpeechModelStatus | null>("import_speech_model")
    : invoke<SpeechModelStatus | null>("import_speech_model", { path });
export const recommendSpeechModel = () => invoke<ModelRecommendation>("recommend_speech_model");
export const benchmarkAsr = (modelId?: string) =>
  modelId === undefined
    ? invoke<BenchmarkResult>("benchmark_asr")
    : invoke<BenchmarkResult>("benchmark_asr", { modelId });
export const engineReadiness = (settings?: Settings) =>
  settings === undefined
    ? invoke<EngineReadiness>("engine_readiness")
    : invoke<EngineReadiness>("engine_readiness", { settings });
export const importGlossary = () => invoke<GlossaryProfile[]>("import_glossary");
export const exportGlossary = (profiles: GlossaryProfile[]) =>
  invoke<string | null>("export_glossary", { profiles });
export const clearTranslationCache = () => invoke<number>("clear_translation_cache");
export const detectDocker = () => invoke<string | null>("detect_docker");
