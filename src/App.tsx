import { useCallback, useEffect, useState } from "react";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onModelDownload, onSettingsChanged, type UnlistenFn } from "@/lib/api/events";
import { getSettings } from "@/lib/api/settings";
import { MODEL_DOWNLOADS_QUERY_KEY } from "@/features/settings/useSettings";
import { useTheme, type ResolvedTheme } from "@/lib/theme";
import type { ModelDownloadPayload } from "@/types";
import { AppShell } from "@/components/layout/AppShell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OverlayApp } from "@/features/overlay/OverlayApp";
import { StartupSplash } from "@/components/layout/StartupSplash";
function AppContent() {
  const windowLabel = getCurrentWindow().label, queryClient = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: getSettings });
  const [splashDone, setSplashDone] = useState(false);
  const dismissSplash = useCallback(() => setSplashDone(true), []);
  const resolvedTheme: ResolvedTheme = useTheme(settings?.general.theme ?? "system");
  useEffect(() => {
    let disposed = false; const unlisteners: UnlistenFn[] = [];
    const register = (subscription: Promise<UnlistenFn>, label: string) => subscription.then((unlisten) => (disposed ? unlisten() : unlisteners.push(unlisten))).catch((error: unknown) => console.error(`订阅 ${label} 事件失败`, error));
    register(onSettingsChanged((next) => queryClient.setQueryData(["settings"], next)), "settings-changed");
    register(onModelDownload((payload) => {
      queryClient.setQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY, (previous) => ({ ...(previous ?? {}), [payload.name]: payload }));
      if (!payload.done) return;
      void queryClient.invalidateQueries({ queryKey: ["speech-models"] }); void queryClient.invalidateQueries({ queryKey: ["engine-readiness"] });
    }), "model-download");
    return () => { disposed = true; unlisteners.forEach((unlisten) => unlisten()); };
  }, [queryClient]);
  const overlay = windowLabel === "overlay" || windowLabel === "overlay-secondary";
  const toaster = <Toaster theme={resolvedTheme} position={overlay ? "bottom-center" : "bottom-right"} richColors closeButton toastOptions={overlay ? undefined : { classNames: { toast: "!rounded-xl !border !border-[var(--border-strong)] !shadow-lift !font-sans" } }} />;
  return <>{overlay ? <OverlayApp /> : <AppShell splashDone={splashDone} />}{!overlay && !splashDone ? <StartupSplash ready={settings !== undefined} onDismiss={dismissSplash} /> : null}{toaster}</>;
}
export default function App() {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000, refetchOnWindowFocus: false } } }));
  return <QueryClientProvider client={queryClient}><TooltipProvider delayDuration={180} skipDelayDuration={80}><AppContent /></TooltipProvider></QueryClientProvider>;
}
