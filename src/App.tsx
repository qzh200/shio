import { useEffect, useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Toaster } from "sonner";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onModelDownload, onSettingsChanged, type UnlistenFn } from "@/lib/api/events";
import { getSettings } from "@/lib/api/settings";
import { MODEL_DOWNLOADS_QUERY_KEY } from "@/features/settings/useSettings";
import { useTheme, type ResolvedTheme } from "@/lib/theme";
import type { ModelDownloadPayload, ThemeMode } from "@/types";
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

  // 模型下载进度提升到查询缓存：离开设置页后再回来仍能看到进度并收到完成通知。
  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    onModelDownload((payload) => {
      queryClient.setQueryData<Record<string, ModelDownloadPayload>>(
        MODEL_DOWNLOADS_QUERY_KEY,
        (previous) => ({ ...(previous ?? {}), [payload.name]: payload }),
      );
      if (payload.done) {
        void queryClient.invalidateQueries({ queryKey: ["whisper-models"] });
        void queryClient.invalidateQueries({ queryKey: ["engine-readiness"] });
      }
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch((error: unknown) => {
        console.error("订阅 model-download 事件失败", error);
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
