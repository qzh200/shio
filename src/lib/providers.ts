import type { AsrProviderKind, TranslationProviderKind } from "@/types";

/** 服务商显示名：状态条、设置表单与测试提示共用一份映射。 */
export const ASR_LABELS: Record<AsrProviderKind, string> = {
  whisper_local: "本地 Whisper",
  openai: "OpenAI 兼容",
};

export const TRANSLATION_LABELS: Record<TranslationProviderKind, string> = {
  google: "Google 翻译",
  deepl: "DeepL",
  microsoft: "Microsoft Translator",
  llm: "LLM (OpenAI 兼容)",
  libretranslate: "LibreTranslate",
};

export const ASR_PROVIDER_OPTIONS: ReadonlyArray<{
  value: AsrProviderKind;
  label: string;
}> = [
  { value: "whisper_local", label: ASR_LABELS.whisper_local },
  { value: "openai", label: ASR_LABELS.openai },
];

export const TRANSLATION_PROVIDER_OPTIONS: ReadonlyArray<{
  value: TranslationProviderKind;
  label: string;
}> = (Object.keys(TRANSLATION_LABELS) as TranslationProviderKind[]).map((value) => ({
  value,
  label: TRANSLATION_LABELS[value],
}));
