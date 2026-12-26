import type { ShortcutSettings } from "@/types";

export type ShortcutAction = keyof ShortcutSettings;

export interface ShortcutActionMeta {
  action: ShortcutAction;
  label: string;
  description: string;
}

/** 全局快捷键动作清单；顺序即设置页与快捷键帮助中的展示顺序。 */
export const GLOBAL_SHORTCUT_ACTIONS: ReadonlyArray<ShortcutActionMeta> = [
  {
    action: "toggleSession",
    label: "开始/停止翻译",
    description: "在任意窗口下启停当前翻译会话",
  },
  {
    action: "togglePause",
    label: "暂停/继续翻译",
    description: "会话进行中暂停或继续采集与翻译",
  },
  {
    action: "toggleOverlay",
    label: "显示/隐藏悬浮字幕窗",
    description: "切换悬浮窗可见性",
  },
  {
    action: "toggleOriginal",
    label: "显示/隐藏原文",
    description: "切换悬浮窗中的原文行",
  },
  {
    action: "toggleClickThrough",
    label: "切换点击穿透",
    description: "让悬浮窗不再拦截鼠标点击",
  },
];

/** 窗口内固定快捷键（不可自定义）：快捷键设置分区、快捷键帮助共用。 */
export const WINDOW_SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: "Ctrl+K", label: "命令面板" },
  { keys: "Ctrl+1", label: "实时翻译" },
  { keys: "Ctrl+2", label: "历史记录" },
  { keys: "Ctrl+3", label: "设置" },
];

const MODIFIERS = new Set([
  "ctrl",
  "control",
  "alt",
  "shift",
  "super",
  "cmd",
  "command",
  "commandorcontrol",
  "cmdorctrl",
]);

/** 规范化修饰键名称，便于比较与显示。 */
function normalizeModifier(token: string): string {
  const lower = token.toLowerCase();
  if (lower === "control") return "Ctrl";
  if (lower === "commandorcontrol" || lower === "cmdorctrl" || lower === "cmd" || lower === "command") {
    return "Ctrl";
  }
  if (lower === "super") return "Win";
  if (lower === "ctrl") return "Ctrl";
  if (lower === "alt") return "Alt";
  return "Shift";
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
  const trimmed = accelerator.trim();
  if (trimmed === "") return [];
  const parts = trimmed.split("+").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return [];
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1).map(normalizeModifier);
  const ordered = ORDER.filter((modifier) => modifiers.includes(modifier));
  const keyLabel = KEY_LABELS[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key);
  return [...ordered, keyLabel];
}

/** 校验快捷键绑定：每条非空绑定需含修饰键，且不能重复。返回首条错误或 `null`。 */
export function validateShortcuts(shortcuts: ShortcutSettings): string | null {
  const seen = new Map<string, ShortcutAction>();
  for (const meta of GLOBAL_SHORTCUT_ACTIONS) {
    const raw = shortcuts[meta.action].trim();
    if (raw === "") continue;
    const parts = raw.split("+").map((part) => part.trim()).filter(Boolean);
    if (parts.length < 2) {
      return `「${meta.label}」需要包含修饰键（如 Ctrl+Shift+Space）`;
    }
    const key = parts[parts.length - 1];
    const modifiers = parts.slice(0, -1);
    if (modifiers.length === 0 || modifiers.some((mod) => !MODIFIERS.has(mod.toLowerCase()))) {
      return `「${meta.label}」包含不支持的修饰键`;
    }
    if (key === "" || MODIFIERS.has(key.toLowerCase())) {
      return `「${meta.label}」需要指定非修饰键`;
    }
    const normalizedMods = modifiers.map(normalizeModifier);
    const canonical = [...ORDER.filter((m) => normalizedMods.includes(m)), key.toLowerCase()].join("+");
    const existing = seen.get(canonical);
    if (existing !== undefined) {
      return `「${meta.label}」与「${GLOBAL_SHORTCUT_ACTIONS.find((item) => item.action === existing)?.label}」的快捷键冲突`;
    }
    seen.set(canonical, meta.action);
  }
  return null;
}

/** 把键盘事件转换为快捷键字符串；只有修饰键时返回 `null`。 */
export function acceleratorFromEvent(event: KeyboardEvent): string | null {
  const key = event.key;
  if (["Control", "Shift", "Alt", "Meta", "OS"].includes(key)) return null;
  if (key === "Escape") return null;
  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push("Ctrl");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (event.metaKey) modifiers.push("Win");
  if (modifiers.length === 0) return null;
  let mainKey = key;
  if (key === " ") mainKey = "Space";
  else if (key.length === 1) mainKey = key.toUpperCase();
  else if (key.startsWith("Arrow")) mainKey = key.slice(5);
  else if (key === "Escape") mainKey = "Esc";
  return [...modifiers, mainKey].join("+");
}
