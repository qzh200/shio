import { describe, expect, it } from "vitest";
import type { ShortcutSettings } from "@/types";
import { makeSettings } from "@/test/fixtures";
import { acceleratorFromEvent, formatAccelerator, GLOBAL_SHORTCUT_ACTIONS, validateShortcuts } from "./shortcuts";
const shortcuts = (overrides: Partial<ShortcutSettings> = {}): ShortcutSettings => ({ ...makeSettings().general.shortcuts, ...overrides });
describe("shortcuts", () => {
  it("exposes the nine backend bindings with labels and descriptions", () => {
    expect(GLOBAL_SHORTCUT_ACTIONS.map((meta) => meta.action)).toEqual(["toggleSession", "togglePause", "toggleOverlay", "toggleOriginal", "toggleClickThrough", "toggleMicMute", "toggleTranslation", "switchTargetLanguage", "cyclePreset"]);
    for (const meta of GLOBAL_SHORTCUT_ACTIONS) expect(meta.label.length > 0 && meta.description.length > 0).toBe(true);
  });
  it("validateShortcuts accepts defaults and validates bindings", () => {
    expect(validateShortcuts(shortcuts())).toBeNull(); expect(validateShortcuts(shortcuts({ cyclePreset: "Ctrl+Alt+P" }))).toBeNull();
    expect(validateShortcuts(shortcuts({ toggleSession: "Space" }))).toContain("需要包含修饰键"); expect(validateShortcuts(shortcuts({ toggleSession: "Ctrl+Shift" }))).toContain("需要指定非修饰键");
    expect(validateShortcuts(shortcuts({ toggleSession: "Hyper+H" }))).toContain("不支持的修饰键"); expect(validateShortcuts(shortcuts({ toggleSession: "Ctrl+" }))).toContain("需要包含修饰键");
    expect(validateShortcuts(shortcuts({ toggleSession: "Ctrl+Hyper+H" }))).toContain("不支持的修饰键");
    const cleared = Object.fromEntries(GLOBAL_SHORTCUT_ACTIONS.map((meta) => [meta.action, ""])) as unknown as ShortcutSettings;
    expect(validateShortcuts(cleared)).toBeNull(); expect(validateShortcuts(shortcuts({ toggleSession: "   " }))).toBeNull();
    expect(validateShortcuts(shortcuts({ togglePause: "ctrl+shift+space" }))).toContain("快捷键冲突"); expect(validateShortcuts(shortcuts({ togglePause: "Shift+Control+Space" }))).toContain("快捷键冲突");
    expect(validateShortcuts(shortcuts({ toggleOverlay: "Ctrl+Shift+Space" }))).toContain("快捷键冲突"); expect(validateShortcuts(shortcuts({ togglePause: "Ctrl+Shift+P" }))).toBeNull();
    const translate = (text: string, params?: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_m, key: string) => String(params?.[key] ?? `{${key}}`));
    expect(validateShortcuts(shortcuts({ toggleSession: "Space" }), translate)).toContain("「开始/停止翻译」");
  });
  it("formatAccelerator normalizes modifier order and key labels", () => {
    const cases: Array<[string, string[]]> = [
      ["Shift+Ctrl+ArrowUp", ["Ctrl", "Shift", "Up"]], ["Ctrl+Shift+Space", ["Ctrl", "Shift", "Space"]], ["Alt+Super+K", ["Alt", "Win", "K"]], ["CommandOrControl+Alt+Enter", ["Ctrl", "Alt", "Enter"]],
      ["Cmd+Escape", ["Ctrl", "Esc"]], ["", []], ["   ", []], ["Ctrl+F12", ["Ctrl", "F12"]], ["Ctrl+Space", ["Ctrl", "Space"]],
    ];
    for (const [input, expected] of cases) expect(formatAccelerator(input)).toEqual(expected);
  });
  it("acceleratorFromEvent builds strings and ignores modifier-only presses", () => {
    const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);
    const cases: Array<[KeyboardEventInit, string | null]> = [
      [{ key: " ", ctrlKey: true, shiftKey: true }, "Ctrl+Shift+Space"], [{ key: "k", ctrlKey: true, altKey: true }, "Ctrl+Alt+K"], [{ key: "ArrowDown", metaKey: true }, "Win+Down"], [{ key: "F5", ctrlKey: true }, "Ctrl+F5"],
      [{ key: "Control", ctrlKey: true }, null], [{ key: "Shift", shiftKey: true }, null], [{ key: "Escape", ctrlKey: true }, null], [{ key: "a" }, null],
    ];
    for (const [init, expected] of cases) expect(acceleratorFromEvent(key(init))).toBe(expected);
  });
});
