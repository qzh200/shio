import type { Settings } from "@/types";
/** 返回与当前音频/识别/翻译/悬浮窗设置匹配的场景预设 id；无匹配时返回空字符串。 */
export function activePresetId(settings: Settings): string {
  return settings.general.presets.find((preset) =>
    preset.audioSource === settings.audio.source &&
    preset.asrProvider === settings.asr.provider &&
    preset.translationProvider === settings.translation.provider &&
    preset.targetLanguage === settings.translation.targetLanguage &&
    preset.overlayStyle === settings.overlay.stylePreset
  )?.id ?? "";
}
