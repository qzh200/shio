import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  FolderOpen,
  LoaderCircle,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { appInfo, openDataDir } from "@/lib/api/session";
import type { GeneralSettings, ThemeMode } from "@/types";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "system", label: "跟随系统", icon: Monitor },
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
];

const GLOBAL_SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: "Ctrl+Shift+Space", label: "开始/停止翻译（任意窗口）" },
  { keys: "Ctrl+Shift+H", label: "显示/隐藏悬浮字幕窗" },
  { keys: "Ctrl+Shift+L", label: "切换点击穿透" },
];

const WINDOW_SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: "Ctrl+K", label: "命令面板" },
  { keys: "Ctrl+1", label: "实时翻译" },
  { keys: "Ctrl+2", label: "历史记录" },
  { keys: "Ctrl+3", label: "设置" },
];

export interface GeneralSectionProps {
  value: GeneralSettings;
  onChange: (next: GeneralSettings) => void;
}

export function GeneralSection({ value, onChange }: GeneralSectionProps) {
  const [openingDir, setOpeningDir] = useState(false);
  const infoQuery = useQuery({
    queryKey: ["app-info"],
    queryFn: appInfo,
    staleTime: Infinity,
  });
  const info = infoQuery.data;

  const handleOpenDataDir = async () => {
    if (openingDir) return;
    setOpeningDir(true);
    try {
      await openDataDir();
    } catch (error) {
      toast.error(`打开数据目录失败：${toErrorMessage(error)}`);
    } finally {
      setOpeningDir(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="panel-inset flex flex-col gap-2 p-4">
        <span id="settings-theme-label" className="text-xs font-medium text-ink-muted">
          外观主题
        </span>
        <div role="group" aria-labelledby="settings-theme-label" className="segmented w-fit">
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
                className="segmented-item"
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {option.label}
              </button>
            );
          })}
        </div>
        <p className="text-[11.5px] leading-relaxed text-ink-faint">
          保存后立即切换主窗口与悬浮窗主题。
        </p>
      </div>

      <div className="flex flex-col gap-2.5 border-t border-line pt-4">
        <span className="text-xs font-medium text-ink-muted">快捷键</span>
        <div className="panel-inset grid gap-x-8 gap-y-4 p-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-medium text-ink-faint">全局</span>
            <dl className="flex flex-col gap-2">
              {GLOBAL_SHORTCUTS.map((shortcut) => (
                <div
                  key={shortcut.keys}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"
                >
                  <dt className="text-ink-muted">{shortcut.label}</dt>
                  <dd>
                    <Kbd>{shortcut.keys}</Kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-medium text-ink-faint">窗口内</span>
            <dl className="flex flex-col gap-2">
              {WINDOW_SHORTCUTS.map((shortcut) => (
                <div
                  key={shortcut.keys}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"
                >
                  <dt className="text-ink-muted">{shortcut.label}</dt>
                  <dd>
                    <Kbd>{shortcut.keys}</Kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-2.5 border-t border-line pt-4">
        <span className="text-xs font-medium text-ink-muted">应用信息</span>
        {infoQuery.isLoading ? (
          <p className="flex items-center gap-2 text-[13px] text-ink-muted">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在读取应用信息…
          </p>
        ) : infoQuery.isError ? (
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-destructive-text">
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
          <dl className="panel-inset grid gap-x-6 gap-y-3 p-4 text-[13px] sm:grid-cols-[auto_minmax(0,1fr)]">
            <dt className="text-ink-faint">版本</dt>
            <dd className="font-mono text-ink">v{info.version}</dd>
            <dt className="self-center text-ink-faint">数据目录</dt>
            <dd className="flex flex-wrap items-center justify-between gap-3">
              <span className="break-all font-mono text-xs leading-relaxed text-ink">
                {info.dataDir}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="rounded-lg"
                onClick={() => void handleOpenDataDir()}
                disabled={openingDir}
                aria-busy={openingDir}
              >
                {openingDir ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : (
                  <FolderOpen aria-hidden="true" />
                )}
                打开数据目录
              </Button>
            </dd>
          </dl>
        ) : null}
      </div>
    </div>
  );
}
