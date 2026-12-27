/** settings-extras-b 模块的英文文案（键为中文原文）。 */
export const EN_MESSAGES: Record<string, string> = {
  // 多设备同步自动同步与冲突报告
  "自动同步间隔": "Auto-sync interval",
  "关闭自动同步": "Off",
  "{minutes} 分钟": "{minutes} min",
  "开启同步并保存口令后，应用会按间隔自动合并同步目录中的加密包；关闭为 0。": "After sync is enabled and a passphrase is saved, the app automatically merges encrypted bundles in the sync directory at this interval; 0 turns it off.",
  "合并字幕段": "Merged segments",
  "合并冲突": "Merge conflicts",
  "冲突 {count} 个": "{count} conflicts",
  "本地 {local} 段 / 远端 {remote} 段 / 新增 {merged} 段": "Local {local} segments / remote {remote} segments / added {merged} segments",
  "同步完成：导入 {imported} 个会话（跳过 {skipped}），导出 {exported} 个会话，合并 {merged} 段": "Sync complete: imported {imported} sessions (skipped {skipped}), exported {exported} sessions, merged {merged} segments",

  // 场景预设高级快照
  "高级快照（可选）": "Advanced snapshot (optional)",
  "留空不覆盖": "Leave empty to keep current",
  "不覆盖": "No override",
  "覆盖开启": "Override on",
  "覆盖关闭": "Override off",
  "输出设备 ID": "Output device ID",
  "输入设备 ID": "Input device ID",
  "识别模型路径": "ASR model path",
  "Sherpa 模型目录": "Sherpa model directory",
  "悬浮窗字体": "Overlay font",
  "指定进程名（逗号分隔）": "Process names (comma-separated)",
  "音频降噪": "Noise suppression",
  "识别使用 GPU": "Use GPU for ASR",
  "静音结束时长（毫秒）": "Silence duration (ms)",
  "最长分段时长（毫秒）": "Max segment duration (ms)",
  "悬浮窗字号": "Overlay font size",
  "悬浮窗不透明度": "Overlay opacity",
  "快照覆盖 {count} 项": "Snapshot overrides {count} fields",
  "预设会保存音频来源、识别与翻译服务、目标语言、悬浮窗样式、术语表与回退服务，以及可选的模型、音频增强与悬浮窗快照。": "Presets save audio source, ASR and translation services, target language, overlay style, glossary and fallback services, plus optional model, audio enhancement and overlay snapshots.",
};
