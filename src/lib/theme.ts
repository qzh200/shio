import { useEffect, useState } from "react";
import type { ThemeMode } from "@/types";
export type ResolvedTheme = "light" | "dark";
export function resolveTheme(mode: ThemeMode, prefersDark: boolean): ResolvedTheme { return mode === "system" ? (prefersDark ? "dark" : "light") : mode; }
export function systemPrefersDark(): boolean { return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)").matches : false; }
export function applyTheme(theme: ResolvedTheme): void {
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark"); root.dataset.theme = theme; root.style.colorScheme = theme;
}
export function useTheme(mode: ThemeMode): ResolvedTheme {
  const [prefersDark, setPrefersDark] = useState(() => systemPrefersDark());
  // 同步派生当前主题，模式或系统偏好变化时同一次渲染即生效，避免先返回旧值再靠 effect 纠正。
  const resolved = resolveTheme(mode, prefersDark);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setPrefersDark(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  useEffect(() => { applyTheme(resolved); }, [resolved]);
  return resolved;
}
