import { useState } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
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

const COLLAPSED_STORAGE_KEY = "shio.sidebar.collapsed";

/** 左侧导航栏：品牌与主导航；可收起为图标栏，展开显示文字标签。 */
export function SidebarRail({ active, onNavigate, version, className }: SidebarRailProps) {
  const { state } = usePipeline();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  const toggleCollapsed = () => {
    const next = !collapsed;
    try {
      localStorage.setItem(COLLAPSED_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // 存储不可用时仅保留当前会话内的折叠状态。
    }
    setCollapsed(next);
  };

  return (
    <aside
      id="app-sidebar"
      data-collapsed={collapsed ? "true" : "false"}
      className={cn(
        "group/sidebar relative z-20 flex shrink-0 flex-col border-r border-[var(--rail-border)] bg-rail py-3 transition-[width] duration-200 ease-out motion-reduce:transition-none",
        collapsed ? "w-[68px] items-center" : "w-[208px]",
        className,
      )}
    >
      {collapsed ? (
        <div className="group/rail-toggle relative mb-3 flex h-10 w-10 items-center justify-center">
          <BrandMark className="h-8 w-8 transition-opacity duration-150 group-hover/rail-toggle:opacity-0 group-focus-within/rail-toggle:opacity-0 motion-reduce:transition-none" />
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label="展开侧边栏"
            aria-expanded={false}
            title="展开侧边栏"
            className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg text-ink-muted opacity-0 outline-none transition-[opacity,background-color,color] duration-150 hover:bg-[var(--surface-2)] hover:text-ink focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/70 group-hover/rail-toggle:pointer-events-auto group-hover/rail-toggle:opacity-100 motion-reduce:transition-none"
          >
            <PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="mb-3 flex h-10 items-center gap-2.5 px-4">
          <BrandMark className="h-8 w-8" />
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight text-ink">
            Shio
          </span>
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label="收起侧边栏"
            aria-expanded={true}
            title="收起侧边栏"
            className="pointer-events-none flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-faint opacity-0 outline-none transition-[opacity,background-color,color] duration-150 hover:bg-[var(--surface-2)] hover:text-ink focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/70 group-hover/sidebar:pointer-events-auto group-hover/sidebar:opacity-100 motion-reduce:transition-none"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      <nav
        aria-label="主导航"
        className={cn("flex flex-col gap-1.5", collapsed ? "items-center" : "px-3")}
      >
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
                    "group relative flex items-center rounded-xl outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring/70",
                    collapsed
                      ? "h-11 w-11 justify-center"
                      : "h-10 w-full gap-2.5 px-3 text-[13px] font-medium",
                    isActive
                      ? "bg-accent-soft-strong text-primary shadow-[inset_0_0_0_1px_var(--border-strong)]"
                      : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink",
                  )}
                >
                  <Icon
                    className={cn("shrink-0", collapsed ? "h-[19px] w-[19px]" : "h-[18px] w-[18px]")}
                    strokeWidth={isActive ? 2.2 : 1.9}
                    aria-hidden="true"
                  />
                  <span className={cn(collapsed ? "sr-only" : "min-w-0 flex-1 truncate text-left")}>
                    {page.label}
                  </span>
                  {page.key === "live" && state.running ? (
                    <span
                      data-testid="rail-live-indicator"
                      aria-hidden="true"
                      className={cn(
                        "h-1.5 w-1.5 rounded-full bg-primary motion-safe:animate-pulse",
                        collapsed ? "absolute right-1.5 top-1.5" : "ml-auto",
                      )}
                    />
                  ) : null}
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

      <div
        className={cn(
          "mt-auto flex flex-col gap-2",
          collapsed ? "items-center" : "w-full px-4",
        )}
      >
        <span className="font-mono text-[10px] tabular-nums text-ink-faint">
          {version ? `v${version}` : "—"}
        </span>
      </div>
    </aside>
  );
}
