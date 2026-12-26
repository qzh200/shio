import { useEffect, useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { History, type LucideIcon } from "lucide-react";
import { Toaster } from "sonner";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onSettingsChanged, type UnlistenFn } from "@/lib/api/events";
import { appInfo } from "@/lib/api/session";
import { getSettings } from "@/lib/api/settings";
import { useTheme, type ResolvedTheme } from "@/lib/theme";
import type { ThemeMode } from "@/types";
import { TiltCard } from "@/components/glass/TiltCard";
import { PageHeader } from "@/components/layout/PageHeader";
import { Sidebar, type PageKey } from "@/components/layout/Sidebar";
import { Card } from "@/components/ui/card";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LivePage } from "@/features/live/LivePage";
import { PipelineProvider } from "@/features/live/usePipeline";
import { SettingsPage } from "@/features/settings/SettingsPage";

interface PageMeta {
  title: string;
  description: string;
  icon: LucideIcon;
  emptyTitle: string;
  emptyHint: string;
}

const PAGE_META: Record<"history", PageMeta> = {
  history: {
    title: "历史记录",
    description: "回看已保存的会话并导出 Markdown。",
    icon: History,
    emptyTitle: "历史记录",
    emptyHint: "完成一次翻译会话后，这里会列出会话摘要、逐行字幕与导出操作。",
  },
};

function PlaceholderPage({ page }: { page: "history" }) {
  const meta = PAGE_META[page];
  const Icon = meta.icon;
  return (
    <div className="flex min-h-full flex-col gap-5">
      <PageHeader icon={Icon} title={meta.title} description={meta.description} />
      <TiltCard className="max-w-2xl">
        <Card className="p-6">
          <div className="flex items-start gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary">
              <Icon className="h-5 w-5" />
            </div>
            <div className="min-w-0 space-y-1.5">
              <p className="text-sm font-medium text-foreground">{meta.emptyTitle}</p>
              <p className="text-sm leading-relaxed text-muted-foreground">{meta.emptyHint}</p>
            </div>
          </div>
        </Card>
      </TiltCard>
    </div>
  );
}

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
                  <PlaceholderPage page="history" />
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
    // Task 14 将替换为 OverlayApp。
    return (
      <div className="flex h-full w-full items-center justify-center text-sm text-foreground">
        Overlay
      </div>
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
