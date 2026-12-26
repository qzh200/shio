export type PageKey = "live" | "history" | "settings";

export interface PageMeta {
  key: PageKey;
  label: string;
  /** 数字快捷键（Ctrl/Cmd + N）。 */
  shortcut: string;
  description: string;
}

export const PAGES: ReadonlyArray<PageMeta> = [
  {
    key: "live",
    label: "实时翻译",
    shortcut: "1",
    description: "捕获系统声音或麦克风，实时生成双语字幕。",
  },
  {
    key: "history",
    label: "历史记录",
    shortcut: "2",
    description: "回看已保存的会话与逐行字幕，或将会话导出为 Markdown。",
  },
  {
    key: "settings",
    label: "设置",
    shortcut: "3",
    description: "配置音频来源、语音识别、翻译服务商、悬浮窗外观与主题。",
  },
];

export const SHORTCUT_PAGES: Record<string, PageKey> = {
  "1": "live",
  "2": "history",
  "3": "settings",
};
