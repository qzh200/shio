export type PageKey = "live" | "history" | "stats" | "settings";
export interface PageMeta {
  key: PageKey;
  label: string;
  shortcut: string;
  description?: string;
}
export const PAGES: ReadonlyArray<PageMeta> = [
  { key: "live", label: "实时翻译", shortcut: "1" },
  { key: "history", label: "历史记录", shortcut: "2" },
  { key: "settings", label: "设置", shortcut: "3" },
  { key: "stats", label: "统计", shortcut: "4", description: "用量与会话统计" },
];
export const SHORTCUT_PAGES: Record<string, PageKey> = Object.fromEntries(PAGES.map((page) => [page.shortcut, page.key]));
export function isPageKey(value: string): value is PageKey {
  return PAGES.some((page) => page.key === value);
}
export type SettingsSectionId =
  | "audio"
  | "asr"
  | "translation"
  | "network"
  | "overlay"
  | "presets"
  | "appearance"
  | "shortcuts"
  | "privacy"
  | "sync"
  | "about";
export const SETTINGS_SECTION_LABELS: Record<SettingsSectionId, string> = {
  audio: "音频",
  asr: "语音识别",
  translation: "翻译服务",
  network: "网络代理",
  overlay: "悬浮窗",
  presets: "场景预设",
  appearance: "外观与行为",
  shortcuts: "快捷键",
  privacy: "数据与隐私",
  sync: "备份与同步",
  about: "关于",
};
export const SETTINGS_GROUPS: ReadonlyArray<{
  label: string;
  sections: ReadonlyArray<SettingsSectionId>;
}> = [
  { label: "识别与翻译", sections: ["audio", "asr", "translation"] },
  { label: "外观与系统", sections: ["overlay", "presets", "appearance", "shortcuts", "network"] },
  { label: "数据与关于", sections: ["privacy", "sync", "about"] },
];
export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "audio";
export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return Object.prototype.hasOwnProperty.call(SETTINGS_SECTION_LABELS, value);
}
export type Route =
  | { page: "live" }
  | { page: "history" }
  | { page: "stats" }
  | { page: "settings"; section: SettingsSectionId };
export function routeTitle(route: Route): string {
  return PAGES.find((page) => page.key === route.page)?.label ?? "";
}
