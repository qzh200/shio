import { motion, useReducedMotion } from "framer-motion";
import {
  AudioLines,
  History,
  Monitor,
  Moon,
  Settings,
  Sun,
  Waves,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { ThemeMode } from "@/types";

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

const THEME_META: Record<ThemeMode, { label: string; icon: LucideIcon }> = {
  system: { label: "跟随系统", icon: Monitor },
  light: { label: "浅色模式", icon: Sun },
  dark: { label: "深色模式", icon: Moon },
};

export interface SidebarProps {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
  themeMode: ThemeMode;
  version?: string;
  className?: string;
}

export function Sidebar({ active, onNavigate, themeMode, version, className }: SidebarProps) {
  const reducedMotion = useReducedMotion();
  const theme = THEME_META[themeMode];
  const ThemeIcon = theme.icon;

  return (
    <aside
      className={cn(
        "glass flex h-full w-[212px] shrink-0 flex-col rounded-2xl p-3 text-foreground",
        className,
      )}
    >
      <div className="flex items-center gap-3 px-1.5 pb-5 pt-1">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-md shadow-primary/25">
          <Waves className="h-5 w-5" />
        </div>
        <div className="min-w-0 leading-tight">
          <div className="truncate text-base font-semibold tracking-tight">
            Shio <span className="text-primary">潮</span>
          </div>
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">实时音频翻译</div>
        </div>
      </div>

      <nav aria-label="主导航" className="flex flex-col gap-1">
        {NAV_ITEMS.map((item) => {
          const isActive = item.key === active;
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              aria-current={isActive ? "page" : undefined}
              onClick={() => onNavigate(item.key)}
              className={cn(
                "group relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                isActive ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {isActive ? (
                <motion.span
                  layoutId="sidebar-active-item"
                  className="absolute inset-0 rounded-xl border border-primary/25 bg-primary/10"
                  transition={
                    reducedMotion
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 380, damping: 32 }
                  }
                />
              ) : null}
              <Icon
                className={cn(
                  "relative h-[18px] w-[18px] shrink-0 transition-colors",
                  isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground",
                )}
              />
              <span className="relative font-medium">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="mt-auto flex flex-col gap-2 pt-4">
        <div className="flex items-center gap-2 rounded-xl border border-border/60 bg-foreground/5 px-3 py-2">
          <ThemeIcon className="h-3.5 w-3.5 shrink-0 text-primary" />
          <div className="min-w-0 leading-tight">
            <div className="truncate text-xs font-medium text-foreground">{theme.label}</div>
            <div className="text-[10px] text-muted-foreground">外观主题</div>
          </div>
        </div>
        <div className="flex items-center justify-between px-1.5 text-[11px] text-muted-foreground">
          <span>版本</span>
          <span className="font-mono">{version ? `v${version}` : "—"}</span>
        </div>
      </div>
    </aside>
  );
}
