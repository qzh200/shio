import { useEffect, useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { Toaster } from "sonner";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onSettingsChanged, type UnlistenFn } from "@/lib/api/events";
import { appInfo } from "@/lib/api/session";
import { getSettings } from "@/lib/api/settings";
import { useTheme, type ResolvedTheme } from "@/lib/theme";
import type { ThemeMode } from "@/types";
import { Sidebar, type PageKey } from "@/components/layout/Sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HistoryPage } from "@/features/history/HistoryPage";
import { OverlayApp } from "@/features/overlay/OverlayApp";
import { LivePage } from "@/features/live/LivePage";
import { PipelineProvider } from "@/features/live/usePipeline";
import { SettingsPage } from "@/features/settings/SettingsPage";

function MainShell({ themeMode }: { themeMode: ThemeMode }) {
  const [page, setPage] = useState<PageKey>("live");
  const { data: info } = useQuery({
    queryKey: ["app-info"],
    queryFn: appInfo,
    staleTime: Infinity,
  });

  return (
    <PipelineProvider>
      <div className="flex h-full w-full gap-4 p-4">
        <Sidebar
          active={page}
          onNavigate={setPage}
          themeMode={themeMode}
          version={info?.version}
        />
        <main className="min-w-0 flex-1 overflow-hidden">
          <div className="h-full overflow-y-auto pr-1">
            <AnimatePresence mode="wait" initial={false}>
              <motion.section
                key={page}
                className="min-h-full"
                initial={{ opacity: 0, scale: 0.985 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.99 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
              >
                {page === "live" ? (
                  <LivePage />
                ) : page === "settings" ? (
                  <SettingsPage />
                ) : (
                  <HistoryPage />
                )}
              </motion.section>
            </AnimatePresence>
          </div>
        </main>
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
      <MainShell themeMode={themeMode} />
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
