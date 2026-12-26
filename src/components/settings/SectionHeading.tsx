import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export interface SectionHeadingProps {
  titleId?: string;
  title: string;
  description: string;
  icon: LucideIcon;
  /** 右侧操作（如「重新检测」「恢复本节默认」）。 */
  action?: ReactNode;
}

/** 设置分区/就绪条的标题行：图标磁贴 + 标题 + 说明 + 可选右侧操作。 */
export function SectionHeading({
  titleId,
  title,
  description,
  icon: Icon,
  action,
}: SectionHeadingProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-[var(--surface-2)] text-primary">
          <Icon className="h-[15px] w-[15px]" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 id={titleId} className="text-[14px] font-semibold leading-5 tracking-tight text-ink">
            {title}
          </h2>
          <p className="mt-0.5 text-xs leading-5 text-ink-muted">{description}</p>
        </div>
      </div>
      {action ? <div className="ml-auto flex shrink-0 items-center">{action}</div> : null}
    </div>
  );
}
