import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";
const hsl = (name: string) => `hsl(var(--${name}) / <alpha-value>)`;
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        background: hsl("background"), foreground: hsl("foreground"), primary: { DEFAULT: hsl("primary"), foreground: hsl("primary-foreground"), text: hsl("primary-text") }, muted: { DEFAULT: hsl("muted"), foreground: hsl("muted-foreground") },
        destructive: { DEFAULT: hsl("destructive"), foreground: hsl("destructive-foreground"), text: hsl("destructive-text") }, success: { DEFAULT: hsl("success"), text: hsl("success-text") }, warning: { DEFAULT: hsl("warning"), text: hsl("warning-text") },
        border: hsl("border"), ring: hsl("ring"), line: "var(--border-subtle)", "line-strong": "var(--border-strong)", surface: { 1: "var(--surface-1)", 2: "var(--surface-2)", 3: "var(--surface-3)" },
        ink: { DEFAULT: "var(--text-strong)", muted: "var(--text-muted)", faint: "var(--text-faint)" }, "accent-soft": "var(--accent-soft)", "accent-soft-strong": "var(--accent-soft-strong)", rail: "var(--rail)",
      },
      borderRadius: { lg: "var(--radius)", md: "calc(var(--radius) - 2px)", sm: "calc(var(--radius) - 4px)" },
      boxShadow: { panel: "var(--panel-shadow)", lift: "0 12px 32px -16px rgba(0, 0, 0, 0.55)" },
      fontFamily: {
        sans: ["Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", "system-ui", "sans-serif"], mono: ["Cascadia Code", "Cascadia Mono", "ui-monospace", "Consolas", "monospace"],
      },
    },
  },
  plugins: [tailwindcssAnimate],
} satisfies Config;
