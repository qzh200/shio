import type {
  AppInfo,
  AsrTestOutput,
  AudioCaptureTestResult,
  AudioDeviceInfo,
  AudioProcessInfo,
  AudioSourceKind,
  MediaImportTask,
  PipelineState,
  ProviderStatus,
  Settings,
  TranslationTestOutput,
} from "@/types";
import { invoke } from "@tauri-apps/api/core";
export const listAudioDevices = (kind: AudioSourceKind) =>
  invoke<AudioDeviceInfo[]>("list_audio_devices", { kind });
export const listAudioProcesses = () => invoke<AudioProcessInfo[]>("list_audio_processes");
export const startSession = (resume = false) => invoke<PipelineState>("start_session", { resume });
export const stopSession = () => invoke<PipelineState>("stop_session");
export const pauseSession = () => invoke<PipelineState>("pause_session");
export const resumeSession = () => invoke<PipelineState>("resume_session");
export const getPipelineState = () => invoke<PipelineState>("pipeline_state");
export const testAsr = (settings?: Settings) =>
  settings === undefined ? invoke<AsrTestOutput>("test_asr") : invoke<AsrTestOutput>("test_asr", { settings });
export const testTranslation = (text: string, settings?: Settings) =>
  settings === undefined
    ? invoke<TranslationTestOutput>("test_translation", { text })
    : invoke<TranslationTestOutput>("test_translation", { text, settings });
export const appInfo = () => invoke<AppInfo>("app_info");
export const openDataDir = () => invoke<void>("open_data_dir");
export const applyScenePreset = (id: string) => invoke<Settings>("apply_scene_preset", { id });
export const toggleMicMute = () => invoke<boolean>("toggle_mic_mute");
export const providerStatus = () => invoke<ProviderStatus>("provider_status");
export const exportSessionAudio = (sessionId: number) => invoke<string | null>("export_session_audio", { sessionId });
export const testAudioCapture = () => invoke<AudioCaptureTestResult>("test_audio_capture");
export const importMediaFile = () => invoke<MediaImportTask | null>("import_media_file");
export const cancelMediaImport = (taskId: string) => invoke<boolean>("cancel_media_import", { taskId });
