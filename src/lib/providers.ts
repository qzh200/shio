import type { AsrProviderKind, TranslationProviderKind } from "@/types";
export const ASR_LABELS: Record<AsrProviderKind, string> = {
  whisper_local: "本地 Whisper",
  openai: "OpenAI 兼容",
  sherpa: "Sherpa 流式",
};
export const TRANSLATION_LABELS: Record<TranslationProviderKind, string> = {
  google: "Google 翻译",
  deepl: "DeepL",
  microsoft: "Microsoft Translator",
  llm: "LLM (OpenAI 兼容)",
  libretranslate: "LibreTranslate",
};
export const ASR_PROVIDER_OPTIONS = (Object.keys(ASR_LABELS) as AsrProviderKind[]).map((value) => ({
  value,
  label: ASR_LABELS[value],
}));
export const TRANSLATION_PROVIDER_OPTIONS = (Object.keys(TRANSLATION_LABELS) as TranslationProviderKind[]).map((value) => ({
  value,
  label: TRANSLATION_LABELS[value],
}));
