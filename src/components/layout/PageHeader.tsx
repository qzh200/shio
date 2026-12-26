import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  className?: string;
}

/** 页面顶栏：紧凑标题 + 描述，操作固定右侧，下方发丝边框与工作区分隔。 */
export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <header
      className={cn(
        "flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-[var(--background)] px-5 py-2.5",
        className,
      )}
    >
      <div className="min-w-0">
        <h1 className="text-sm font-semibold leading-5 tracking-tight text-foreground">{title}</h1>
        {description ? (
          <p className="mt-0.5 text-xs leading-4 text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </header>
  );
}
