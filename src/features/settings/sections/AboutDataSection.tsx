import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Download,
  FileText,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import {
  checkUpdate,
  dataStats,
  exportDiagnostics,
  installUpdate,
  openLogsDir,
  UPDATE_INFO_QUERY_KEY,
} from "@/lib/api/app";
import { onUpdateProgress, type UnlistenFn } from "@/lib/api/events";
import { clearHistory } from "@/lib/api/history";
import { appInfo, openDataDir } from "@/lib/api/session";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { UpdateInfo, UpdateProgressPayload } from "@/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { usePatchSettings, useResetSettings } from "../useSettings";

export interface AboutDataSectionProps {
  /** 会话是否进行中（决定是否允许清空历史记录）。 */
  running: boolean;
}

/** 关于与数据：应用信息、更新、诊断、使用引导、数据占用与危险区。 */
export function AboutDataSection({ running }: AboutDataSectionProps) {
  const queryClient = useQueryClient();
  const patch = usePatchSettings();
  const resetAll = useResetSettings();

  const [openingDir, setOpeningDir] = useState(false);
  const [openingLogs, setOpeningLogs] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [checking, setChecking] = useState(false);
  const [update, setUpdate] = useState<UpdateInfo | null>(
    () => queryClient.getQueryData<UpdateInfo | null>(UPDATE_INFO_QUERY_KEY) ?? null,
  );
  const [installing, setInstalling] = useState(false);
  const [installDone, setInstallDone] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressPayload | null>(null);
  const [exporting, setExporting] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  const infoQuery = useQuery({
    queryKey: ["app-info"],
    queryFn: appInfo,
    staleTime: Infinity,
  });
  const info = infoQuery.data;
  const statsQuery = useQuery({
    queryKey: ["data-stats"],
    queryFn: dataStats,
  });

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

  const handleOpenLogsDir = async () => {
    if (openingLogs) return;
    setOpeningLogs(true);
    try {
      await openLogsDir();
    } catch (error) {
      toast.error(`打开日志目录失败：${toErrorMessage(error)}`);
    } finally {
      setOpeningLogs(false);
    }
  };

  const handleReopenOnboarding = async () => {
    if (reopening) return;
    setReopening(true);
    try {
      const saved = await patch({ general: { onboarded: false } });
      if (saved) toast.success("已重新打开使用引导");
    } finally {
      setReopening(false);
    }
  };

  const handleCheckUpdate = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const result = await checkUpdate();
      setUpdate(result);
      queryClient.setQueryData(UPDATE_INFO_QUERY_KEY, result);
      if (result === null) {
        setUpdateProgress(null);
        setInstallDone(false);
        toast.success("已是最新版本");
      } else {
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

  const handleConfirmClear = async () => {
    if (clearing || running) return;
    setClearing(true);
    setClearError(null);
    try {
      await clearHistory();
      setClearOpen(false);
      toast.success("历史记录已清空");
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["history-search"] });
      void queryClient.invalidateQueries({ queryKey: ["session-segments"] });
      void queryClient.invalidateQueries({ queryKey: ["data-stats"] });
    } catch (error) {
      const message = toErrorMessage(error);
      setClearError(message);
      toast.error(`清空历史记录失败：${message}`);
    } finally {
      setClearing(false);
    }
  };

  const handleConfirmReset = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      const saved = await resetAll();
      if (saved) {
        setResetOpen(false);
        toast.success("已恢复默认设置");
        void queryClient.invalidateQueries({ queryKey: ["data-stats"] });
      }
    } finally {
      setResetting(false);
    }
  };

  const updatePercent = updateProgress
    ? updateProgress.total > 0
      ? (updateProgress.downloaded / updateProgress.total) * 100
      : 0
    : 0;
  const showUpdateProgress = installing || installDone || updateProgress !== null;
  const stats = statsQuery.data;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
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
              <div className="flex flex-col gap-2.5 pt-3">
                <dt className="text-ink-faint">数据目录</dt>
                <dd className="flex flex-col gap-2.5">
                  <span className="min-w-0 break-all font-mono text-xs leading-relaxed text-ink">
                    {info.dataDir}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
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
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-lg"
                      onClick={() => void handleOpenLogsDir()}
                      disabled={openingLogs}
                      aria-busy={openingLogs}
                    >
                      {openingLogs ? (
                        <LoaderCircle className="animate-spin" aria-hidden="true" />
                      ) : (
                        <ScrollText aria-hidden="true" />
                      )}
                      打开日志目录
                    </Button>
                  </div>
                </dd>
              </div>
            </dl>

            {update ? (
              <div data-testid="update-panel" className="panel-inset flex flex-col gap-3 p-4">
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
        <span className="text-xs font-medium text-ink-muted">诊断与引导</span>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3">
          <div className="min-w-0 space-y-1">
            <p className="text-[12.5px] font-medium text-ink">导出诊断信息</p>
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
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <span className="text-xs font-medium text-ink-muted">数据</span>
        {statsQuery.isLoading ? (
          <p className="flex items-center gap-2 text-[13px] text-ink-muted">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在读取数据占用…
          </p>
        ) : statsQuery.isError ? (
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-destructive-text">
            <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>读取数据占用失败：{toErrorMessage(statsQuery.error)}</span>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => void statsQuery.refetch()}
              disabled={statsQuery.isFetching}
            >
              <RefreshCw aria-hidden="true" />
              重试
            </Button>
          </div>
        ) : stats ? (
          <dl
            data-testid="data-stats"
            className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2"
          >
            <div className="flex items-center justify-between gap-3 text-[12.5px]">
              <dt className="text-ink-faint">数据库大小</dt>
              <dd className="font-mono tabular-nums text-ink">{formatBytes(stats.dbSizeBytes)}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 text-[12.5px]">
              <dt className="text-ink-faint">模型占用</dt>
              <dd className="font-mono tabular-nums text-ink">
                {formatBytes(stats.modelSizeBytes)}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 text-[12.5px]">
              <dt className="text-ink-faint">已下载模型</dt>
              <dd className="font-mono tabular-nums text-ink">{stats.modelsDownloaded}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 text-[12.5px]">
              <dt className="text-ink-faint">会话数量</dt>
              <dd className="font-mono tabular-nums text-ink">{stats.sessionCount}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 text-[12.5px]">
              <dt className="text-ink-faint">字幕段数</dt>
              <dd className="font-mono tabular-nums text-ink">{stats.segmentCount}</dd>
            </div>
          </dl>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3">
          <div className="min-w-0 space-y-1">
            <p className="text-[12.5px] font-medium text-ink">清空历史记录</p>
            <p className="text-[11px] leading-relaxed text-ink-faint">
              {running
                ? "会话进行中无法清空历史记录，请先停止翻译。"
                : "删除全部会话与字幕，设置与模型文件不受影响。"}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className={cn(
              "rounded-lg",
              !running && "hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive-text",
            )}
            onClick={() => {
              setClearError(null);
              setClearOpen(true);
            }}
            disabled={running}
            title={running ? "会话进行中无法清空历史记录" : undefined}
          >
            <Trash2 aria-hidden="true" />
            清空历史
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <span className="text-xs font-medium text-ink-muted">危险区</span>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.05] px-3.5 py-3">
          <div className="min-w-0 space-y-1">
            <p className="text-[12.5px] font-medium text-ink">恢复默认设置</p>
            <p className="text-[11px] leading-relaxed text-ink-faint">
              重置全部自定义配置并清除已保存的 API 密钥，此操作无法撤销。
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="rounded-lg border-destructive/30 text-destructive-text hover:bg-destructive/10"
            onClick={() => setResetOpen(true)}
          >
            <RotateCcw aria-hidden="true" />
            恢复默认设置
          </Button>
        </div>
      </div>

      <Dialog
        open={clearOpen}
        onOpenChange={(open) => {
          if (!open && !clearing) setClearOpen(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>清空历史记录</DialogTitle>
            <DialogDescription>
              确定清空全部历史记录吗？所有会话与字幕都会被删除，且无法撤销。
            </DialogDescription>
          </DialogHeader>
          {clearError ? (
            <p role="alert" className="break-words text-xs text-destructive-text">
              {clearError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setClearOpen(false)}
              disabled={clearing}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void handleConfirmClear()}
              disabled={clearing || running}
              aria-busy={clearing}
            >
              {clearing ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 aria-hidden="true" />
              )}
              确认清空
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={resetOpen}
        onOpenChange={(open) => {
          if (!open && !resetting) setResetOpen(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>恢复默认设置</DialogTitle>
            <DialogDescription>
              确定恢复默认设置吗？所有自定义配置都会重置，包括 API
              密钥、模型路径、悬浮窗位置与大小、主窗口尺寸以及快捷键，且无法撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setResetOpen(false)}
              disabled={resetting}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void handleConfirmReset()}
              disabled={resetting}
              aria-busy={resetting}
            >
              {resetting ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw aria-hidden="true" />
              )}
              确认恢复
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
