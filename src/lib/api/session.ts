import type {
  AudioDeviceInfo,
  AudioSourceKind,
  AsrOutput,
  AppInfo,
  PipelineState,
  TranslateOutput,
} from "@/types";
import { invoke } from "@tauri-apps/api/core";

export function listAudioDevices(kind: AudioSourceKind): Promise<AudioDeviceInfo[]> {
  return invoke<AudioDeviceInfo[]>("list_audio_devices", { kind });
}

export function startSession(): Promise<PipelineState> {
  return invoke<PipelineState>("start_session");
}

export function stopSession(): Promise<PipelineState> {
  return invoke<PipelineState>("stop_session");
}

export function getPipelineState(): Promise<PipelineState> {
  return invoke<PipelineState>("pipeline_state");
}

export function testAsr(): Promise<AsrOutput> {
  return invoke<AsrOutput>("test_asr");
}

export function testTranslation(text: string): Promise<TranslateOutput> {
  return invoke<TranslateOutput>("test_translation", { text });
}

export function appInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

/** 在系统文件管理器中打开 Shio 数据目录。 */
export function openDataDir(): Promise<void> {
  return invoke<void>("open_data_dir");
}
