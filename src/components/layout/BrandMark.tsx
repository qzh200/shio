import { cn } from "@/lib/utils";

export interface BrandMarkProps {
  className?: string;
}

/**
 * Shio 品牌标记：一道单波浪 + 一条青色字幕短条。
 * 与应用图标（src/assets/app-icon.svg / src-tauri/icons）同一几何：
 * 波浪取前景色、字幕条取主色，随主题令牌变化。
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
        d="M6 17.5 C 10 11.8, 14.6 11.8, 17.5 15.6 S 23.2 19.4, 26 14.5"
        stroke="var(--text-strong)"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <rect x="9.4" y="22.8" width="13.2" height="2.6" rx="1.3" fill="hsl(var(--primary))" />
    </svg>
  );
}
