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
import { getSettings } from "@/lib/api/settings";
import { useTheme, type ResolvedTheme } from "@/lib/theme";
import type { ThemeMode } from "@/types";
import { AppShell } from "@/components/layout/AppShell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OverlayApp } from "@/features/overlay/OverlayApp";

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
      <AppShell />
      <Toaster
        theme={resolvedTheme}
        position="bottom-right"
        richColors
        closeButton
        toastOptions={{
          classNames: {
            toast:
              "!rounded-xl !border !border-[var(--border-strong)] !shadow-lift !font-sans",
          },
        }}
      />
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
      <TooltipProvider delayDuration={180} skipDelayDuration={80}>
        <AppContent />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
