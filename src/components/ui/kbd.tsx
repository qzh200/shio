import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/** 键盘按键提示（快捷键、焦点说明）。 */
export function Kbd({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-[6px] border border-line-strong bg-[var(--surface-2)] px-1.5 font-mono text-[10.5px] font-medium leading-none text-ink-muted",
        className,
      )}
      {...props}
    />
  );
}
