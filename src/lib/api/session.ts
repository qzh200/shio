import type { AppInfo, AsrTestOutput, AudioCaptureTestResult, AudioDeviceInfo, AudioProcessInfo, AudioSourceKind, MediaImportTask, PipelineState, Settings, TranslationTestOutput } from "@/types";
import { invoke } from "@tauri-apps/api/core";
const optional = <T,>(cmd: string, args?: Record<string, unknown>, extra?: Record<string, unknown>) => {
  const merged = extra ? { ...args, ...extra } : args;
  return merged && Object.keys(merged).length > 0 ? invoke<T>(cmd, merged) : invoke<T>(cmd);
};
export const listAudioDevices = (kind: AudioSourceKind) => invoke<AudioDeviceInfo[]>("list_audio_devices", { kind }); export const listAudioProcesses = () => invoke<AudioProcessInfo[]>("list_audio_processes");
export const startSession = (resume = false) => invoke<PipelineState>("start_session", { resume }); export const stopSession = () => invoke<PipelineState>("stop_session");
export const pauseSession = () => invoke<PipelineState>("pause_session"); export const resumeSession = () => invoke<PipelineState>("resume_session"); export const getPipelineState = () => invoke<PipelineState>("pipeline_state");
export const testAsr = (settings?: Settings) => optional<AsrTestOutput>("test_asr", undefined, settings === undefined ? undefined : { settings });
export const testTranslation = (text: string, settings?: Settings) => optional<TranslationTestOutput>("test_translation", { text }, settings === undefined ? undefined : { settings });
export const appInfo = () => invoke<AppInfo>("app_info"); export const openDataDir = () => invoke<void>("open_data_dir"); export const applyScenePreset = (id: string) => invoke<Settings>("apply_scene_preset", { id }); export const toggleMicMute = () => invoke<boolean>("toggle_mic_mute");
export const exportSessionAudio = (sessionId: number) => invoke<string | null>("export_session_audio", { sessionId }); export const testAudioCapture = () => invoke<AudioCaptureTestResult>("test_audio_capture");
export const importMediaFile = () => invoke<MediaImportTask | null>("import_media_file"); export const cancelMediaImport = (taskId: string) => invoke<boolean>("cancel_media_import", { taskId });
