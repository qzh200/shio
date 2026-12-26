import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Download,
  FileText,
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
import {
  checkUpdate,
  exportDiagnostics,
  installUpdate,
  shortcutStatus,
} from "@/lib/api/app";
import { onUpdateProgress, type UnlistenFn } from "@/lib/api/events";
import { appInfo, openDataDir } from "@/lib/api/session";
import { saveSettings } from "@/lib/api/settings";
import { formatBytes } from "@/lib/format";
import {
  GLOBAL_SHORTCUT_ACTIONS,
  acceleratorFromEvent,
  formatAccelerator,
  validateShortcuts,
  type ShortcutAction,
} from "@/lib/shortcuts";
import type {
  CloseBehavior,
  GeneralSettings,
  Settings,
  ThemeMode,
  UpdateInfo,
  UpdateProgressPayload,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { SliderField } from "./SliderField";

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
  icon: LucideIcon;
}> = [
  { value: "system", label: "跟随系统", icon: Monitor },
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
];

const CLOSE_BEHAVIOR_OPTIONS: ReadonlyArray<{ value: CloseBehavior; label: string }> = [
  { value: "tray", label: "最小化到托盘" },
  { value: "quit", label: "退出程序" },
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
  /** 已保存的设置；重新打开使用引导时以此为准立即持久化。 */
  savedSettings: Settings;
}

