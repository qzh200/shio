export type PageKey = "live" | "history" | "settings";
export interface PageMeta { key: PageKey; label: string; shortcut: string }
export const PAGES: ReadonlyArray<PageMeta> = [
  { key: "live", label: "实时翻译", shortcut: "1" }, { key: "history", label: "历史记录", shortcut: "2" }, { key: "settings", label: "设置", shortcut: "3" },
];
export const SHORTCUT_PAGES: Record<string, PageKey> = Object.fromEntries(PAGES.map((page) => [page.shortcut, page.key]));
export function isPageKey(value: string): value is PageKey { return PAGES.some((page) => page.key === value); }
export type SettingsSectionId = "audio" | "asr" | "translation" | "network" | "overlay" | "appearance" | "shortcuts" | "privacy" | "backup" | "about";
export const SETTINGS_SECTION_LABELS: Record<SettingsSectionId, string> = {
  audio: "音频", asr: "语音识别", translation: "翻译服务", network: "网络代理", overlay: "悬浮窗", appearance: "外观与行为", shortcuts: "快捷键", privacy: "数据与隐私", backup: "备份与恢复", about: "关于",
};
export const SETTINGS_GROUPS: ReadonlyArray<{ label: string; sections: ReadonlyArray<SettingsSectionId> }> = [
  { label: "识别与翻译", sections: ["audio", "asr", "translation"] }, { label: "界面与交互", sections: ["overlay", "appearance", "shortcuts"] }, { label: "数据与系统", sections: ["privacy", "backup", "network"] }, { label: "关于", sections: ["about"] },
];
export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "audio";
export function isSettingsSectionId(value: string): value is SettingsSectionId { return Object.prototype.hasOwnProperty.call(SETTINGS_SECTION_LABELS, value); }
export type Route = { page: "live" } | { page: "history" } | { page: "settings"; section: SettingsSectionId };
export function routeTitle(route: Route): string { return PAGES.find((page) => page.key === route.page)?.label ?? ""; }
