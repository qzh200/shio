import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveTheme, useTheme } from "./theme";

afterEach(() => {
  document.documentElement.classList.remove("dark");
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = "";
});

describe("theme", () => {
  it("resolveTheme follows system when mode is system", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("useTheme applies the dark class and reacts to mode changes", () => {
    const { rerender, unmount } = renderHook(({ mode }) => useTheme(mode), {
      initialProps: { mode: "dark" as "light" | "dark" | "system" },
    });
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.theme).toBe("dark");

    rerender({ mode: "light" });
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.dataset.theme).toBe("light");

    unmount();
  });

  it("useTheme follows system preference changes in system mode", () => {
    let prefersDark = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => {
      const mql = {
        get matches() {
          return prefersDark;
        },
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          listeners.add(listener);
        },
        removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          listeners.delete(listener);
        },
        dispatchEvent: () => false,
      };
      return mql as unknown as MediaQueryList;
    });

    try {
      const { unmount } = renderHook(() => useTheme("system"));
      expect(document.documentElement.classList.contains("dark")).toBe(false);

      act(() => {
        prefersDark = true;
        for (const listener of listeners) {
          listener({ matches: true, media: "(prefers-color-scheme: dark)" } as MediaQueryListEvent);
        }
      });
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.dataset.theme).toBe("dark");

      unmount();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
