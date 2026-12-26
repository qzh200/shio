import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden="true" className={cn("animate-pulse rounded-lg bg-[color-mix(in_srgb,var(--surface-3)_80%,transparent)]", className)} {...props} />;
}
