import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  className?: string;
}

/** 页面标题区：大号标题 + 说明，操作固定在右侧。 */
export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <header
      className={cn(
        "flex shrink-0 flex-wrap items-end justify-between gap-x-4 gap-y-2 px-6 pb-4 pt-4",
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="text-[20px] font-semibold leading-7 tracking-tight text-ink">{title}</h1>
        {description ? (
          <p className="mt-1 max-w-xl text-[12.5px] leading-5 text-ink-muted">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
