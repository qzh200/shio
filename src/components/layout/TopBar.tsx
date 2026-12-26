import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";

export interface TopBarProps {
  title: string;
  onOpenPalette: () => void;
}

/** 顶部命令栏：左侧当前页面标题，右侧命令面板入口。 */
export function TopBar({ title, onOpenPalette }: TopBarProps) {
  return (
    <header className="surface-glass relative z-10 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--glass-border)] pl-6 pr-4">
      <h1 className="min-w-0 truncate text-[15px] font-semibold leading-6 tracking-tight text-ink">
        {title}
      </h1>
      <Button
        variant="outline"
        size="sm"
        onClick={onOpenPalette}
        className="h-8 shrink-0 gap-2 rounded-lg pl-2.5 pr-2 text-ink-muted"
        aria-label="打开命令面板"
      >
        <Search aria-hidden="true" />
        <span className="hidden sm:inline">搜索命令</span>
        <span className="ml-1 flex items-center gap-0.5">
          <Kbd>Ctrl</Kbd>
          <Kbd>K</Kbd>
        </span>
      </Button>
    </header>
  );
}
