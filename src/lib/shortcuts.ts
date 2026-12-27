import type { ShortcutSettings } from "@/types";
import type { Translate } from "@/lib/i18n";
export type ShortcutAction = keyof ShortcutSettings;
export interface ShortcutActionMeta {
  action: ShortcutAction;
  label: string;
  description: string;
}
export const GLOBAL_SHORTCUT_ACTIONS: ReadonlyArray<ShortcutActionMeta> = [
  { action: "toggleSession", label: "开始/停止翻译", description: "在任意窗口下启停当前翻译会话" },
  { action: "togglePause", label: "暂停/继续翻译", description: "会话进行中暂停或继续采集与翻译" },
  { action: "toggleOverlay", label: "显示/隐藏悬浮字幕窗", description: "切换悬浮窗可见性" },
  { action: "toggleOriginal", label: "显示/隐藏原文", description: "切换悬浮窗中的原文行" },
  { action: "toggleClickThrough", label: "切换点击穿透", description: "让悬浮窗不再拦截鼠标点击" },
  { action: "toggleMicMute", label: "麦克风静音/取消静音", description: "静音或恢复麦克风采集（系统声音 + 麦克风或麦克风来源）" },
  { action: "toggleTranslation", label: "显示/隐藏译文", description: "切换悬浮窗中的译文行" },
  { action: "switchTargetLanguage", label: "切换目标语言", description: "在主目标语言与副目标语言之间切换" },
  { action: "cyclePreset", label: "切换场景预设", description: "按顺序切换到下一个场景预设" },
];
export const WINDOW_SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: "Ctrl+K", label: "命令面板" },
  { keys: "Ctrl+F", label: "搜索实时字幕" },
  { keys: "Ctrl+B", label: "展开/收起侧边栏" },
  { keys: "Ctrl+1", label: "实时翻译" },
  { keys: "Ctrl+2", label: "历史记录" },
  { keys: "Ctrl+3", label: "设置" },
  { keys: "Ctrl+4", label: "统计" },
  { keys: "?", label: "快捷键帮助" },
];
const MODIFIERS: Record<string, true> = {
  ctrl: true, control: true, alt: true, shift: true, super: true, cmd: true,
  command: true, commandorcontrol: true, cmdorctrl: true,
};
function normalizeModifier(token: string): string {
  const lower = token.toLowerCase();
  if (["control", "commandorcontrol", "cmdorctrl", "cmd", "command", "ctrl"].includes(lower)) return "Ctrl";
  if (lower === "super") return "Win";
  return lower === "alt" ? "Alt" : "Shift";
}
const KEY_LABELS: Record<string, string> = {
  " ": "Space",
  space: "Space",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  escape: "Esc",
  esc: "Esc",
  enter: "Enter",
  backspace: "Backspace",
  tab: "Tab",
};
const ORDER = ["Ctrl", "Alt", "Shift", "Win"];
/** 把快捷键字符串拆成用于键帽显示的片段；空字符串返回空数组。 */
export function formatAccelerator(accelerator: string): string[] {
  const parts = accelerator.trim().split("+").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return [];
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1).map(normalizeModifier);
  return [
    ...ORDER.filter((modifier) => modifiers.includes(modifier)),
    KEY_LABELS[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key),
  ];
}
/** 校验快捷键绑定：每条非空绑定需含修饰键，且不能重复。返回首条错误或 `null`。 */
export function validateShortcuts(shortcuts: ShortcutSettings, t: Translate = (text) => text): string | null {
  const seen = new Map<string, ShortcutAction>();
  for (const meta of GLOBAL_SHORTCUT_ACTIONS) {
    const raw = shortcuts[meta.action].trim();
    if (raw === "") continue;
    const label = t(meta.label);
    const parts = raw.split("+").map((part) => part.trim()).filter(Boolean);
    if (parts.length < 2) return t("「{label}」需要包含修饰键（如 Ctrl+Shift+Space）", { label });
    const key = parts[parts.length - 1];
    const modifiers = parts.slice(0, -1);
    if (modifiers.length === 0 || modifiers.some((mod) => !MODIFIERS[mod.toLowerCase()])) {
      return t("「{label}」包含不支持的修饰键", { label });
    }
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
  const modifiers = [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Win",
  ].filter(Boolean);
  if (modifiers.length === 0) return null;
  const mainKey =
    key === " " ? "Space"
    : key.length === 1 ? key.toUpperCase()
    : key.startsWith("Arrow") ? key.slice(5)
    : key;
  return [...modifiers, mainKey].join("+");
}
