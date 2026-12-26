import type {
  AppInfo,
  AsrOutput,
  AudioDeviceInfo,
  AudioProcessInfo,
  AudioSourceKind,
  PipelineState,
  Settings,
  TranslateOutput,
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
  settings === undefined ? invoke<AsrOutput>("test_asr") : invoke<AsrOutput>("test_asr", { settings });
export const testTranslation = (text: string, settings?: Settings) =>
  settings === undefined
    ? invoke<TranslateOutput>("test_translation", { text })
    : invoke<TranslateOutput>("test_translation", { text, settings });
export const appInfo = () => invoke<AppInfo>("app_info");
export const openDataDir = () => invoke<void>("open_data_dir");
export const applyScenePreset = (id: string) => invoke<Settings>("apply_scene_preset", { id });
export const toggleMicMute = () => invoke<boolean>("toggle_mic_mute");
