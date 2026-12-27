import type { AsrProviderKind, LlmDomainPreset, TranslationProviderKind } from "@/types";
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
  baidu: "百度翻译",
  youdao: "有道翻译",
  tencent: "腾讯翻译",
  azure: "Azure 翻译",
  volcengine: "火山翻译",
  custom: "自定义 HTTP",
};
export const ASR_PROVIDER_OPTIONS = (Object.keys(ASR_LABELS) as AsrProviderKind[]).map((value) => ({
  value,
  label: ASR_LABELS[value],
}));
export const TRANSLATION_PROVIDER_OPTIONS = (Object.keys(TRANSLATION_LABELS) as TranslationProviderKind[]).map((value) => ({
  value,
  label: TRANSLATION_LABELS[value],
}));
export interface LlmProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  requiresKey: boolean;
}
/** LLM 翻译的常见 OpenAI 兼容服务预设（本地服务无需 API Key）。 */
export const LLM_PROVIDER_PRESETS: readonly LlmProviderPreset[] = [
  { id: "ollama", label: "Ollama（本地）", baseUrl: "http://localhost:11434/v1", model: "qwen3:4b-instruct-2507-q4_K_M", requiresKey: false },
  { id: "lmstudio", label: "LM Studio（本地）", baseUrl: "http://localhost:1234/v1", model: "qwen2.5-7b-instruct", requiresKey: false },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", requiresKey: true },
  { id: "siliconflow", label: "硅基流动 SiliconFlow", baseUrl: "https://api.siliconflow.cn/v1", model: "Qwen/Qwen2.5-7B-Instruct", requiresKey: true },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", requiresKey: true },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "qwen/qwen2.5-7b-instruct", requiresKey: true },
];
export interface LlmDomainPresetOption {
  value: LlmDomainPreset;
  label: string;
  hint: string;
}
/** LLM 翻译领域预设：决定内置提示词的风格说明。 */
export const LLM_DOMAIN_PRESETS: readonly LlmDomainPresetOption[] = [
  { value: "general", label: "通用", hint: "默认翻译风格，适用于日常对话与字幕。" },
  { value: "game", label: "游戏", hint: "保留角色名、技能名与界面术语，符合游戏本地化习惯。" },
  { value: "anime", label: "动漫", hint: "口语化、简洁，保留角色语气与称呼。" },
  { value: "tech", label: "技术", hint: "术语准确严谨，专有名词与代码标识符保持原文。" },
  { value: "meeting", label: "会议", hint: "表达清晰、忠实原意，保留人名、公司与数字。" },
];
