import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { toast } from "sonner";
import { checkUpdate, installUpdate, UPDATE_INFO_QUERY_KEY } from "@/lib/api/app";
import { toErrorMessage } from "@/lib/api/errors";
import { appInfo } from "@/lib/api/session";
import { onNavigate, type UnlistenFn } from "@/lib/api/events";
import { getSettings } from "@/lib/api/settings";
import {
  DEFAULT_SETTINGS_SECTION,
  isPageKey,
  isSettingsSectionId,
  routeTitle,
  SHORTCUT_PAGES,
  type PageKey,
  type Route,
  type SettingsSectionId,
} from "@/lib/navigation";
import { HistoryPage } from "@/features/history/HistoryPage";
import { LivePage } from "@/features/live/LivePage";
import { PipelineProvider } from "@/features/live/usePipeline";
import { OnboardingDialog } from "@/features/onboarding/OnboardingDialog";
import { SettingsPage } from "@/features/settings/SettingsPage";
import {
  SETTINGS_QUERY_KEY,
  usePatchSettings,
} from "@/features/settings/useSettings";
import { CommandPalette } from "./CommandPalette";
import { ShortcutHelpDialog } from "./ShortcutHelpDialog";
import { SidebarRail } from "./SidebarRail";
import { TopBar } from "./TopBar";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return true;
  if (target.isContentEditable) return true;
  const editable = target.getAttribute("contenteditable");
  return editable === "" || editable === "true" || editable === "plaintext-only";
}

/** 主窗口外壳：侧栏多级导航、顶栏标题、页面切换动画、更新徽标与命令面板。 */
export function AppShell() {
  const [route, setRoute] = useState<Route>({ page: "live" });
  const lastSettingsSection = useRef<SettingsSectionId>(DEFAULT_SETTINGS_SECTION);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [updating, setUpdating] = useState(false);
  const reducedMotion = useReducedMotion() ?? false;
  const patchSettings = usePatchSettings();
  const { data: info } = useQuery({
    queryKey: ["app-info"],
    queryFn: appInfo,
    staleTime: Infinity,
  });
  const { data: settings } = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: getSettings,
    staleTime: 10_000,
  });
  const { data: availableUpdate } = useQuery({
    queryKey: UPDATE_INFO_QUERY_KEY,
    queryFn: checkUpdate,
    staleTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  });

  const navigate = useCallback((nextPage: PageKey, section?: string) => {
    if (nextPage === "settings") {
      const target = section && isSettingsSectionId(section) ? section : lastSettingsSection.current;
      lastSettingsSection.current = target;
      setRoute({ page: "settings", section: target });
      return;
    }
    setRoute({ page: nextPage });
  }, []);

  const openSettings = useCallback(
    (section?: SettingsSectionId) => {
      navigate("settings", section);
    },
    [navigate],
  );

  const handleInstallUpdate = useCallback(async () => {
    if (updating) return;
    setUpdating(true);
    try {
      await installUpdate();
      toast.success("更新已安装，应用即将重启");
    } catch (error) {
      toast.error(`安装更新失败：${toErrorMessage(error)}`);
    } finally {
      setUpdating(false);
    }
  }, [updating]);

  const reopenOnboarding = useCallback(async () => {
    await patchSettings({ general: { onboarded: false } });
  }, [patchSettings]);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    onNavigate((target) => {
      if (isPageKey(target)) navigate(target);
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch((error: unknown) => {
        // 事件订阅失败不应阻塞界面渲染；页面仍可通过侧栏与快捷键切换。
        console.error("订阅 navigate 事件失败", error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [navigate]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      // `?`（Shift+/）打开快捷键帮助；输入框内不拦截。
      if (
        event.key === "?" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        if (isEditableTarget(event.target)) return;
        event.preventDefault();
        setShortcutHelpOpen(true);
        return;
      }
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
          route={route}
          onNavigate={navigate}
          version={info?.version}
          update={availableUpdate ?? null}
          updating={updating}
          onInstallUpdate={() => void handleInstallUpdate()}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar title={routeTitle(route)} onOpenPalette={() => setPaletteOpen(true)} />
          <main className="relative min-h-0 flex-1 overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={route.page === "settings" ? `settings-${route.section}` : route.page}
                initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
                transition={reducedMotion ? { duration: 0 } : { duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="h-full min-h-0"
              >
                {route.page === "live" ? (
                  <LivePage
                    onOpenSettings={openSettings}
                    onOpenHistory={() => navigate("history")}
                  />
                ) : route.page === "settings" ? (
                  <SettingsPage section={route.section} />
                ) : (
                  <HistoryPage />
                )}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
      {settings && settings.general.onboarded === false ? (
        <OnboardingDialog settings={settings} onNavigate={navigate} />
      ) : null}
      <ShortcutHelpDialog
        open={shortcutHelpOpen}
        onOpenChange={setShortcutHelpOpen}
        settings={settings}
        onNavigate={navigate}
      />
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        page={route.page}
        onNavigate={navigate}
        onOpenOnboarding={reopenOnboarding}
        onOpenShortcutHelp={() => setShortcutHelpOpen(true)}
      />
    </PipelineProvider>
  );
}
