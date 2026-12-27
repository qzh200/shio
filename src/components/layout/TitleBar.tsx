import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, PanelLeftClose, PanelLeftOpen, Search, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const REVEAL = "pointer-events-none opacity-0 outline-none transition-[opacity,background-color,color] duration-150 hover:bg-[var(--surface-2)] hover:text-ink focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/70 motion-reduce:transition-none";
const CONTROL = "flex w-[46px] items-center justify-center outline-none transition-colors duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";
const CONTROL_IDLE = "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink active:bg-[var(--surface-3)]";
const CONTROL_CLOSE = "text-ink-muted hover:bg-[#c42b1c] hover:text-white active:bg-[#b0261a]";

function BrandMark({ className }: { className?: string }) {
  return <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false" className={cn("block shrink-0", className)}><path d="M6 17.5 C 10 11.8, 14.6 11.8, 17.5 15.6 S 23.2 19.4, 26 14.5" stroke="var(--text-strong)" strokeWidth="3" strokeLinecap="round" /><rect x="9.4" y="22.8" width="13.2" height="2.6" rx="1.3" fill="hsl(var(--primary))" /></svg>;
}

/** 自绘窗口标题栏：左侧品牌与侧边栏折叠、标题/设置分区面包屑、拖拽区（双击最大化）、搜索入口与右侧窗口控制按钮。 */
export function TitleBar({ collapsed, width, version, onToggleCollapsed, title, sectionTitle, onOpenPalette }: { collapsed: boolean; width: number; version?: string; onToggleCollapsed: () => void; title: string; sectionTitle?: string; onOpenPalette: () => void }) {
  const { t } = useI18n(), [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const win = getCurrentWindow();
    let disposed = false, unlisten: (() => void) | undefined;
    const sync = () => { void win.isMaximized().then((value) => { if (!disposed) setMaximized(value); }).catch(() => { /* 非窗口环境忽略 */ }); };
    sync();
    win.onResized(sync).then((fn) => { if (disposed) fn(); else unlisten = fn; }).catch(() => { /* 非窗口环境忽略 */ });
    return () => { disposed = true; unlisten?.(); };
  }, []);
  const brandTitle = version ? `Shio v${version}` : "Shio";
  const minimize = () => { void getCurrentWindow().minimize().catch(() => { /* 非窗口环境忽略 */ }); };
  const toggleMaximize = () => { void getCurrentWindow().toggleMaximize().catch(() => { /* 非窗口环境忽略 */ }); };
  const close = () => { void getCurrentWindow().close().catch(() => { /* 非窗口环境忽略 */ }); };
  const maximizeLabel = maximized ? t("向下还原") : t("最大化");
  return (
    <header aria-label={t("窗口标题栏")} data-testid="titlebar" data-tauri-drag-region="deep" style={{ height: 40 }} className="relative z-40 flex shrink-0 select-none items-stretch border-b border-[var(--rail-border)] bg-rail text-ink">
      <div style={{ width }} className={cn("flex shrink-0 items-center border-r border-[var(--rail-border)]", collapsed ? "justify-center" : "gap-2.5 pl-4 pr-2")}>
        {collapsed ? (
          <div className="group/rail-toggle relative flex h-8 w-8 items-center justify-center" title={brandTitle}>
            <BrandMark className="h-6 w-6 transition-opacity duration-150 group-hover/rail-toggle:opacity-0 group-focus-within/rail-toggle:opacity-0 motion-reduce:transition-none" />
            <button type="button" onClick={onToggleCollapsed} aria-label={t("展开侧边栏")} aria-expanded={false} aria-keyshortcuts="Ctrl+B" title={t("展开侧边栏 (Ctrl+B)")} className={cn(REVEAL, "absolute inset-0 flex items-center justify-center rounded-md text-ink-muted group-hover/rail-toggle:pointer-events-auto group-hover/rail-toggle:opacity-100")}><PanelLeftOpen className="h-4 w-4" aria-hidden="true" /></button>
          </div>
        ) : (
          <>
            <BrandMark className="h-6 w-6 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-5 tracking-tight text-ink" title={brandTitle}>Shio</span>
            <button type="button" onClick={onToggleCollapsed} aria-label={t("收起侧边栏")} aria-expanded={true} aria-keyshortcuts="Ctrl+B" title={t("收起侧边栏 (Ctrl+B)")} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-faint outline-none transition-colors duration-150 hover:bg-[var(--surface-2)] hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/70 motion-reduce:transition-none"><PanelLeftClose className="h-4 w-4" aria-hidden="true" /></button>
          </>
        )}
      </div>
      <div className="flex min-w-0 items-center pl-6 pr-3">
        <h1 className="min-w-0 truncate text-[15px] font-semibold leading-6 tracking-tight text-ink">
          {sectionTitle ? <><span>{title}</span><span className="px-1.5 font-normal text-ink-faint"> › </span><span>{sectionTitle}</span></> : title}
        </h1>
      </div>
      <div className="min-w-0 flex-1" aria-hidden="true" />
      <div className="mr-2 flex shrink-0 items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="outline" size="sm" onClick={onOpenPalette} className="h-8 shrink-0 gap-2 rounded-lg pl-2.5 pr-2 text-ink-muted" aria-label={t("打开命令面板")}><Search aria-hidden="true" /><span className="hidden sm:inline">{t("搜索命令")}</span><span className="ml-1 flex items-center gap-0.5"><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span></Button>
          </TooltipTrigger>
          <TooltipContent>{t("搜索命令")} (Ctrl+K)</TooltipContent>
        </Tooltip>
      </div>
      <div className="flex shrink-0 items-stretch">
        <button type="button" onClick={minimize} aria-label={t("最小化")} title={t("最小化")} className={cn(CONTROL, CONTROL_IDLE)}><Minus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" /></button>
        <button type="button" onClick={toggleMaximize} aria-label={maximizeLabel} title={maximizeLabel} className={cn(CONTROL, CONTROL_IDLE)}>{maximized ? <Copy className="h-[13px] w-[13px]" strokeWidth={1.5} aria-hidden="true" /> : <Square className="h-[13px] w-[13px]" strokeWidth={1.5} aria-hidden="true" />}</button>
        <button type="button" onClick={close} aria-label={t("关闭")} title={t("关闭")} className={cn(CONTROL, CONTROL_CLOSE)}><X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" /></button>
      </div>
    </header>
  );
}
