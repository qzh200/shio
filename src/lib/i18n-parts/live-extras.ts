/** live-extras 模块的英文文案（键为中文原文）。 */
export const EN_MESSAGES: Record<string, string> = {
  // 就绪检查问题（按后端 code 本地化）
  "语音识别模型已就绪": "Speech recognition model is ready",
  "语音识别模型未就绪，请下载或选择模型": "Speech recognition model is not ready; download or select a model",
  "语音识别配置已就绪": "Speech recognition configuration is ready",
  "语音识别配置未就绪，请检查 API Key 等配置": "Speech recognition configuration is not ready; check the API key and related settings",
  "Sherpa 流式模型已就绪": "Sherpa streaming model is ready",
  "Sherpa 流式模型未就绪，请下载模型": "Sherpa streaming model is not ready; download a model",
  "翻译服务已关闭，仅输出识别原文": "Translation is disabled; only recognized text is output",
  "翻译服务已就绪": "Translation service is ready",
  "DeepL API Key 未配置": "DeepL API key is not configured",
  "Microsoft 翻译配置未完成（API Key / 区域）": "Microsoft Translator configuration is incomplete (API key / region)",
  "LLM 翻译配置未完成（地址 / 模型）": "LLM translation configuration is incomplete (URL / model)",
  "LibreTranslate 配置未完成": "LibreTranslate configuration is incomplete",
  "百度翻译配置未完成（App ID / 密钥）": "Baidu Translate configuration is incomplete (App ID / secret key)",
  "有道翻译配置未完成（应用 ID / 密钥）": "Youdao Translate configuration is incomplete (app ID / secret)",
  "腾讯翻译配置未完成（SecretId / SecretKey）": "Tencent Translate configuration is incomplete (SecretId / SecretKey)",
  "Azure 翻译配置未完成（API Key / 区域）": "Azure Translator configuration is incomplete (API key / region)",
  "火山引擎翻译配置未完成（AccessKey / SecretKey）": "Volcengine Translate configuration is incomplete (AccessKey / SecretKey)",
  "自定义翻译服务地址未配置": "Custom translation service URL is not configured",
  // 实时页工具与搜索
  "更多": "More",
  "更多操作": "More actions",
  "搜索字幕": "Search subtitles",
  "搜索关键字": "Search keyword",
  "输入关键字…": "Type a keyword…",
  "无匹配": "No matches",
  "上一个匹配": "Previous match",
  "下一个匹配": "Next match",
  "关闭搜索": "Close search",
  "首段识别通常需要几秒；长句可等待分段完成，或改用 Sherpa 流式识别降低延迟。": "The first recognition usually takes a few seconds; for long sentences wait for segmentation or switch to Sherpa streaming recognition to reduce latency.",
  // 使用引导
  "测试识别": "Test recognition",
  "测试翻译": "Test translation",
  "使用当前配置发送一次测试请求。": "Send one test request with the current configuration.",
  "识别成功：{text}": "Recognition succeeded: {text}",
  "翻译成功：{text}": "Translation succeeded: {text}",
  "测试识别失败": "Recognition test failed",
  "测试翻译失败": "Translation test failed",
  "仍有未解决的配置问题，请返回上一步修复，或点击「跳过引导」。": "There are unresolved configuration issues. Go back and fix them, or click \"Skip setup\".",
  "当前版本音频采集仅完整支持 Windows；Linux 为尽力实现，macOS 暂不支持。": "Audio capture in this version is fully supported on Windows only; Linux is best-effort and macOS is not supported yet.",
  // 隐私模式离线导入（临时会话）
  "隐私模式：导入为临时会话，不写入历史，完成后可导出后删除。": "Privacy mode: imports become temporary sessions that are not saved to history; export and delete them after completion.",
  "导出字幕": "Export subtitles",
  "删除临时会话": "Delete temporary session",
  "媒体导入完成（临时会话，可导出后删除）": "Media import finished (temporary session; export or delete it)",
  "导出字幕失败": "Failed to export subtitles",
  "已删除临时会话": "Temporary session deleted",
  "删除临时会话失败": "Failed to delete temporary session",
  // 实时页清理与修正
  "检测到语音后，字幕会显示在这里。": "Subtitles will appear here once speech is detected.",
  "阈值 {threshold}": "Threshold {threshold}",
  "失败 {count} 段": "{count} failed",
  "仅显示最近 {count} 条字幕，超出部分不会保存在任何位置": "Showing only the latest {count} subtitles; older ones are not kept anywhere",
  "停止会话后可切换场景预设": "Stop the session to switch scene presets",
  "标记当前字幕": "Bookmark current subtitle",
  "导入进度：{name}": "Import progress: {name}",
  "读取就绪状态失败：{error}": "Failed to load readiness status: {error}",
  "切换音频来源失败，请重试": "Failed to switch audio source; please try again",
};

/** 后端就绪问题 code → 中文文案键。 */
export const READINESS_ISSUE_MESSAGES: Record<string, string> = {
  "asr.model_ready": "语音识别模型已就绪",
  "asr.model_missing": "语音识别模型未就绪，请下载或选择模型",
  "asr.config_ready": "语音识别配置已就绪",
  "asr.config_missing": "语音识别配置未就绪，请检查 API Key 等配置",
  "asr.sherpa_ready": "Sherpa 流式模型已就绪",
  "asr.sherpa_missing": "Sherpa 流式模型未就绪，请下载模型",
  "translation.disabled": "翻译服务已关闭，仅输出识别原文",
  "translation.ready": "翻译服务已就绪",
  "translation.deepl_key_missing": "DeepL API Key 未配置",
  "translation.microsoft_config_missing": "Microsoft 翻译配置未完成（API Key / 区域）",
  "translation.llm_config_missing": "LLM 翻译配置未完成（地址 / 模型）",
  "translation.libretranslate_config_missing": "LibreTranslate 配置未完成",
  "translation.baidu_config_missing": "百度翻译配置未完成（App ID / 密钥）",
  "translation.youdao_config_missing": "有道翻译配置未完成（应用 ID / 密钥）",
  "translation.tencent_config_missing": "腾讯翻译配置未完成（SecretId / SecretKey）",
  "translation.azure_config_missing": "Azure 翻译配置未完成（API Key / 区域）",
  "translation.volcengine_config_missing": "火山引擎翻译配置未完成（AccessKey / SecretKey）",
  "translation.custom_url_missing": "自定义翻译服务地址未配置",
};

/** 按 issue.code 本地化就绪问题，未知 code 回退到后端 detail。 */
export function localizeReadiness(issue: { code: string; detail: string }, t: (text: string) => string): string {
  const message = READINESS_ISSUE_MESSAGES[issue.code];
  return message ? t(message) : issue.detail;
}
