import type {
  AudioDeviceInfo,
  AudioSourceKind,
  AsrOutput,
  AppInfo,
  PipelineState,
  Settings,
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

export function pauseSession(): Promise<PipelineState> {
  return invoke<PipelineState>("pause_session");
}

export function resumeSession(): Promise<PipelineState> {
  return invoke<PipelineState>("resume_session");
}

export function getPipelineState(): Promise<PipelineState> {
  return invoke<PipelineState>("pipeline_state");
}

/** 用内置样本测试语音识别；传入草稿设置时直接测试未保存的配置。 */
export function testAsr(settings?: Settings): Promise<AsrOutput> {
  return settings === undefined
    ? invoke<AsrOutput>("test_asr")
    : invoke<AsrOutput>("test_asr", { settings });
}

/** 测试翻译；传入草稿设置时直接测试未保存的配置。 */
export function testTranslation(text: string, settings?: Settings): Promise<TranslateOutput> {
  return settings === undefined
    ? invoke<TranslateOutput>("test_translation", { text })
    : invoke<TranslateOutput>("test_translation", { text, settings });
}

export function appInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

/** 在系统文件管理器中打开 Shio 数据目录。 */
export function openDataDir(): Promise<void> {
  return invoke<void>("open_data_dir");
}
