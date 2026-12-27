import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { toast } from "sonner";
import { ChevronRight, ClipboardPaste, Copy, Download, Keyboard, LoaderCircle, PanelLeftClose, PanelLeftOpen, RotateCcw, Scissors, Search, Settings as SettingsIcon, ShieldCheck, TextSelect } from "lucide-react";
import { checkUpdate, installUpdate, runtimeStats, UPDATE_INFO_QUERY_KEY } from "@/lib/api/app";
import { toErrorMessage } from "@/lib/api/errors";
import { appInfo } from "@/lib/api/session";
import { onNavigate, onPresetAutoSwitched, type UnlistenFn } from "@/lib/api/events";
import { getSettings } from "@/lib/api/settings";
import { DEFAULT_SETTINGS_SECTION, isPageKey, isSettingsSectionId, PAGES, routeTitle, SETTINGS_GROUPS, SETTINGS_SECTION_LABELS, SHORTCUT_PAGES, type PageKey, type Route, type SettingsSectionId } from "@/lib/navigation";
import { formatAccelerator, GLOBAL_SHORTCUT_ACTIONS, WINDOW_SHORTCUTS } from "@/lib/shortcuts";
import { PAGE_ICONS, SETTINGS_SECTION_ICONS } from "@/lib/icons";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { RuntimeStatsSnapshot, Settings, UpdateInfo } from "@/types";
import { HistoryPage } from "@/features/history/HistoryPage";
import { LivePage } from "@/features/live/LivePage";
import { PipelineProvider, usePipeline } from "@/features/live/usePipeline";
import { OnboardingDialog } from "@/features/onboarding/OnboardingDialog";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { StatsPage } from "@/features/stats/StatsPage";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "@/features/settings/useSettings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CommandPalette } from "./CommandPalette";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "./ContextMenu";
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const editable = target.getAttribute("contenteditable");
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable || editable === "" || editable === "true" || editable === "plaintext-only";
}
function BrandMark({ className }: { className?: string }) {
  return <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false" className={cn("block shrink-0", className)}><path d="M6 17.5 C 10 11.8, 14.6 11.8, 17.5 15.6 S 23.2 19.4, 26 14.5" stroke="var(--text-strong)" strokeWidth="3" strokeLinecap="round" /><rect x="9.4" y="22.8" width="13.2" height="2.6" rx="1.3" fill="hsl(var(--primary))" /></svg>;
}
function TopBar({ title, onOpenPalette, height, resizing, onHeightChange, onBeginResize, onResetHeight }: { title: string; onOpenPalette: () => void; height: number; resizing: boolean; onHeightChange: (height: number) => void; onBeginResize: (event: ReactPointerEvent<HTMLElement>) => void; onResetHeight: () => void }) {
  const { t } = useI18n();
  return (
    <header style={{ height }} className={cn("surface-glass relative z-10 flex shrink-0 items-center justify-between gap-3 border-b border-[var(--glass-border)] pl-6 pr-4", !resizing && "transition-[height] duration-150")}>
      <h1 className="min-w-0 truncate text-[15px] font-semibold leading-6 tracking-tight text-ink">{title}</h1>
      <Button variant="outline" size="sm" onClick={onOpenPalette} className="h-8 shrink-0 gap-2 rounded-lg pl-2.5 pr-2 text-ink-muted" aria-label={t("打开命令面板")}><Search aria-hidden="true" /><span className="hidden sm:inline">{t("搜索命令")}</span><span className="ml-1 flex items-center gap-0.5"><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span></Button>
      <div role="separator" aria-orientation="horizontal" aria-label={t("调整顶栏高度")} aria-valuenow={height} aria-valuemin={TOPBAR_MIN_HEIGHT} aria-valuemax={TOPBAR_MAX_HEIGHT} tabIndex={0} title={t("拖拽调整顶栏高度，双击恢复默认")} data-testid="topbar-resize-handle" onPointerDown={onBeginResize} onDoubleClick={onResetHeight} onKeyDown={(event) => { if (event.key === "ArrowUp") { event.preventDefault(); onHeightChange(clampLayoutSize(height - 4, TOPBAR_MIN_HEIGHT, TOPBAR_MAX_HEIGHT)); } else if (event.key === "ArrowDown") { event.preventDefault(); onHeightChange(clampLayoutSize(height + 4, TOPBAR_MIN_HEIGHT, TOPBAR_MAX_HEIGHT)); } else if (event.key === "Home") { event.preventDefault(); onResetHeight(); } }} className="absolute inset-x-0 -bottom-[3px] z-30 h-1.5 cursor-row-resize touch-none outline-none after:absolute after:inset-x-0 after:top-1/2 after:h-[2px] after:-translate-y-1/2 after:bg-transparent after:transition-colors after:content-[''] hover:after:bg-primary/60 focus-visible:after:bg-primary" />
    </header>
  );
}
function ShortcutTokens({ accelerator }: { accelerator: string }) {
  const { t } = useI18n();
  const tokens = formatAccelerator(accelerator);
  return tokens.length === 0 ? <span className="text-[11.5px] text-ink-faint">{t("未绑定")}</span> : <span className="flex flex-wrap items-center justify-end gap-1">{tokens.map((token, index) => <Kbd key={`${token}-${index}`}>{token}</Kbd>)}</span>;
}
/** 快捷键帮助：窗口内快捷键与当前全局快捷键一览。 */
function ShortcutHelpDialog({ open, onOpenChange, settings, onNavigate }: { open: boolean; onOpenChange: (open: boolean) => void; settings: Settings | undefined; onNavigate: (page: PageKey, section?: string) => void }) {
  const { t } = useI18n();
  const handleEditShortcuts = () => { onOpenChange(false); onNavigate("settings", "shortcuts"); };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-w-lg gap-4 p-5">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Keyboard className="h-4 w-4 text-primary" aria-hidden="true" />{t("快捷键")}</DialogTitle><DialogDescription>{t("窗口内快捷键与全局快捷键一览；按")} <Kbd>?</Kbd> {t("可随时再次打开本帮助。")}</DialogDescription></DialogHeader>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
          <section aria-labelledby="shortcut-help-window">
            <h3 id="shortcut-help-window" className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t("窗口内")}</h3>
            <dl className="panel-inset flex flex-col gap-2.5 p-4">{WINDOW_SHORTCUTS.map((shortcut) => <div key={shortcut.label} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"><dt className="text-ink-muted">{t(shortcut.label)}</dt><dd className="flex items-center gap-1">{shortcut.keys.split("+").map((token, index) => <Kbd key={`${token}-${index}`}>{token}</Kbd>)}</dd></div>)}</dl>
          </section>
          <section aria-labelledby="shortcut-help-global">
            <h3 id="shortcut-help-global" className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t("全局（任意窗口生效）")}</h3>
            {settings ? <dl className="panel-inset flex flex-col gap-3 p-4">{GLOBAL_SHORTCUT_ACTIONS.map((meta) => <div key={meta.action} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"><dt className="min-w-0"><span className="block text-ink-muted">{t(meta.label)}</span><span className="block text-[11px] leading-relaxed text-ink-faint">{t(meta.description)}</span></dt><dd className="shrink-0"><ShortcutTokens accelerator={settings.general.shortcuts[meta.action]} /></dd></div>)}</dl> : <p className="panel-inset p-4 text-[12.5px] text-ink-faint" aria-busy="true">{t("正在读取设置…")}</p>}
          </section>
        </div>
        <div className="flex justify-end border-t border-line pt-4"><Button variant="outline" size="sm" onClick={handleEditShortcuts}>{t("在设置中修改")}</Button></div>
      </DialogContent></Dialog>
  );
}
const COLLAPSED_STORAGE_KEY = "shio.sidebar.collapsed";
const SETTINGS_EXPANDED_STORAGE_KEY = "shio.sidebar.settings-expanded";
const SIDEBAR_WIDTH_KEY = "shio.sidebar.width";
const TOPBAR_HEIGHT_KEY = "shio.topbar.height";
const SIDEBAR_DEFAULT_WIDTH = 208, SIDEBAR_MIN_WIDTH = 160, SIDEBAR_MAX_WIDTH = 360, SIDEBAR_COLLAPSED_WIDTH = 68;
const TOPBAR_DEFAULT_HEIGHT = 48, TOPBAR_MIN_HEIGHT = 40, TOPBAR_MAX_HEIGHT = 96;
type ResizeTarget = "sidebar" | "topbar" | null;
function clampLayoutSize(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}
function readLayoutSize(key: string, fallback: number, min: number, max: number): number {
  try {
    const parsed = Number.parseFloat(localStorage.getItem(key) ?? "");
    return Number.isFinite(parsed) ? clampLayoutSize(parsed, min, max) : fallback;
  } catch { return fallback; }
}
const REVEAL = "pointer-events-none opacity-0 outline-none transition-[opacity,background-color,color] duration-150 hover:bg-[var(--surface-2)] hover:text-ink focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/70 motion-reduce:transition-none";
/** 左侧导航栏：品牌、主导航（设置分区可展开）与页脚状态；可收起为图标栏。 */
function SidebarRail({ route, onNavigate, collapsed, onToggleCollapsed, version, update, updating, onInstallUpdate, width, resizing, onWidthChange, onBeginResize, onResetWidth, privacyMode, providerHealth }: { route: Route; onNavigate: (page: PageKey, section?: SettingsSectionId) => void; collapsed: boolean; onToggleCollapsed: () => void; version?: string; update: UpdateInfo | null; updating: boolean; onInstallUpdate?: () => void; width: number; resizing: boolean; onWidthChange: (width: number) => void; onBeginResize: (event: ReactPointerEvent<HTMLElement>) => void; onResetWidth: () => void; privacyMode: boolean; providerHealth?: { fallbacks: number; failures: number } }) {
  const { t } = useI18n();
  const { state } = usePipeline();
  const [settingsExpanded, setSettingsExpanded] = useState(() => { try { return localStorage.getItem(SETTINGS_EXPANDED_STORAGE_KEY) === "1"; } catch { return false; } });
  const toggleSettingsExpanded = () => {
    setSettingsExpanded((prev) => {
      const next = !prev;
      try { localStorage.setItem(SETTINGS_EXPANDED_STORAGE_KEY, next ? "1" : "0"); } catch { /* 存储不可用时仅保留当前会话内的展开状态。 */ }
      return next;
    });
  };
  useEffect(() => {
    if (route.page !== "settings") return;
    setSettingsExpanded(true);
    try { localStorage.setItem(SETTINGS_EXPANDED_STORAGE_KEY, "1"); } catch { /* 存储不可用时仅保留当前会话内的展开状态。 */ }
  }, [route.page]);
  const activeSettingsSection = route.page === "settings" ? route.section : null;
  const versionLabel = version ? `v${version}` : "—";
  const brandTitle = version ? `Shio ${versionLabel}` : "Shio";
  const updateTitle = update ? t("发现新版本 v{version}，点击更新", { version: update.version }) : undefined;
  const updateIcon = (size: string) => (updating ? <LoaderCircle className={cn("animate-spin", size)} aria-hidden="true" /> : <Download className={size} aria-hidden="true" />);
  const status = state.phase === "error" ? { label: t("错误"), dot: "bg-destructive", pulse: false } : !state.running ? { label: t("待机"), dot: "bg-muted-foreground/60", pulse: false } : state.phase === "paused" ? { label: t("已暂停"), dot: "bg-warning", pulse: false } : { label: t("翻译中"), dot: "bg-primary", pulse: true };
  return (
    <aside id="app-sidebar" data-collapsed={collapsed ? "true" : "false"} style={{ width: collapsed ? SIDEBAR_COLLAPSED_WIDTH : width }} className={cn("group/sidebar relative z-20 flex shrink-0 flex-col border-r border-[var(--rail-border)] bg-rail py-3", !resizing && "transition-[width] duration-200 ease-out motion-reduce:transition-none", collapsed && "items-center")}>
      {collapsed ? (
        <div className="group/rail-toggle relative mb-3 flex h-10 w-10 items-center justify-center" title={brandTitle}>
          <BrandMark className="h-8 w-8 transition-opacity duration-150 group-hover/rail-toggle:opacity-0 group-focus-within/rail-toggle:opacity-0 motion-reduce:transition-none" />
          <button type="button" onClick={onToggleCollapsed} aria-label={t("展开侧边栏")} aria-expanded={false} aria-keyshortcuts="Ctrl+B" title={t("展开侧边栏 (Ctrl+B)")} className={cn(REVEAL, "absolute inset-0 flex items-center justify-center rounded-lg text-ink-muted group-hover/rail-toggle:pointer-events-auto group-hover/rail-toggle:opacity-100")}><PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden="true" /></button>
        </div>
      ) : (
        <div className="mb-3 flex h-10 items-center gap-2.5 px-4">
          <BrandMark className="h-8 w-8 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold leading-5 tracking-tight text-ink" title={brandTitle}>Shio</span>
          <button type="button" onClick={onToggleCollapsed} aria-label={t("收起侧边栏")} aria-expanded={true} aria-keyshortcuts="Ctrl+B" title={t("收起侧边栏 (Ctrl+B)")} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-faint outline-none transition-colors duration-150 hover:bg-[var(--surface-2)] hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/70"><PanelLeftClose className="h-4 w-4" aria-hidden="true" /></button>
        </div>
      )}
      <nav aria-label={t("主导航")} className={cn("flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto", collapsed ? "items-center" : "px-3")}>
        {PAGES.map((page) => {
          const Icon = PAGE_ICONS[page.key];
          const isActive = page.key === route.page;
          const settingsOpen = page.key === "settings" && settingsExpanded && !collapsed;
          const showSurface = isActive && !settingsOpen;
          const pageLabel = t(page.label);
          return (
            <div key={page.key} className="flex flex-col">
              <Tooltip>
                <div className={cn("group relative flex items-center rounded-xl transition-[background-color,color] duration-150", collapsed ? "h-11 w-11 justify-center" : "h-10 w-full", showSurface ? "bg-[var(--surface-2)] text-ink" : isActive ? "text-ink" : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink")}>
                  {showSurface ? <span aria-hidden="true" className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-primary" /> : null}
                  <TooltipTrigger asChild>
                    <button type="button" aria-current={isActive ? "page" : undefined} onClick={() => onNavigate(page.key)} className={cn("flex min-w-0 flex-1 items-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/70", collapsed ? "h-11 w-11 justify-center" : "h-10 gap-2.5 px-3 text-[13px] font-medium")}>
                      <Icon className={cn("h-[18px] w-[18px] shrink-0", isActive ? "text-primary" : undefined)} strokeWidth={1.9} aria-hidden="true" />
                      <span className={cn(collapsed ? "sr-only" : "min-w-0 flex-1 truncate text-left")}>{pageLabel}</span>
                    </button>
                  </TooltipTrigger>
                  {page.key === "settings" && !collapsed ? (
                    <button type="button" onClick={toggleSettingsExpanded} aria-expanded={settingsExpanded} aria-controls="sidebar-settings-sections" aria-label={settingsExpanded ? t("收起设置分区") : t("展开设置分区")} title={settingsExpanded ? t("收起设置分区") : t("展开设置分区")} className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-faint outline-none transition-colors duration-150 hover:bg-[var(--surface-3)] hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/70">
                      <ChevronRight className={cn("h-4 w-4 transition-transform duration-150 motion-reduce:transition-none", settingsExpanded && "rotate-90")} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                <TooltipContent side="right" className="flex items-center gap-2">{pageLabel}<Kbd>Ctrl {page.shortcut}</Kbd></TooltipContent>
              </Tooltip>
              {page.key === "settings" && settingsOpen ? (
                <div id="sidebar-settings-sections" data-testid="sidebar-settings-sections" className="ml-[21px] mt-1.5 flex flex-col gap-1 border-l border-line pl-2.5">
                  {SETTINGS_GROUPS.map((group) => (
                    <div key={group.label} className="flex flex-col gap-0.5">
                      <span className="px-2.5 pb-1 text-[11px] font-medium leading-4 text-ink-faint">{t(group.label)}</span>
                      {group.sections.map((section) => {
                        const SectionIcon = SETTINGS_SECTION_ICONS[section];
                        const current = activeSettingsSection === section;
                        return (
                          <button key={section} type="button" aria-current={current ? "page" : undefined} onClick={() => onNavigate("settings", section)} className={cn("group relative flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] font-medium outline-none transition-[background-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-ring/70", current ? "bg-[var(--surface-2)] text-ink" : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink")}>
                            {current ? <span aria-hidden="true" className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-primary" /> : null}
                            <SectionIcon className={cn("h-[15px] w-[15px] shrink-0", current ? "text-primary" : "text-ink-faint group-hover:text-ink")} aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate">{t(SETTINGS_SECTION_LABELS[section])}</span>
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
      {collapsed ? (
        <div className="mt-2 flex w-full flex-col items-center gap-2 border-t border-line px-2 pt-3">
          <span role="status" title={status.label} className="flex h-6 w-6 items-center justify-center">
            <span data-testid="rail-live-indicator" aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", status.dot, status.pulse && "motion-safe:animate-pulse")} />
            <span className="sr-only">{status.label}</span>
          </span>
          {privacyMode ? <span role="status" data-testid="privacy-badge" title={t("隐私模式：不保存历史")} className="flex h-6 w-6 items-center justify-center text-warning"><ShieldCheck className="h-4 w-4" aria-hidden="true" /><span className="sr-only">{t("隐私模式：不保存历史")}</span></span> : null}
          {update ? <button type="button" onClick={onInstallUpdate} disabled={updating} aria-label={updateTitle} title={updateTitle} className="flex h-7 w-7 items-center justify-center rounded-md text-primary outline-none transition-colors duration-150 hover:bg-[var(--surface-2)] focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-70">{updateIcon("h-4 w-4")}</button> : <span className="font-mono text-[10px] leading-4 tabular-nums text-ink-faint" title={brandTitle}>{versionLabel}</span>}
        </div>
      ) : (
        <div className="mt-2 flex w-full flex-col items-center gap-1 border-t border-line px-3 pt-3">
          <div role="status" className="flex items-center justify-center gap-2 px-2 text-[11.5px] leading-4 text-ink-muted">
            <span data-testid="rail-live-indicator" aria-hidden="true" className={cn("h-1.5 w-1.5 shrink-0 rounded-full", status.dot, status.pulse && "motion-safe:animate-pulse")} />
            <span className="truncate">{status.label}</span>
          </div>
          {privacyMode ? <div role="status" data-testid="privacy-badge" title={t("隐私模式：不保存历史")} className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-warning/25 bg-warning/[0.08] px-2 py-1 text-[11px] font-medium leading-4 text-warning-text"><ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{t("隐私模式：不保存历史")}</span></div> : null}
          {providerHealth && (providerHealth.fallbacks > 0 || providerHealth.failures > 0) ? <div role="status" data-testid="provider-health" title={t("回退 {fallbacks} 次 · 服务商失败 {failures} 次", { fallbacks: providerHealth.fallbacks, failures: providerHealth.failures })} className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-[var(--surface-2)] px-2 py-1 text-[11px] leading-4 text-ink-muted"><span className="truncate">{t("回退 {fallbacks} 次 · 服务商失败 {failures} 次", { fallbacks: providerHealth.fallbacks, failures: providerHealth.failures })}</span></div> : null}
          {update ? (
            <button type="button" onClick={onInstallUpdate} disabled={updating} title={updateTitle} className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-center text-[11.5px] font-medium leading-4 text-primary-text outline-none transition-colors duration-150 hover:bg-[var(--surface-2)] focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-70">{updateIcon("h-3.5 w-3.5 shrink-0")}<span className="truncate">{updating ? t("更新中…") : t("点击更新")}</span><span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-faint">v{update.version}</span></button>
          ) : (
            <span className="block w-full px-2 py-1 text-center font-mono text-[10.5px] leading-4 tabular-nums text-ink-faint" title={brandTitle}>{versionLabel}</span>
          )}
        </div>
      )}
      {!collapsed ? (
        <div role="separator" aria-orientation="vertical" aria-label={t("调整侧边栏宽度")} aria-valuenow={width} aria-valuemin={SIDEBAR_MIN_WIDTH} aria-valuemax={SIDEBAR_MAX_WIDTH} tabIndex={0} title={t("拖拽调整侧边栏宽度，双击恢复默认")} data-testid="sidebar-resize-handle" onPointerDown={onBeginResize} onDoubleClick={onResetWidth} onKeyDown={(event) => { if (event.key === "ArrowLeft") { event.preventDefault(); onWidthChange(clampLayoutSize(width - 8, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH)); } else if (event.key === "ArrowRight") { event.preventDefault(); onWidthChange(clampLayoutSize(width + 8, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH)); } else if (event.key === "Home") { event.preventDefault(); onResetWidth(); } }} className="absolute -right-[3px] bottom-0 top-0 z-30 w-1.5 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] after:-translate-x-1/2 after:bg-transparent after:transition-colors after:content-[''] hover:after:bg-primary/60 focus-visible:after:bg-primary" />
      ) : null}
    </aside>
  );
}
/** 主窗口外壳：侧栏多级导航、顶栏标题、页面切换动画、更新徽标与命令面板。 */
export function AppShell() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [route, setRoute] = useState<Route>({ page: "live" });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => { try { return localStorage.getItem(COLLAPSED_STORAGE_KEY) === "1"; } catch { return false; } });
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try { localStorage.setItem(COLLAPSED_STORAGE_KEY, next ? "1" : "0"); } catch { /* 存储不可用时仅保留当前会话内的折叠状态。 */ }
      return next;
    });
  }, []);
  const [sidebarWidth, setSidebarWidth] = useState(() => readLayoutSize(SIDEBAR_WIDTH_KEY, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH));
  const [topBarHeight, setTopBarHeight] = useState(() => readLayoutSize(TOPBAR_HEIGHT_KEY, TOPBAR_DEFAULT_HEIGHT, TOPBAR_MIN_HEIGHT, TOPBAR_MAX_HEIGHT));
  const [resizing, setResizing] = useState<ResizeTarget>(null);
  useEffect(() => { try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth)); } catch { /* 存储不可用时仅保留当前会话内的宽度。 */ } }, [sidebarWidth]);
  useEffect(() => { try { localStorage.setItem(TOPBAR_HEIGHT_KEY, String(topBarHeight)); } catch { /* 存储不可用时仅保留当前会话内的高度。 */ } }, [topBarHeight]);
  useEffect(() => {
    if (!resizing) return;
    const previousCursor = document.body.style.cursor, previousSelect = document.body.style.userSelect;
    document.body.style.cursor = resizing === "sidebar" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";
    return () => { document.body.style.cursor = previousCursor; document.body.style.userSelect = previousSelect; };
  }, [resizing]);
  const beginResize = useCallback((target: Exclude<ResizeTarget, null>, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 指针捕获失败时仍使用窗口事件。 */ }
    const startPos = target === "sidebar" ? event.clientX : event.clientY;
    const startValue = target === "sidebar" ? sidebarWidth : topBarHeight;
    setResizing(target);
    const onMove = (moveEvent: PointerEvent) => {
      if (target === "sidebar") setSidebarWidth(clampLayoutSize(startValue + moveEvent.clientX - startPos, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH));
      else setTopBarHeight(clampLayoutSize(startValue + moveEvent.clientY - startPos, TOPBAR_MIN_HEIGHT, TOPBAR_MAX_HEIGHT));
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      setResizing(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  }, [sidebarWidth, topBarHeight]);
  const beginSidebarResize = useCallback((event: ReactPointerEvent<HTMLElement>) => beginResize("sidebar", event), [beginResize]);
  const beginTopBarResize = useCallback((event: ReactPointerEvent<HTMLElement>) => beginResize("topbar", event), [beginResize]);
  const resetSidebarWidth = useCallback(() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH), []);
  const resetTopBarHeight = useCallback(() => setTopBarHeight(TOPBAR_DEFAULT_HEIGHT), []);
  const lastSettingsSection = useRef<SettingsSectionId>(DEFAULT_SETTINGS_SECTION);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const reducedMotion = useReducedMotion() ?? false;
  const patchSettings = usePatchSettings();
  const { data: info } = useQuery({ queryKey: ["app-info"], queryFn: appInfo, staleTime: Infinity });
  const { data: settings } = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: getSettings, staleTime: 10_000 });
  const { data: availableUpdate } = useQuery({ queryKey: UPDATE_INFO_QUERY_KEY, queryFn: checkUpdate, staleTime: 30 * 60_000, refetchOnWindowFocus: false });
  const { data: runtime } = useQuery<RuntimeStatsSnapshot>({ queryKey: ["runtime-stats"], queryFn: runtimeStats, staleTime: 10_000 });
  const providerHealth = runtime && (runtime.fallbacks > 0 || runtime.providerFailures > 0) ? { fallbacks: runtime.fallbacks, failures: runtime.providerFailures } : undefined;
  const navigate = useCallback((nextPage: PageKey, section?: string) => {
    if (nextPage !== "settings") return setRoute({ page: nextPage });
    const target = section && isSettingsSectionId(section) ? section : lastSettingsSection.current;
    lastSettingsSection.current = target;
    setRoute({ page: "settings", section: target });
  }, []);
  const { menu: contextMenuState, open: openContextMenu, close: closeContextMenu } = useContextMenu();
  const handleContextMenu = useCallback((event: MouseEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const editable = (target?.closest("input, textarea, [contenteditable='true'], [contenteditable='']") ?? null) as HTMLInputElement | HTMLTextAreaElement | HTMLElement | null;
    const selection = window.getSelection()?.toString() ?? "";
    const items: ContextMenuItem[] = [];
    if (editable) {
      const textControl = editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement;
      const readOnly = textControl ? editable.readOnly || editable.disabled : editable.getAttribute("contenteditable") === "false";
      const hasSelection = textControl ? (editable.selectionStart ?? 0) !== (editable.selectionEnd ?? 0) : selection.length > 0;
      const paste = () => {
        const fallback = () => { document.execCommand("paste"); };
        if (navigator.clipboard?.readText) void navigator.clipboard.readText().then((text) => { if (!text) return; editable.focus(); document.execCommand("insertText", false, text); }).catch(fallback);
        else fallback();
      };
      items.push(
        { label: t("剪切"), icon: Scissors, disabled: readOnly || !hasSelection, onSelect: () => { document.execCommand("cut"); } },
        { label: t("复制"), icon: Copy, disabled: !hasSelection, onSelect: () => { document.execCommand("copy"); } },
        { label: t("粘贴"), icon: ClipboardPaste, disabled: readOnly, onSelect: paste },
        { label: t("全选"), icon: TextSelect, onSelect: () => { if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) editable.select(); else document.execCommand("selectAll"); } },
        { separator: true },
      );
    } else if (selection) {
      items.push({ label: t("复制"), icon: Copy, onSelect: () => { if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(selection).catch(() => { document.execCommand("copy"); }); else document.execCommand("copy"); } }, { separator: true });
    }
    items.push(
      { label: sidebarCollapsed ? t("展开侧边栏") : t("收起侧边栏"), icon: sidebarCollapsed ? PanelLeftOpen : PanelLeftClose, onSelect: toggleSidebar },
      { label: t("重置侧边栏宽度"), disabled: sidebarWidth === SIDEBAR_DEFAULT_WIDTH, onSelect: resetSidebarWidth },
      { label: t("重置顶栏高度"), disabled: topBarHeight === TOPBAR_DEFAULT_HEIGHT, onSelect: resetTopBarHeight },
      { label: t("恢复默认布局"), icon: RotateCcw, disabled: sidebarWidth === SIDEBAR_DEFAULT_WIDTH && topBarHeight === TOPBAR_DEFAULT_HEIGHT, onSelect: () => { setSidebarWidth(SIDEBAR_DEFAULT_WIDTH); setTopBarHeight(TOPBAR_DEFAULT_HEIGHT); } },
      { separator: true },
      { label: t("打开设置"), icon: SettingsIcon, onSelect: () => navigate("settings") },
    );
    openContextMenu(event, items);
  }, [openContextMenu, resetSidebarWidth, resetTopBarHeight, sidebarCollapsed, sidebarWidth, toggleSidebar, topBarHeight, navigate, t]);
  useEffect(() => {
    window.addEventListener("contextmenu", handleContextMenu);
    return () => window.removeEventListener("contextmenu", handleContextMenu);
  }, [handleContextMenu]);
  const handleInstallUpdate = useCallback(async () => {
    if (updating) return;
    setUpdating(true);
    try { await installUpdate(); toast.success(t("更新已安装，应用即将重启")); } catch (error) { toast.error(t("安装更新失败：{error}", { error: toErrorMessage(error) })); } finally { setUpdating(false); }
  }, [updating, t]);
  const reopenOnboarding = useCallback(async () => { await patchSettings({ general: { onboarded: false } }); }, [patchSettings]);
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    onNavigate((target) => { if (isPageKey(target)) navigate(target); }).then((fn) => (disposed ? fn() : (unlisten = fn))).catch((error: unknown) => console.error("订阅 navigate 事件失败", error));
    return () => { disposed = true; unlisten?.(); };
  }, [navigate]);
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    onPresetAutoSwitched((payload) => {
      const presets = queryClient.getQueryData<Settings>(SETTINGS_QUERY_KEY)?.general.presets ?? [];
      const name = presets.find((preset) => preset.id === payload.presetId)?.name ?? payload.presetId;
      toast.message(t("已根据前台应用自动切换预设「{name}」", { name }), { description: payload.processName });
    }).then((fn) => (disposed ? fn() : (unlisten = fn))).catch((error: unknown) => console.error("订阅 preset-auto-switched 事件失败", error));
    return () => { disposed = true; unlisten?.(); };
  }, [queryClient, t]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (event.key === "?" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (!isEditableTarget(event.target)) {
          event.preventDefault();
          setShortcutHelpOpen(true);
        }
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        if (isEditableTarget(event.target)) return;
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (key === "b") {
        if (isEditableTarget(event.target)) return;
        event.preventDefault();
        toggleSidebar();
        return;
      }
      const target = SHORTCUT_PAGES[key];
      if (target && !isEditableTarget(event.target)) {
        event.preventDefault();
        navigate(target);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [navigate, toggleSidebar]);
  return (
    <PipelineProvider>
      <div className="flex h-full w-full overflow-hidden text-ink">
        <SidebarRail route={route} onNavigate={navigate} collapsed={sidebarCollapsed} onToggleCollapsed={toggleSidebar} version={info?.version} update={availableUpdate ?? null} updating={updating} onInstallUpdate={() => void handleInstallUpdate()} width={sidebarWidth} resizing={resizing === "sidebar"} onWidthChange={setSidebarWidth} onBeginResize={beginSidebarResize} onResetWidth={resetSidebarWidth} privacyMode={settings?.history.enabled === false} providerHealth={providerHealth} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar title={t(routeTitle(route))} onOpenPalette={() => setPaletteOpen(true)} height={topBarHeight} resizing={resizing === "topbar"} onHeightChange={setTopBarHeight} onBeginResize={beginTopBarResize} onResetHeight={resetTopBarHeight} />
          <main className="relative min-h-0 flex-1 overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={route.page} initial={reducedMotion ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }} transition={reducedMotion ? { duration: 0 } : { duration: 0.18, ease: [0.22, 1, 0.36, 1] }} className="h-full min-h-0">
                {route.page === "live" ? <LivePage onOpenSettings={(section) => navigate("settings", section)} onOpenHistory={() => navigate("history")} /> : route.page === "settings" ? <SettingsPage section={route.section} /> : route.page === "stats" ? <StatsPage /> : <HistoryPage onOpenLive={() => navigate("live")} />}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
      {settings && settings.general.onboarded === false ? <OnboardingDialog settings={settings} /> : null}
      <ShortcutHelpDialog open={shortcutHelpOpen} onOpenChange={setShortcutHelpOpen} settings={settings} onNavigate={navigate} />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} page={route.page} onNavigate={navigate} onOpenOnboarding={reopenOnboarding} onOpenShortcutHelp={() => setShortcutHelpOpen(true)} />
      <ContextMenu state={contextMenuState} onClose={closeContextMenu} />
    </PipelineProvider>
  );
}
