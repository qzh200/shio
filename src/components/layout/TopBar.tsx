import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";

export interface TopBarProps {
  onOpenPalette: () => void;
}

/** 顶部命令栏：仅保留命令面板入口。 */
export function TopBar({ onOpenPalette }: TopBarProps) {
  return (
    <header className="surface-glass relative z-10 flex h-12 shrink-0 items-center justify-end gap-3 border-b border-[var(--glass-border)] px-4">
      <Button
        variant="outline"
        size="sm"
        onClick={onOpenPalette}
        className="h-8 gap-2 rounded-lg pl-2.5 pr-2 text-ink-muted"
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
