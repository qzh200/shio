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

export interface AppHeaderProps {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
  version?: string;
  className?: string;
}

/** 顶部应用栏：左侧品牌，中间分段导航，右侧版本；对齐 cc-switch 的顶栏结构。 */
export function AppHeader({ active, onNavigate, version, className }: AppHeaderProps) {
  return (
    <header
      className={cn(
        "sticky top-0 z-30 shrink-0 border-b border-border bg-card",
        className,
      )}
    >
      <div className="mx-auto flex h-14 w-full max-w-[1180px] items-center gap-4 px-6">
        <div className="flex min-w-0 items-center gap-2">
          <AudioLines className="h-[18px] w-[18px] shrink-0 text-primary" aria-hidden="true" />
          <span className="text-[15px] font-semibold tracking-tight text-foreground">Shio</span>
        </div>

        <nav
          aria-label="主导航"
          className="mx-auto flex items-center gap-0.5 rounded-lg bg-muted p-0.5"
        >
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
                  "inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  isActive
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="h-[15px] w-[15px] shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex min-w-0 items-center justify-end text-[11px] text-muted-foreground">
          {version ? <span className="font-mono tabular-nums">v{version}</span> : null}
        </div>
      </div>
    </header>
  );
}