export function GeneralSection({ value, onChange, savedSettings }: GeneralSectionProps) {
  const queryClient = useQueryClient();
  const [openingDir, setOpeningDir] = useState(false);
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [reopening, setReopening] = useState(false);
  const [checking, setChecking] = useState(false);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installDone, setInstallDone] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressPayload | null>(null);
  const [exporting, setExporting] = useState(false);

  const infoQuery = useQuery({
    queryKey: ["app-info"],
    queryFn: appInfo,
    staleTime: Infinity,
  });
  const info = infoQuery.data;
  const statusQuery = useQuery({
    queryKey: ["shortcut-status"],
    queryFn: shortcutStatus,
  });
  const failedShortcuts = (statusQuery.data ?? []).filter(
    (entry) => entry.registered === false && entry.error !== null,
  );
  const shortcutError = validateShortcuts(value.shortcuts);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    onUpdateProgress((payload) => {
      setUpdateProgress(payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error: unknown) => {
        console.error("订阅 update-progress 事件失败", error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // 录制快捷键：捕获阶段拦截按键，Esc 取消，Backspace/Delete 或「清除」解绑。
  useEffect(() => {
    if (recording === null) return;
    const action = recording;
    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        return;
      }
      const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      if (plain && (event.key === "Backspace" || event.key === "Delete")) {
        onChange({ ...value, shortcuts: { ...value.shortcuts, [action]: "" } });
        setRecording(null);
        return;
      }
      const accelerator = acceleratorFromEvent(event);
      if (accelerator === null) return;
      onChange({ ...value, shortcuts: { ...value.shortcuts, [action]: accelerator } });
      setRecording(null);
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [recording, value, onChange]);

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

  const handleReopenOnboarding = async () => {
    if (reopening) return;
    setReopening(true);
    try {
      const next: Settings = {
        ...savedSettings,
        general: { ...savedSettings.general, onboarded: false },
      };
      const saved = await saveSettings(next);
      queryClient.setQueryData(["settings"], saved);
      toast.success("已重新打开使用引导");
    } catch (error) {
      toast.error(`重新打开使用引导失败：${toErrorMessage(error)}`);
    } finally {
      setReopening(false);
    }
  };

  const handleCheckUpdate = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const result = await checkUpdate();
      if (result === null) {
        setUpdate(null);
        setUpdateProgress(null);
        setInstallDone(false);
        toast.success("已是最新版本");
      } else {
        setUpdate(result);
        setUpdateProgress(null);
        setInstallDone(false);
      }
    } catch (error) {
      toast.error(`检查更新失败：${toErrorMessage(error)}`);
    } finally {
      setChecking(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (installing || installDone) return;
    setInstalling(true);
    setUpdateProgress(null);
    setInstallDone(false);
    try {
      await installUpdate();
      setInstallDone(true);
    } catch (error) {
      toast.error(`安装更新失败：${toErrorMessage(error)}`);
    } finally {
      setInstalling(false);
    }
  };

  const handleExportDiagnostics = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const path = await exportDiagnostics();
      if (path === null) {
        toast.message("已取消导出诊断信息");
      } else {
        toast.success(`诊断信息已保存：${path}`);
      }
    } catch (error) {
      toast.error(`导出诊断信息失败：${toErrorMessage(error)}`);
    } finally {
      setExporting(false);
    }
  };

  const updatePercent = updateProgress
    ? updateProgress.total > 0
      ? (updateProgress.downloaded / updateProgress.total) * 100
      : 0
    : 0;
  const showUpdateProgress = installing || installDone || updateProgress !== null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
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

      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <span className="text-xs font-medium text-ink-muted">主窗口尺寸</span>
        <div className="grid gap-4 sm:grid-cols-2">
          <SliderField
            label="主窗口宽度"
            value={value.mainWindowWidth}
            min={720}
            max={2400}
            step={20}
            onChange={(mainWindowWidth) => onChange({ ...value, mainWindowWidth })}
            formatValue={(next) => `${next} px`}
            hint="范围 720–2400 px。"
          />
          <SliderField
            label="主窗口高度"
            value={value.mainWindowHeight}
            min={480}
            max={1600}
            step={10}
            onChange={(mainWindowHeight) => onChange({ ...value, mainWindowHeight })}
            formatValue={(next) => `${next} px`}
            hint="范围 480–1600 px。"
          />
        </div>
        <p className="text-[11.5px] leading-relaxed text-ink-faint">
          保存后立即调整主窗口尺寸；直接拖动窗口边缘调整的尺寸也会被记住。
        </p>
      </div>

      <div className="grid items-start gap-4 border-t border-line pt-5 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <span
            id="settings-close-behavior-label"
            className="text-xs font-medium text-ink-muted"
          >
            关闭主窗口时
          </span>
          <div
            role="group"
            aria-labelledby="settings-close-behavior-label"
            className="segmented w-fit"
          >
            {CLOSE_BEHAVIOR_OPTIONS.map((option) => {
              const active = value.closeBehavior === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    if (!active) onChange({ ...value, closeBehavior: option.value });
                  }}
                  className="segmented-item"
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">
            最小化到托盘后应用继续在后台运行并响应全局快捷键。
          </p>
        </div>
        <div className="flex items-start justify-between gap-3 rounded-xl border border-line bg-[var(--surface-1)] px-3.5 py-3">
          <div className="min-w-0 space-y-1">
            <Label htmlFor="settings-general-launch-at-login" className="text-ink">
              开机自动启动
            </Label>
            <p className="text-[11px] leading-relaxed text-ink-faint">
              登录系统后自动启动 Shio 并驻留托盘。
            </p>
          </div>
          <Switch
            id="settings-general-launch-at-login"
            aria-label="开机自动启动"
            checked={value.launchAtLogin}
            onCheckedChange={(launchAtLogin) => onChange({ ...value, launchAtLogin })}
          />
        </div>
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <span className="text-xs font-medium text-ink-muted">快捷键</span>
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1">
            <span className="pb-1 text-[11px] font-medium text-ink-faint">全局</span>
            <div className="flex flex-col divide-y divide-line">
              {GLOBAL_SHORTCUT_ACTIONS.map((meta) => {
                const binding = value.shortcuts[meta.action];
                const tokens = formatAccelerator(binding);
                const isRecording = recording === meta.action;
                return (
                  <div
                    key={meta.action}
                    role="group"
                    aria-label={meta.label}
                    className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3 text-[12.5px] first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-ink">{meta.label}</p>
                      <p className="text-[11px] leading-relaxed text-ink-faint">
                        {meta.description}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="flex items-center gap-1">
                        {tokens.length > 0 ? (
                          tokens.map((token, index) => (
                            <Kbd key={`${token}-${index}`}>{token}</Kbd>
                          ))
                        ) : (
                          <span className="text-[11.5px] text-ink-faint">未绑定</span>
                        )}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        aria-pressed={isRecording}
                        onClick={() =>
                          setRecording(isRecording ? null : meta.action)
                        }
                      >
                        修改
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={binding.trim() === ""}
                        onClick={() => {
                          onChange({
                            ...value,
                            shortcuts: { ...value.shortcuts, [meta.action]: "" },
                          });
                          if (isRecording) setRecording(null);
                        }}
                      >
                        清除
                      </Button>
                    </div>
                    {isRecording ? (
                      <p className="w-full text-[11px] font-medium text-primary">
                        请按下新的快捷键，按 Esc 取消
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>
            {shortcutError ? (
              <p
                role="alert"
                className="break-words rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-2.5 text-xs text-destructive-text"
              >
                {shortcutError}
              </p>
            ) : null}
            {failedShortcuts.length > 0 ? (
              <div
                role="alert"
                className="rounded-xl border border-warning/25 bg-warning/[0.08] px-3.5 py-2.5 text-xs text-warning-text"
              >
                <p className="font-medium">部分全局快捷键未生效</p>
                <ul aria-label="未生效的快捷键" className="mt-1.5 flex flex-col gap-1">
                  {failedShortcuts.map((entry) => (
                    <li key={entry.action} className="flex items-start gap-2 leading-relaxed">
                      <TriangleAlert
                        className="mt-0.5 h-3.5 w-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>
                        {entry.accelerator} — {entry.error}（可能被其他程序占用）
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-medium text-ink-faint">窗口内</span>
            <dl className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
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

      <div className="flex flex-col gap-3 border-t border-line pt-5">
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
          <div className="flex flex-col gap-3">
            <dl className="flex flex-col divide-y divide-line text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
                <dt className="text-ink-faint">版本</dt>
                <dd className="flex flex-wrap items-center gap-3">
                  <span className="font-mono text-ink">v{info.version}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-lg"
                    onClick={() => void handleCheckUpdate()}
                    disabled={checking}
                    aria-busy={checking}
                  >
                    {checking ? (
                      <LoaderCircle className="animate-spin" aria-hidden="true" />
                    ) : (
                      <RefreshCw aria-hidden="true" />
                    )}
                    检查更新
                  </Button>
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3">
                <dt className="shrink-0 text-ink-faint">数据目录</dt>
                <dd className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
                  <span className="min-w-0 break-all font-mono text-xs leading-relaxed text-ink">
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
              </div>
            </dl>

            {update ? (
              <div
                data-testid="update-panel"
                className="panel-inset flex flex-col gap-3 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[13px] font-medium text-ink">
                    发现新版本 v{update.version}
                  </p>
                  {update.date ? (
                    <span className="text-[11px] text-ink-faint">发布日期：{update.date}</span>
                  ) : null}
                </div>
                {update.body ? (
                  <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-muted">
                    {update.body}
                  </p>
                ) : null}
                <p className="text-[11px] leading-relaxed text-ink-faint">
                  当前版本 v{update.currentVersion} · 更新完成后应用会自动重启。
                </p>
                {showUpdateProgress ? (
                  <div className="flex flex-col gap-1.5">
                    <Progress
                      value={installDone ? 100 : updatePercent}
                      aria-label="更新下载进度"
                    />
                    <p className="font-mono text-[11px] tabular-nums text-ink-muted">
                      {installDone
                        ? "更新已安装，应用即将重启…"
                        : updateProgress && updateProgress.total > 0
                          ? `${formatBytes(updateProgress.downloaded)} / ${formatBytes(updateProgress.total)}`
                          : updateProgress
                            ? `已下载 ${formatBytes(updateProgress.downloaded)}`
                            : "准备下载…"}
                    </p>
                  </div>
                ) : null}
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-lg"
                    onClick={() => void handleInstallUpdate()}
                    disabled={installing || installDone}
                    aria-busy={installing}
                  >
                    {installing ? (
                      <LoaderCircle className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Download aria-hidden="true" />
                    )}
                    立即更新
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3">
          <div className="min-w-0 space-y-1">
            <p className="text-[12.5px] font-medium text-ink">使用引导</p>
            <p className="text-[11px] leading-relaxed text-ink-faint">
              重新显示首次启动时的使用引导。
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="rounded-lg"
            onClick={() => void handleReopenOnboarding()}
            disabled={reopening}
            aria-busy={reopening}
          >
            {reopening ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <BookOpen aria-hidden="true" />
            )}
            重新打开使用引导
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3">
          <div className="min-w-0 space-y-1">
            <p className="text-[12.5px] font-medium text-ink">诊断信息</p>
            <p className="text-[11px] leading-relaxed text-ink-faint">
              导出日志与诊断信息，便于排查问题。
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="rounded-lg"
            onClick={() => void handleExportDiagnostics()}
            disabled={exporting}
            aria-busy={exporting}
          >
            {exporting ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <FileText aria-hidden="true" />
            )}
            导出诊断信息
          </Button>
        </div>
      </div>
    </div>
  );
}
