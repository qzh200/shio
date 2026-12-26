import { AudioLines, History, Settings, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type PageKey = "live" | "history" | "settings";

interface NavItem {
  key: PageKey;
  label: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { key: "live", label: "实时翻译", icon: AudioLines },
  { key: "history", label: "历史记录", icon: History },
  { key: "settings", label: "设置", icon: Settings },
];

export interface AppSidebarProps {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
  version?: string;
  className?: string;
}

/** 固定工作台侧栏：品牌、主导航与版本；与内容区以发丝边框分隔。 */
export function AppSidebar({ active, onNavigate, version, className }: AppSidebarProps) {
  return (
    <aside
      className={cn(
        "flex w-[196px] shrink-0 flex-col border-r border-border bg-[var(--sidebar)]",
        className,
      )}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 px-3.5">
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-primary/15 text-primary">
          <AudioLines className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 leading-none">
          <div className="text-[13.5px] font-semibold tracking-tight text-foreground">Shio</div>
        </div>
      </div>

      <nav aria-label="主导航" className="flex flex-col gap-0.5 px-2 py-2">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = item.key === active;
          return (
            <button
              key={item.key}
              type="button"
              aria-current={isActive ? "page" : undefined}
              onClick={() => onNavigate(item.key)}
              className={cn(
                "group relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                isActive
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              {isActive ? (
                <span
                  aria-hidden="true"
                  className="absolute bottom-1.5 left-0 top-1.5 w-0.5 rounded-full bg-primary"
                />
              ) : null}
              <Icon
                className={cn(
                  "h-[15px] w-[15px] shrink-0 transition-colors",
                  isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground",
                )}
                aria-hidden="true"
              />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="mt-auto px-3.5 py-3 font-mono text-[10.5px] tabular-nums text-muted-foreground/70">
        {version ? `v${version}` : "—"}
      </div>
    </aside>
  );
}
