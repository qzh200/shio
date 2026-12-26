import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/** 加载占位块；尺寸由调用方给出。 */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-lg bg-[color-mix(in_srgb,var(--surface-3)_80%,transparent)]", className)}
      {...props}
    />
  );
}
