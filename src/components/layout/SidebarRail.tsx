import { AudioLines, History, Search, Settings, type LucideIcon } from "lucide-react";
import { PAGES, type PageKey } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const PAGE_ICONS: Record<PageKey, LucideIcon> = {
  live: AudioLines,
  history: History,
  settings: Settings,
};

export interface SidebarRailProps {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
  onOpenPalette: () => void;
  version?: string;
  className?: string;
}

/** 左侧图标栏：品牌、主导航与命令面板入口；宽度固定，把横向空间留给内容。 */
export function SidebarRail({
  active,
  onNavigate,
  onOpenPalette,
  version,
  className,
}: SidebarRailProps) {
  return (
    <aside
      className={cn(
        "relative z-20 flex w-[68px] shrink-0 flex-col items-center gap-2 border-r border-line bg-rail/90 py-3 backdrop-blur-xl",
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="mb-3 flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-primary/70 text-primary-foreground shadow-[0_10px_24px_-10px_var(--accent-glow)]"
      >
        <AudioLines className="h-[18px] w-[18px]" strokeWidth={2.4} />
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
                  {isActive ? (
                    <span
                      aria-hidden="true"
                      className="absolute -left-[19px] top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-primary shadow-[0_0_12px_var(--accent-glow)]"
                    />
                  ) : null}
                  <Icon className="h-[19px] w-[19px]" strokeWidth={isActive ? 2.2 : 1.9} aria-hidden="true" />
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
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onOpenPalette}
              aria-label="打开命令面板"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-line-strong bg-[var(--surface-2)]/70 text-ink-muted outline-none transition-colors hover:border-primary/40 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <Search className="h-4 w-4" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" className="flex items-center gap-2">
            命令面板
            <Kbd>Ctrl K</Kbd>
          </TooltipContent>
        </Tooltip>
        <span className="font-mono text-[10px] tabular-nums text-ink-faint">
          {version ? `v${version}` : "—"}
        </span>
      </div>
    </aside>
  );
}
