import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { appInfo } from "@/lib/api/session";
import { SHORTCUT_PAGES, type PageKey } from "@/lib/navigation";
import { HistoryPage } from "@/features/history/HistoryPage";
import { LivePage } from "@/features/live/LivePage";
import { PipelineProvider } from "@/features/live/usePipeline";
import { SettingsPage, type SettingsFocusRequest } from "@/features/settings/SettingsPage";
import { CommandPalette } from "./CommandPalette";
import { SidebarRail } from "./SidebarRail";
import { TopBar } from "./TopBar";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.isContentEditable
  );
}

/** 主窗口外壳：图标导航栏、顶部状态栏、页面切换动画与命令面板。 */
export function AppShell() {
  const [page, setPage] = useState<PageKey>("live");
  const [settingsJump, setSettingsJump] = useState<SettingsFocusRequest | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const reducedMotion = useReducedMotion() ?? false;
  const { data: info } = useQuery({
    queryKey: ["app-info"],
    queryFn: appInfo,
    staleTime: Infinity,
  });

  const navigate = useCallback((nextPage: PageKey, section?: string) => {
    setPage(nextPage);
    if (nextPage === "settings" && section) {
      setSettingsJump((previous) => ({ section, nonce: (previous?.nonce ?? 0) + 1 }));
    } else {
      setSettingsJump(null);
    }
  }, []);

  const openSettings = useCallback(() => {
    setSettingsJump(null);
    setPage("settings");
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const modifier = event.ctrlKey || event.metaKey;
      if (!modifier || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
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
  }, [navigate]);

  return (
    <PipelineProvider>
      <div className="flex h-full w-full overflow-hidden text-ink">
        <SidebarRail
          active={page}
          onNavigate={navigate}
          onOpenPalette={() => setPaletteOpen(true)}
          version={info?.version}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar onNavigate={navigate} onOpenPalette={() => setPaletteOpen(true)} />
          <main className="relative min-h-0 flex-1 overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={page}
                initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
                transition={reducedMotion ? { duration: 0 } : { duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="h-full min-h-0"
              >
                {page === "live" ? (
                  <LivePage onOpenSettings={openSettings} />
                ) : page === "settings" ? (
                  <SettingsPage focusSection={settingsJump} />
                ) : (
                  <HistoryPage />
                )}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        page={page}
        onNavigate={navigate}
      />
    </PipelineProvider>
  );
}
