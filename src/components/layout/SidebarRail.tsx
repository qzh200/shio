import { PAGES, type PageKey } from "@/lib/navigation";
import { PAGE_ICONS } from "@/lib/icons";
import { usePipeline } from "@/features/live/usePipeline";
import { cn } from "@/lib/utils";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BrandMark } from "./BrandMark";

export interface SidebarRailProps {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
  version?: string;
  className?: string;
}

/** 左侧图标栏：品牌与主导航；宽度固定，把横向空间留给内容。 */
export function SidebarRail({ active, onNavigate, version, className }: SidebarRailProps) {
  const { state } = usePipeline();
  return (
    <aside
      className={cn(
        "relative z-20 flex w-[68px] shrink-0 flex-col items-center gap-2 border-r border-[var(--rail-border)] bg-rail py-3",
        className,
      )}
    >
      <div className="mb-3 flex h-10 w-10 items-center justify-center">
        <BrandMark className="h-8 w-8" />
      </div>

      <nav aria-label="主导航" className="flex flex-col items-center gap-1.5">
        {PAGES.map((page) => {
          const Icon = PAGE_ICONS[page.key];
          const isActive = page.key === active;
          return (
            <Tooltip key={page.key}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => onNavigate(page.key)}
                  className={cn(
                    "group relative flex h-11 w-11 items-center justify-center rounded-xl outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring/70",
                    isActive
                      ? "bg-accent-soft-strong text-primary shadow-[inset_0_0_0_1px_var(--border-strong)]"
                      : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink",
                  )}
                >
                  <Icon className="h-[19px] w-[19px]" strokeWidth={isActive ? 2.2 : 1.9} aria-hidden="true" />
                  {page.key === "live" && state.running ? (
                    <span
                      data-testid="rail-live-indicator"
                      aria-hidden="true"
                      className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary motion-safe:animate-pulse"
                    />
                  ) : null}
                  <span className="sr-only">{page.label}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" className="flex items-center gap-2">
                {page.label}
                <Kbd>Ctrl {page.shortcut}</Kbd>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </nav>

      <div className="mt-auto flex flex-col items-center gap-2">
        <span className="font-mono text-[10px] tabular-nums text-ink-faint">
          {version ? `v${version}` : "—"}
        </span>
      </div>
    </aside>
  );
}
