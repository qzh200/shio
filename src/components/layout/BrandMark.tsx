import { cn } from "@/lib/utils";

export interface BrandMarkProps {
  className?: string;
}

/**
 * Shio 品牌标记：两道潮汐弧线 + 一条字幕基线。
 * 与应用图标（src/assets/app-icon.svg / src-tauri/icons）同构，
 * 弧线取主色、基线取前景色，随主题令牌变化。
 */
export function BrandMark({ className }: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={cn("block shrink-0", className)}
    >
      <path
        d="M5 16.5A11 11 0 0 1 27 16.5"
        stroke="hsl(var(--primary))"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      <path
        d="M10 22.5A6.5 6.5 0 0 1 22 22.5"
        stroke="hsl(var(--primary))"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <rect x="10.5" y="26" width="11" height="2.8" rx="1.4" fill="var(--text-strong)" />
    </svg>
  );
}
