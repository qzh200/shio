import { useEffect, useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Toaster } from "sonner";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onSettingsChanged, type UnlistenFn } from "@/lib/api/events";
import { appInfo } from "@/lib/api/session";
import { getSettings } from "@/lib/api/settings";
import { useTheme, type ResolvedTheme } from "@/lib/theme";
import type { ThemeMode } from "@/types";
import { AppSidebar, type PageKey } from "@/components/layout/AppSidebar";
import { StatusBar } from "@/components/layout/StatusBar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HistoryPage } from "@/features/history/HistoryPage";
import { OverlayApp } from "@/features/overlay/OverlayApp";
import { LivePage } from "@/features/live/LivePage";
import { PipelineProvider } from "@/features/live/usePipeline";
import { SettingsPage } from "@/features/settings/SettingsPage";

const SHORTCUT_PAGES: Record<string, PageKey> = {
  "1": "live",
  "2": "history",
  "3": "settings",
};

function MainShell() {
  const [page, setPage] = useState<PageKey>("live");
  const { data: info } = useQuery({
    queryKey: ["app-info"],
    queryFn: appInfo,
    staleTime: Infinity,
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const next = SHORTCUT_PAGES[event.key];
      if (!next) return;
      event.preventDefault();
      setPage(next);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <PipelineProvider>
      <div className="flex h-full w-full bg-[var(--app-bg)] text-foreground">
        <AppSidebar active={page} onNavigate={setPage} version={info?.version} />
        <div className="flex min-w-0 flex-1 flex-col">
          <main className="min-h-0 flex-1 overflow-hidden">
            {page === "live" ? (
              <LivePage />
            ) : page === "settings" ? (
              <SettingsPage />
            ) : (
              <HistoryPage />
            )}
          </main>
          <StatusBar />
        </div>
      </div>
    </PipelineProvider>
  );
}

function AppContent() {
  const windowLabel = getCurrentWindow().label;
  const queryClient = useQueryClient();
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: getSettings,
  });
  const themeMode: ThemeMode = settings?.general.theme ?? "system";
  const resolvedTheme: ResolvedTheme = useTheme(themeMode);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    onSettingsChanged((next) => {
      queryClient.setQueryData(["settings"], next);
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch((error: unknown) => {
        // 事件订阅失败不应阻塞界面渲染；设置仍可通过查询刷新。
        console.error("订阅 settings-changed 事件失败", error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [queryClient]);

  if (windowLabel === "overlay") {
    return (
      <>
        <OverlayApp />
        <Toaster theme={resolvedTheme} position="bottom-center" richColors closeButton />
      </>
    );
  }

  return (
    <>
      <MainShell />
      <Toaster theme={resolvedTheme} position="bottom-right" richColors closeButton />
    </>
  );
}

export default function App() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            staleTime: 10_000,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={200}>
        <AppContent />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
