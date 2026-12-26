import { useQuery } from "@tanstack/react-query";
import {
  LoaderCircle,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { toErrorMessage } from "@/lib/api/errors";
import { appInfo } from "@/lib/api/session";
import { cn } from "@/lib/utils";
import type { GeneralSettings, ThemeMode } from "@/types";
import { Button } from "@/components/ui/button";

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "system", label: "跟随系统", icon: Monitor },
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
];

export interface GeneralSectionProps {
  value: GeneralSettings;
  onChange: (next: GeneralSettings) => void;
}

export function GeneralSection({ value, onChange }: GeneralSectionProps) {
  const infoQuery = useQuery({
    queryKey: ["app-info"],
    queryFn: appInfo,
    staleTime: Infinity,
  });
  const info = infoQuery.data;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <span
          id="settings-theme-label"
          className="text-[11px] font-medium text-muted-foreground"
        >
          外观主题
        </span>
        <div
          role="group"
          aria-labelledby="settings-theme-label"
          className="inline-flex w-fit rounded-[10px] border border-border/70 bg-foreground/5 p-1"
        >
          {THEME_OPTIONS.map((option) => {
            const active = value.theme === option.value;
            const Icon = option.icon;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  if (!active) onChange({ ...value, theme: option.value });
                }}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                  active
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {option.label}
              </button>
            );
          })}
        </div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          保存后立即切换主窗口与悬浮窗主题。
        </p>
      </div>

      <div className="flex flex-col gap-2 border-t border-border/60 pt-4">
        <span className="text-[11px] font-medium text-muted-foreground">应用信息</span>
        {infoQuery.isLoading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在读取应用信息…
          </p>
        ) : infoQuery.isError ? (
          <div className="flex flex-wrap items-center gap-2 text-sm text-destructive-text">
            <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>读取应用信息失败：{toErrorMessage(infoQuery.error)}</span>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => void infoQuery.refetch()}
              disabled={infoQuery.isFetching}
            >
              <RefreshCw aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : info ? (
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
            <dt className="text-muted-foreground">版本</dt>
            <dd className="font-mono text-foreground">v{info.version}</dd>
            <dt className="text-muted-foreground">数据目录</dt>
            <dd className="break-all font-mono text-xs leading-relaxed text-foreground">
              {info.dataDir}
            </dd>
          </dl>
        ) : null}
      </div>
    </div>
  );
}
