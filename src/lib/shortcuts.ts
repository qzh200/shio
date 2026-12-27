import type { ShortcutSettings } from "@/types";
import type { Translate } from "@/lib/i18n";
import { PAGES } from "@/lib/navigation";
export type ShortcutAction = keyof ShortcutSettings;
export interface ShortcutActionMeta { action: ShortcutAction; label: string; description: string }
export const GLOBAL_SHORTCUT_ACTIONS: ReadonlyArray<ShortcutActionMeta> = [
  { action: "toggleSession", label: "开始/停止翻译", description: "在任意窗口下启停当前翻译会话" }, { action: "toggleOverlay", label: "显示/隐藏悬浮字幕窗", description: "切换悬浮窗可见性" }, { action: "togglePause", label: "暂停/继续翻译", description: "会话进行中暂停或继续采集与翻译" }, { action: "toggleClickThrough", label: "切换点击穿透", description: "让悬浮窗不再拦截鼠标点击" },
];
export const WINDOW_SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: "Ctrl+K", label: "命令面板" }, { keys: "Ctrl+F", label: "搜索实时字幕" }, { keys: "Ctrl+B", label: "展开/收起侧边栏" },
  ...PAGES.map(({ shortcut, label }) => ({ keys: `Ctrl+${shortcut}`, label })),
  { keys: "?", label: "快捷键帮助" },
];
const MODIFIERS: Record<string, true> = { ctrl: true, control: true, alt: true, shift: true, super: true, cmd: true, command: true, commandorcontrol: true, cmdorctrl: true };
const ORDER: readonly string[] = ["Ctrl", "Alt", "Shift", "Win"];
const KEY_LABELS: Record<string, string> = { " ": "Space", space: "Space", arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right", escape: "Esc", esc: "Esc", enter: "Enter", backspace: "Backspace", tab: "Tab" };
const splitParts = (accelerator: string) => accelerator.trim().split("+").map((part) => part.trim()).filter(Boolean);
const normalizeModifier = (token: string): string => {
  const lower = token.toLowerCase();
  return ["control", "commandorcontrol", "cmdorctrl", "cmd", "command", "ctrl"].includes(lower) ? "Ctrl" : lower === "super" ? "Win" : lower === "alt" ? "Alt" : "Shift";
};
/** 把快捷键字符串拆成用于键帽显示的片段；空字符串返回空数组。 */
export function formatAccelerator(accelerator: string): string[] {
  const parts = splitParts(accelerator);
  if (parts.length === 0) return [];
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1).map(normalizeModifier);
  return [...ORDER.filter((modifier) => modifiers.includes(modifier)), KEY_LABELS[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key)];
}
/** 校验快捷键绑定：每条非空绑定需含修饰键，且不能重复。返回首条错误或 `null`。 */
export function validateShortcuts(shortcuts: ShortcutSettings, t: Translate = (text) => text): string | null {
  const seen = new Map<string, ShortcutAction>();
  for (const meta of GLOBAL_SHORTCUT_ACTIONS) {
    const raw = shortcuts[meta.action].trim();
    if (raw === "") continue;
    const label = t(meta.label), parts = splitParts(raw), key = parts[parts.length - 1], modifiers = parts.slice(0, -1);
    if (parts.length < 2) return t("「{label}」需要包含修饰键（如 Ctrl+Shift+Space）", { label });
    if (modifiers.length === 0 || modifiers.some((mod) => !MODIFIERS[mod.toLowerCase()])) return t("「{label}」包含不支持的修饰键", { label });
    if (key === "" || MODIFIERS[key.toLowerCase()]) return t("「{label}」需要指定非修饰键", { label });
    const normalizedMods = modifiers.map(normalizeModifier);
    const canonical = [...ORDER.filter((m) => normalizedMods.includes(m)), key.toLowerCase()].join("+");
    const existing = seen.get(canonical);
    if (existing !== undefined) {
      const other = GLOBAL_SHORTCUT_ACTIONS.find((item) => item.action === existing)?.label ?? "";
      return t("「{label}」与「{other}」的快捷键冲突", { label, other: t(other) });
    }
    seen.set(canonical, meta.action);
  }
  return null;
}
/** 把键盘事件转换为快捷键字符串；只有修饰键时返回 `null`。 */
export function acceleratorFromEvent(event: KeyboardEvent): string | null {
  const key = event.key;
  if (["Control", "Shift", "Alt", "Meta", "OS", "Escape"].includes(key)) return null;
  const modifiers = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Win"].filter(Boolean);
  if (modifiers.length === 0) return null;
  return [...modifiers, key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key.startsWith("Arrow") ? key.slice(5) : key].join("+");
}
