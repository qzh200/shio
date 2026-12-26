import { describe, expect, it } from "vitest";
import type { ShortcutSettings } from "@/types";
import { makeSettings } from "@/test/fixtures";
import {
  acceleratorFromEvent,
  formatAccelerator,
  GLOBAL_SHORTCUT_ACTIONS,
  validateShortcuts,
} from "./shortcuts";

function shortcuts(overrides: Partial<ShortcutSettings> = {}): ShortcutSettings {
  return { ...makeSettings().general.shortcuts, ...overrides };
}

describe("GLOBAL_SHORTCUT_ACTIONS", () => {
  it("exposes the nine backend bindings with labels and descriptions", () => {
    expect(GLOBAL_SHORTCUT_ACTIONS).toHaveLength(9);
    expect(GLOBAL_SHORTCUT_ACTIONS.map((meta) => meta.action)).toEqual([
      "toggleSession",
      "togglePause",
      "toggleOverlay",
      "toggleOriginal",
      "toggleClickThrough",
      "toggleMicMute",
      "toggleTranslation",
      "switchTargetLanguage",
      "cyclePreset",
    ]);
    for (const meta of GLOBAL_SHORTCUT_ACTIONS) {
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeGreaterThan(0);
    }
  });
});

describe("validateShortcuts", () => {
  it("accepts the default bindings (including an unbound cyclePreset)", () => {
    expect(validateShortcuts(shortcuts())).toBeNull();
    expect(validateShortcuts(shortcuts({ cyclePreset: "Ctrl+Alt+P" }))).toBeNull();
  });

  it("rejects bindings without a modifier or key", () => {
    expect(validateShortcuts(shortcuts({ toggleSession: "Space" }))).toContain("需要包含修饰键");
    expect(validateShortcuts(shortcuts({ toggleSession: "Ctrl+Shift" }))).toContain("需要指定非修饰键");
    expect(validateShortcuts(shortcuts({ toggleSession: "Hyper+H" }))).toContain("不支持的修饰键");
    expect(validateShortcuts(shortcuts({ toggleSession: "Ctrl+" }))).toContain("需要包含修饰键");
    expect(validateShortcuts(shortcuts({ toggleSession: "Ctrl+Hyper+H" }))).toContain("不支持的修饰键");
  });

  it("treats empty bindings as unbound and allows clearing all", () => {
    const cleared = Object.fromEntries(GLOBAL_SHORTCUT_ACTIONS.map((meta) => [meta.action, ""])) as unknown as ShortcutSettings;
    expect(validateShortcuts(cleared)).toBeNull();
    expect(validateShortcuts(shortcuts({ toggleSession: "   " }))).toBeNull();
  });

  it("rejects duplicates case-insensitively and across modifier aliases/order", () => {
    expect(validateShortcuts(shortcuts({ togglePause: "ctrl+shift+space" }))).toContain("快捷键冲突");
    expect(validateShortcuts(shortcuts({ togglePause: "Shift+Control+Space" }))).toContain("快捷键冲突");
    expect(validateShortcuts(shortcuts({ toggleOverlay: "Ctrl+Shift+Space" }))).toContain("快捷键冲突");
    expect(validateShortcuts(shortcuts({ togglePause: "Ctrl+Shift+P" }))).toBeNull();
  });

  it("uses the translate function for labels and messages", () => {
    const translate = (text: string, params?: Record<string, string | number>) =>
      text.replace(/\{(\w+)\}/g, (_m, key: string) => String(params?.[key] ?? `{${key}}`));
    const message = validateShortcuts(shortcuts({ toggleSession: "Space" }), translate);
    expect(message).toContain("「开始/停止翻译」");
  });
});

describe("formatAccelerator", () => {
  it("normalizes modifier order and key labels", () => {
    expect(formatAccelerator("Shift+Ctrl+ArrowUp")).toEqual(["Ctrl", "Shift", "Up"]);
    expect(formatAccelerator("Ctrl+Shift+Space")).toEqual(["Ctrl", "Shift", "Space"]);
    expect(formatAccelerator("Alt+Super+K")).toEqual(["Alt", "Win", "K"]);
    expect(formatAccelerator("CommandOrControl+Alt+Enter")).toEqual(["Ctrl", "Alt", "Enter"]);
    expect(formatAccelerator("Cmd+Escape")).toEqual(["Ctrl", "Esc"]);
  });

  it("returns an empty list for blank input and keeps multi-char keys", () => {
    expect(formatAccelerator("")).toEqual([]);
    expect(formatAccelerator("   ")).toEqual([]);
    expect(formatAccelerator("Ctrl+F12")).toEqual(["Ctrl", "F12"]);
    expect(formatAccelerator("Ctrl+Space")).toEqual(["Ctrl", "Space"]);
  });
});

describe("acceleratorFromEvent", () => {
  const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

  it("builds accelerator strings from modifier state", () => {
    expect(acceleratorFromEvent(key({ key: " ", ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+Space");
    expect(acceleratorFromEvent(key({ key: "k", ctrlKey: true, altKey: true }))).toBe("Ctrl+Alt+K");
    expect(acceleratorFromEvent(key({ key: "ArrowDown", metaKey: true }))).toBe("Win+Down");
    expect(acceleratorFromEvent(key({ key: "F5", ctrlKey: true }))).toBe("Ctrl+F5");
  });

  it("returns null for modifier-only presses, Escape and unmodified keys", () => {
    expect(acceleratorFromEvent(key({ key: "Control", ctrlKey: true }))).toBeNull();
    expect(acceleratorFromEvent(key({ key: "Shift", shiftKey: true }))).toBeNull();
    expect(acceleratorFromEvent(key({ key: "Escape", ctrlKey: true }))).toBeNull();
    expect(acceleratorFromEvent(key({ key: "a" }))).toBeNull();
  });
});
