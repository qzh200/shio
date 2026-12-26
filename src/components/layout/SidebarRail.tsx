import { useState } from "react";
import { Download, LoaderCircle, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import {
  PAGES,
  SETTINGS_GROUPS,
  SETTINGS_SECTION_LABELS,
  type PageKey,
  type Route,
  type SettingsSectionId,
} from "@/lib/navigation";
import { PAGE_ICONS, SETTINGS_SECTION_ICONS } from "@/lib/icons";
import { usePipeline } from "@/features/live/usePipeline";
import { cn } from "@/lib/utils";
import type { UpdateInfo } from "@/types";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BrandMark } from "./BrandMark";

export interface SidebarRailProps {
  route: Route;
  onNavigate: (page: PageKey, section?: SettingsSectionId) => void;
  version?: string;
  /** 可用更新；非空时品牌图标区域显示「点击更新」。 */
  update?: UpdateInfo | null;
  updating?: boolean;
  onInstallUpdate?: () => void;
  className?: string;
}

const COLLAPSED_STORAGE_KEY = "shio.sidebar.collapsed";

/** 左侧导航栏：品牌与主导航；设置展开为多级分区路由，可收起为图标栏。 */
export function SidebarRail({
  route,
  onNavigate,
  version,
  update = null,
  updating = false,
  onInstallUpdate,
  className,
}: SidebarRailProps) {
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

  const activeSettingsSection = route.page === "settings" ? route.section : null;
  const versionLabel = version ? `v${version}` : "—";
  const updateTitle = update ? `发现新版本 v${update.version}，点击更新` : undefined;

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
        <div
          className="group/rail-toggle relative mb-3 flex h-10 w-10 items-center justify-center"
          title={version ? `Shio ${versionLabel}` : "Shio"}
        >
          <BrandMark className="h-8 w-8 transition-opacity duration-150 group-hover/rail-toggle:opacity-0 group-focus-within/rail-toggle:opacity-0 motion-reduce:transition-none" />
          {update ? (
            <button
              type="button"
              onClick={onInstallUpdate}
              disabled={updating}
              aria-label={updateTitle}
              title={updateTitle}
              className="absolute -right-0.5 -top-0.5 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-70"
            >
              {updating ? (
                <LoaderCircle className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-2.5 w-2.5" aria-hidden="true" />
              )}
            </button>
          ) : null}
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
          <BrandMark className="h-8 w-8 shrink-0" />
          <div className="min-w-0 flex-1" title={version ? `Shio ${versionLabel}` : "Shio"}>
            <span className="block truncate text-[15px] font-semibold leading-5 tracking-tight text-ink">
              Shio
            </span>
            {update ? (
              <button
                type="button"
                onClick={onInstallUpdate}
                disabled={updating}
                title={updateTitle}
                className="flex max-w-full items-center gap-1 truncate text-left text-[10.5px] font-medium leading-4 text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-70"
              >
                {updating ? (
                  <LoaderCircle className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3 w-3 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{updating ? "更新中…" : "点击更新"}</span>
              </button>
            ) : (
              <span className="block truncate font-mono text-[10px] leading-4 tabular-nums text-ink-faint">
                {versionLabel}
              </span>
            )}
          </div>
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
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto",
          collapsed ? "items-center" : "px-3",
        )}
      >
        {PAGES.map((page) => {
          const Icon = PAGE_ICONS[page.key];
          const isActive = page.key === route.page;
          return (
            <div key={page.key} className="flex flex-col">
              <Tooltip>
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

              {page.key === "settings" && activeSettingsSection !== null && !collapsed ? (
                <div
                  data-testid="sidebar-settings-sections"
                  className="ml-[18px] mt-1.5 flex flex-col gap-1 border-l border-line pl-2.5"
                >
                  {SETTINGS_GROUPS.map((group) => (
                    <div key={group.label} className="flex flex-col gap-0.5">
                      <span className="px-2 pb-0.5 text-[10px] font-medium leading-4 tracking-wide text-ink-faint">
                        {group.label}
                      </span>
                      {group.sections.map((section) => {
                        const SectionIcon = SETTINGS_SECTION_ICONS[section];
                        const current = activeSettingsSection === section;
                        return (
                          <button
                            key={section}
                            type="button"
                            aria-current={current ? "page" : undefined}
                            onClick={() => onNavigate("settings", section)}
                            className={cn(
                              "flex h-7 w-full items-center gap-2 rounded-lg px-2 text-left text-[12px] font-medium outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring/70",
                              current
                                ? "bg-accent-soft-strong text-ink shadow-[inset_0_0_0_1px_var(--border-subtle)]"
                                : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink",
                            )}
                          >
                            <SectionIcon
                              className={cn(
                                "h-[15px] w-[15px] shrink-0",
                                current ? "text-primary" : "text-ink-faint",
                              )}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {SETTINGS_SECTION_LABELS[section]}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
