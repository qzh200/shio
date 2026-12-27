/** 后端就绪问题 code → 中文文案键。 */
export const READINESS_ISSUE_MESSAGES: Record<string, string> = {
  "asr.model_ready": "语音识别模型已就绪", "asr.model_missing": "语音识别模型未就绪，请下载或选择模型", "asr.config_ready": "语音识别配置已就绪", "asr.config_missing": "语音识别配置未就绪，请检查 API Key 等配置",
  "asr.sherpa_ready": "Sherpa 流式模型已就绪", "asr.sherpa_missing": "Sherpa 流式模型未就绪，请下载模型", "translation.disabled": "翻译服务已关闭，仅输出识别原文", "translation.ready": "翻译服务已就绪",
  "translation.deepl_key_missing": "DeepL API Key 未配置", "translation.microsoft_config_missing": "Microsoft 翻译配置未完成（API Key / 区域）", "translation.llm_config_missing": "LLM 翻译配置未完成（地址 / 模型）", "translation.libretranslate_config_missing": "LibreTranslate 配置未完成",
  "translation.baidu_config_missing": "百度翻译配置未完成（App ID / 密钥）", "translation.youdao_config_missing": "有道翻译配置未完成（应用 ID / 密钥）", "translation.tencent_config_missing": "腾讯翻译配置未完成（SecretId / SecretKey）", "translation.azure_config_missing": "Azure 翻译配置未完成（API Key / 区域）",
  "translation.volcengine_config_missing": "火山引擎翻译配置未完成（AccessKey / SecretKey）", "translation.custom_url_missing": "自定义翻译服务地址未配置",
};

/** 按 issue.code 本地化就绪问题，未知 code 回退到后端 detail。 */
export function localizeReadiness(issue: { code: string; detail: string }, t: (text: string) => string): string {
  const message = READINESS_ISSUE_MESSAGES[issue.code];
  return message ? t(message) : issue.detail;
}
