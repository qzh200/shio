import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { toast } from "sonner";
import { ChevronRight, Download, Keyboard, LoaderCircle, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { checkUpdate, installUpdate, UPDATE_INFO_QUERY_KEY } from "@/lib/api/app";
import { toErrorMessage } from "@/lib/api/errors";
import { appInfo } from "@/lib/api/session";
import { onNavigate, type UnlistenFn } from "@/lib/api/events";
import { getSettings } from "@/lib/api/settings";
import { DEFAULT_SETTINGS_SECTION, isPageKey, isSettingsSectionId, PAGES, routeTitle, SETTINGS_GROUPS, SETTINGS_SECTION_LABELS, SHORTCUT_PAGES, type PageKey, type Route, type SettingsSectionId } from "@/lib/navigation";
import { formatAccelerator, GLOBAL_SHORTCUT_ACTIONS, WINDOW_SHORTCUTS } from "@/lib/shortcuts";
import { PAGE_ICONS, SETTINGS_SECTION_ICONS } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { Settings, UpdateInfo } from "@/types";
import { HistoryPage } from "@/features/history/HistoryPage";
import { LivePage } from "@/features/live/LivePage";
import { PipelineProvider, usePipeline } from "@/features/live/usePipeline";
import { OnboardingDialog } from "@/features/onboarding/OnboardingDialog";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "@/features/settings/useSettings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CommandPalette } from "./CommandPalette";
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const editable = target.getAttribute("contenteditable");
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable || editable === "" || editable === "true" || editable === "plaintext-only";
}
function BrandMark({ className }: { className?: string }) {
  return <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false" className={cn("block shrink-0", className)}><path d="M6 17.5 C 10 11.8, 14.6 11.8, 17.5 15.6 S 23.2 19.4, 26 14.5" stroke="var(--text-strong)" strokeWidth="3" strokeLinecap="round" /><rect x="9.4" y="22.8" width="13.2" height="2.6" rx="1.3" fill="hsl(var(--primary))" /></svg>;
}
function TopBar({ title, onOpenPalette }: { title: string; onOpenPalette: () => void }) {
  return <header className="surface-glass relative z-10 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--glass-border)] pl-6 pr-4"><h1 className="min-w-0 truncate text-[15px] font-semibold leading-6 tracking-tight text-ink">{title}</h1><Button variant="outline" size="sm" onClick={onOpenPalette} className="h-8 shrink-0 gap-2 rounded-lg pl-2.5 pr-2 text-ink-muted" aria-label="打开命令面板"><Search aria-hidden="true" /><span className="hidden sm:inline">搜索命令</span><span className="ml-1 flex items-center gap-0.5"><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span></Button></header>;
}
function ShortcutTokens({ accelerator }: { accelerator: string }) {
  const tokens = formatAccelerator(accelerator);
  return tokens.length === 0 ? <span className="text-[11.5px] text-ink-faint">未绑定</span> : <span className="flex flex-wrap items-center justify-end gap-1">{tokens.map((token, index) => <Kbd key={`${token}-${index}`}>{token}</Kbd>)}</span>;
}
/** 快捷键帮助：窗口内快捷键与当前全局快捷键一览。 */
function ShortcutHelpDialog({ open, onOpenChange, settings, onNavigate }: { open: boolean; onOpenChange: (open: boolean) => void; settings: Settings | undefined; onNavigate: (page: PageKey, section?: string) => void }) {
  const handleEditShortcuts = () => { onOpenChange(false); onNavigate("settings", "shortcuts"); };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-w-lg gap-4 p-5">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Keyboard className="h-4 w-4 text-primary" aria-hidden="true" />快捷键</DialogTitle><DialogDescription>窗口内快捷键与全局快捷键一览；按 <Kbd>?</Kbd> 可随时再次打开本帮助。</DialogDescription></DialogHeader>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
          <section aria-labelledby="shortcut-help-window">
            <h3 id="shortcut-help-window" className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">窗口内</h3>
            <dl className="panel-inset flex flex-col gap-2.5 p-4">{WINDOW_SHORTCUTS.map((shortcut) => <div key={shortcut.label} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"><dt className="text-ink-muted">{shortcut.label}</dt><dd className="flex items-center gap-1">{shortcut.keys.split("+").map((token, index) => <Kbd key={`${token}-${index}`}>{token}</Kbd>)}</dd></div>)}</dl>
          </section>
          <section aria-labelledby="shortcut-help-global">
            <h3 id="shortcut-help-global" className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">全局（任意窗口生效）</h3>
            {settings ? <dl className="panel-inset flex flex-col gap-3 p-4">{GLOBAL_SHORTCUT_ACTIONS.map((meta) => <div key={meta.action} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"><dt className="min-w-0"><span className="block text-ink-muted">{meta.label}</span><span className="block text-[11px] leading-relaxed text-ink-faint">{meta.description}</span></dt><dd className="shrink-0"><ShortcutTokens accelerator={settings.general.shortcuts[meta.action]} /></dd></div>)}</dl> : <p className="panel-inset p-4 text-[12.5px] text-ink-faint" aria-busy="true">正在读取设置…</p>}
          </section>
        </div>
        <div className="flex justify-end border-t border-line pt-4"><Button variant="outline" size="sm" onClick={handleEditShortcuts}>在设置中修改</Button></div>
      </DialogContent></Dialog>
  );
}
const COLLAPSED_STORAGE_KEY = "shio.sidebar.collapsed";
const SETTINGS_EXPANDED_STORAGE_KEY = "shio.sidebar.settings-expanded";
const REVEAL = "pointer-events-none opacity-0 outline-none transition-[opacity,background-color,color] duration-150 hover:bg-[var(--surface-2)] hover:text-ink focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/70 motion-reduce:transition-none";
/** 左侧导航栏：品牌、主导航（设置分区可展开）与页脚状态；可收起为图标栏。 */
function SidebarRail({ route, onNavigate, collapsed, onToggleCollapsed, version, update, updating, onInstallUpdate, className }: { route: Route; onNavigate: (page: PageKey, section?: SettingsSectionId) => void; collapsed: boolean; onToggleCollapsed: () => void; version?: string; update: UpdateInfo | null; updating: boolean; onInstallUpdate?: () => void; className?: string }) {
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
  const updateTitle = update ? `发现新版本 v${update.version}，点击更新` : undefined;
  const updateIcon = (size: string) => (updating ? <LoaderCircle className={cn("animate-spin", size)} aria-hidden="true" /> : <Download className={size} aria-hidden="true" />);
  const status = state.phase === "error" ? { label: "错误", dot: "bg-destructive", pulse: false } : !state.running ? { label: "待机", dot: "bg-muted-foreground/60", pulse: false } : state.phase === "paused" ? { label: "已暂停", dot: "bg-warning", pulse: false } : { label: "翻译中", dot: "bg-primary", pulse: true };
  return (
    <aside id="app-sidebar" data-collapsed={collapsed ? "true" : "false"} className={cn("group/sidebar relative z-20 flex shrink-0 flex-col border-r border-[var(--rail-border)] bg-rail py-3 transition-[width] duration-200 ease-out motion-reduce:transition-none", collapsed ? "w-[68px] items-center" : "w-[208px]", className)}>
      {collapsed ? (
        <div className="group/rail-toggle relative mb-3 flex h-10 w-10 items-center justify-center" title={brandTitle}>
          <BrandMark className="h-8 w-8 transition-opacity duration-150 group-hover/rail-toggle:opacity-0 group-focus-within/rail-toggle:opacity-0 motion-reduce:transition-none" />
          <button type="button" onClick={onToggleCollapsed} aria-label="展开侧边栏" aria-expanded={false} aria-keyshortcuts="Ctrl+B" title="展开侧边栏 (Ctrl+B)" className={cn(REVEAL, "absolute inset-0 flex items-center justify-center rounded-lg text-ink-muted group-hover/rail-toggle:pointer-events-auto group-hover/rail-toggle:opacity-100")}><PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden="true" /></button>
        </div>
      ) : (
        <div className="mb-3 flex h-10 items-center gap-2.5 px-4">
          <BrandMark className="h-8 w-8 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold leading-5 tracking-tight text-ink" title={brandTitle}>Shio</span>
          <button type="button" onClick={onToggleCollapsed} aria-label="收起侧边栏" aria-expanded={true} aria-keyshortcuts="Ctrl+B" title="收起侧边栏 (Ctrl+B)" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-faint outline-none transition-colors duration-150 hover:bg-[var(--surface-2)] hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/70"><PanelLeftClose className="h-4 w-4" aria-hidden="true" /></button>
        </div>
      )}
      <nav aria-label="主导航" className={cn("flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto", collapsed ? "items-center" : "px-3")}>
        {PAGES.map((page) => {
          const Icon = PAGE_ICONS[page.key];
          const isActive = page.key === route.page;
          const settingsOpen = page.key === "settings" && settingsExpanded && !collapsed;
          const showSurface = isActive && !settingsOpen;
          return (
            <div key={page.key} className="flex flex-col">
              <Tooltip>
                <div className={cn("group relative flex items-center rounded-xl transition-[background-color,color] duration-150", collapsed ? "h-11 w-11 justify-center" : "h-10 w-full", showSurface ? "bg-[var(--surface-2)] text-ink" : isActive ? "text-ink" : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink")}>
                  {showSurface ? <span aria-hidden="true" className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-primary" /> : null}
                  <TooltipTrigger asChild>
                    <button type="button" aria-current={isActive ? "page" : undefined} onClick={() => onNavigate(page.key)} className={cn("flex min-w-0 flex-1 items-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/70", collapsed ? "h-11 w-11 justify-center" : "h-10 gap-2.5 px-3 text-[13px] font-medium")}>
                      <Icon className={cn("h-[18px] w-[18px] shrink-0", isActive ? "text-primary" : undefined)} strokeWidth={1.9} aria-hidden="true" />
                      <span className={cn(collapsed ? "sr-only" : "min-w-0 flex-1 truncate text-left")}>{page.label}</span>
                    </button>
                  </TooltipTrigger>
                  {page.key === "settings" && !collapsed ? (
                    <button type="button" onClick={toggleSettingsExpanded} aria-expanded={settingsExpanded} aria-controls="sidebar-settings-sections" aria-label={settingsExpanded ? "收起设置分区" : "展开设置分区"} title={settingsExpanded ? "收起设置分区" : "展开设置分区"} className="mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-faint outline-none transition-colors duration-150 hover:bg-[var(--surface-3)] hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/70">
                      <ChevronRight className={cn("h-4 w-4 transition-transform duration-150 motion-reduce:transition-none", settingsExpanded && "rotate-90")} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                <TooltipContent side="right" className="flex items-center gap-2">{page.label}<Kbd>Ctrl {page.shortcut}</Kbd></TooltipContent>
              </Tooltip>
              {page.key === "settings" && settingsOpen ? (
                <div id="sidebar-settings-sections" data-testid="sidebar-settings-sections" className="ml-[21px] mt-1.5 flex flex-col gap-1 border-l border-line pl-2.5">
                  {SETTINGS_GROUPS.map((group) => (
                    <div key={group.label} className="flex flex-col gap-0.5">
                      <span className="px-2.5 pb-1 text-[11px] font-medium leading-4 text-ink-faint">{group.label}</span>
                      {group.sections.map((section) => {
                        const SectionIcon = SETTINGS_SECTION_ICONS[section];
                        const current = activeSettingsSection === section;
                        return (
                          <button key={section} type="button" aria-current={current ? "page" : undefined} onClick={() => onNavigate("settings", section)} className={cn("group relative flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] font-medium outline-none transition-[background-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-ring/70", current ? "bg-[var(--surface-2)] text-ink" : "text-ink-muted hover:bg-[var(--surface-2)] hover:text-ink")}>
                            {current ? <span aria-hidden="true" className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-primary" /> : null}
                            <SectionIcon className={cn("h-[15px] w-[15px] shrink-0", current ? "text-primary" : "text-ink-faint group-hover:text-ink")} aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate">{SETTINGS_SECTION_LABELS[section]}</span>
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
          {update ? <button type="button" onClick={onInstallUpdate} disabled={updating} aria-label={updateTitle} title={updateTitle} className="flex h-7 w-7 items-center justify-center rounded-md text-primary outline-none transition-colors duration-150 hover:bg-[var(--surface-2)] focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-70">{updateIcon("h-4 w-4")}</button> : <span className="font-mono text-[10px] leading-4 tabular-nums text-ink-faint" title={brandTitle}>{versionLabel}</span>}
        </div>
      ) : (
        <div className="mt-2 flex w-full flex-col items-center gap-1 border-t border-line px-3 pt-3">
          <div role="status" className="flex items-center justify-center gap-2 px-2 text-[11.5px] leading-4 text-ink-muted">
            <span data-testid="rail-live-indicator" aria-hidden="true" className={cn("h-1.5 w-1.5 shrink-0 rounded-full", status.dot, status.pulse && "motion-safe:animate-pulse")} />
            <span className="truncate">{status.label}</span>
          </div>
          {update ? (
            <button type="button" onClick={onInstallUpdate} disabled={updating} title={updateTitle} className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-center text-[11.5px] font-medium leading-4 text-primary-text outline-none transition-colors duration-150 hover:bg-[var(--surface-2)] focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-70">{updateIcon("h-3.5 w-3.5 shrink-0")}<span className="truncate">{updating ? "更新中…" : "点击更新"}</span><span className="shrink-0 font-mono text-[10px] tabular-nums text-ink-faint">v{update.version}</span></button>
          ) : (
            <span className="block w-full px-2 py-1 text-center font-mono text-[10.5px] leading-4 tabular-nums text-ink-faint" title={brandTitle}>{versionLabel}</span>
          )}
        </div>
      )}
    </aside>
  );
}
/** 主窗口外壳：侧栏多级导航、顶栏标题、页面切换动画、更新徽标与命令面板。 */
export function AppShell() {
  const [route, setRoute] = useState<Route>({ page: "live" });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => { try { return localStorage.getItem(COLLAPSED_STORAGE_KEY) === "1"; } catch { return false; } });
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try { localStorage.setItem(COLLAPSED_STORAGE_KEY, next ? "1" : "0"); } catch { /* 存储不可用时仅保留当前会话内的折叠状态。 */ }
      return next;
    });
  }, []);
  const lastSettingsSection = useRef<SettingsSectionId>(DEFAULT_SETTINGS_SECTION);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const reducedMotion = useReducedMotion() ?? false;
  const patchSettings = usePatchSettings();
  const { data: info } = useQuery({ queryKey: ["app-info"], queryFn: appInfo, staleTime: Infinity });
  const { data: settings } = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: getSettings, staleTime: 10_000 });
  const { data: availableUpdate } = useQuery({ queryKey: UPDATE_INFO_QUERY_KEY, queryFn: checkUpdate, staleTime: 30 * 60_000, refetchOnWindowFocus: false });
  const navigate = useCallback((nextPage: PageKey, section?: string) => {
    if (nextPage !== "settings") return setRoute({ page: nextPage });
    const target = section && isSettingsSectionId(section) ? section : lastSettingsSection.current;
    lastSettingsSection.current = target;
    setRoute({ page: "settings", section: target });
  }, []);
  const handleInstallUpdate = useCallback(async () => {
    if (updating) return;
    setUpdating(true);
    try { await installUpdate(); toast.success("更新已安装，应用即将重启"); } catch (error) { toast.error(`安装更新失败：${toErrorMessage(error)}`); } finally { setUpdating(false); }
  }, [updating]);
  const reopenOnboarding = useCallback(async () => { await patchSettings({ general: { onboarded: false } }); }, [patchSettings]);
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    onNavigate((target) => { if (isPageKey(target)) navigate(target); }).then((fn) => (disposed ? fn() : (unlisten = fn))).catch((error: unknown) => console.error("订阅 navigate 事件失败", error));
    return () => { disposed = true; unlisten?.(); };
  }, [navigate]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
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
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (key === "b") {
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
        <SidebarRail route={route} onNavigate={navigate} collapsed={sidebarCollapsed} onToggleCollapsed={toggleSidebar} version={info?.version} update={availableUpdate ?? null} updating={updating} onInstallUpdate={() => void handleInstallUpdate()} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar title={routeTitle(route)} onOpenPalette={() => setPaletteOpen(true)} />
          <main className="relative min-h-0 flex-1 overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={route.page} initial={reducedMotion ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }} transition={reducedMotion ? { duration: 0 } : { duration: 0.18, ease: [0.22, 1, 0.36, 1] }} className="h-full min-h-0">
                {route.page === "live" ? <LivePage onOpenSettings={(section) => navigate("settings", section)} onOpenHistory={() => navigate("history")} /> : route.page === "settings" ? <SettingsPage section={route.section} /> : <HistoryPage />}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
      {settings && settings.general.onboarded === false ? <OnboardingDialog settings={settings} onNavigate={navigate} /> : null}
      <ShortcutHelpDialog open={shortcutHelpOpen} onOpenChange={setShortcutHelpOpen} settings={settings} onNavigate={navigate} />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} page={route.page} onNavigate={navigate} onOpenOnboarding={reopenOnboarding} onOpenShortcutHelp={() => setShortcutHelpOpen(true)} />
    </PipelineProvider>
  );
}
