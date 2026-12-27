import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveTheme, useTheme } from "./theme";
afterEach(() => { document.documentElement.classList.remove("dark"); delete document.documentElement.dataset.theme; document.documentElement.style.colorScheme = ""; });
describe("theme", () => {
  it("resolveTheme follows system when mode is system", () => {
    expect([resolveTheme("system", true), resolveTheme("system", false), resolveTheme("light", true), resolveTheme("dark", false)]).toEqual(["dark", "light", "light", "dark"]);
  });
  it("useTheme applies the dark class and reacts to mode changes", () => {
    const { rerender, unmount } = renderHook(({ mode }) => useTheme(mode), { initialProps: { mode: "dark" as "light" | "dark" | "system" } });
    expect(document.documentElement.classList.contains("dark")).toBe(true); expect(document.documentElement.dataset.theme).toBe("dark");
    rerender({ mode: "light" });
    expect(document.documentElement.classList.contains("dark")).toBe(false); expect(document.documentElement.dataset.theme).toBe("light");
    unmount();
  });
  it("useTheme follows system preference changes in system mode", () => {
    let prefersDark = false, listener: ((event: MediaQueryListEvent) => void) | undefined;
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      get matches() { return prefersDark; }, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
      addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => { listener = cb; }, removeEventListener: () => {},
    }) as unknown as MediaQueryList);
    try {
      const { unmount } = renderHook(() => useTheme("system"));
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      act(() => { prefersDark = true; listener?.({ matches: true, media: "(prefers-color-scheme: dark)" } as MediaQueryListEvent); });
      expect(document.documentElement.classList.contains("dark")).toBe(true); expect(document.documentElement.dataset.theme).toBe("dark");
      unmount();
    } finally { window.matchMedia = originalMatchMedia; }
  });
});
