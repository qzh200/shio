import type {
  BenchmarkResult,
  EngineReadiness,
  GlossaryProfile,
  ModelDownloadSource,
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
