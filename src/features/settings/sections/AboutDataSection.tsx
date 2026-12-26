import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Download, FileText, FolderOpen, LoaderCircle, RefreshCw, RotateCcw, ScrollText, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { checkUpdate, dataStats, exportDiagnostics, installUpdate, openLogsDir, UPDATE_INFO_QUERY_KEY } from "@/lib/api/app";
import { onUpdateProgress, type UnlistenFn } from "@/lib/api/events";
import { clearHistory } from "@/lib/api/history";
import { appInfo, openDataDir } from "@/lib/api/session";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { UpdateInfo, UpdateProgressPayload } from "@/types";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ActionCard, BusyButton, ConfirmDialog, SubHeading } from "@/components/settings/fields";
import { usePatchSettings, useResetSettings } from "../useSettings";
export interface AboutDataSectionProps { running: boolean }
const LoadingLine = ({ label }: { label: string }) => <p className="flex items-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{label}</p>;
const RetryError = ({ label, error, busy, onRetry }: { label: string; error: unknown; busy: boolean; onRetry: () => void }) => (
  <div className="flex flex-wrap items-center gap-2 text-[13px] text-destructive-text">
    <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
    <span>{label}：{toErrorMessage(error)}</span>
    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void onRetry()} disabled={busy}><RefreshCw aria-hidden="true" />重试</Button>
  </div>
);
function useAction(errorPrefix?: string) {
  const [busy, setBusy] = useState(false);
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await task(); } catch (error) { if (errorPrefix) toast.error(`${errorPrefix}：${toErrorMessage(error)}`); } finally { setBusy(false); }
  };
  return [busy, run] as const;
}
/** 关于与数据：应用信息、更新、诊断、使用引导、数据占用与危险区。 */
export function AboutDataSection({ running }: AboutDataSectionProps) {
  const queryClient = useQueryClient(), patch = usePatchSettings(), resetAll = useResetSettings();
  const [openingDir, runOpenDir] = useAction("打开数据目录失败"), [openingLogs, runOpenLogs] = useAction("打开日志目录失败");
  const [reopening, runReopen] = useAction(), [checking, runCheck] = useAction("检查更新失败"), [exporting, runExport] = useAction("导出诊断信息失败");
  const [update, setUpdate] = useState<UpdateInfo | null>(() => queryClient.getQueryData<UpdateInfo | null>(UPDATE_INFO_QUERY_KEY) ?? null);
  const [installing, setInstalling] = useState(false), [installDone, setInstallDone] = useState(false), [updateProgress, setUpdateProgress] = useState<UpdateProgressPayload | null>(null);
  const [clearOpen, setClearOpen] = useState(false), [clearing, setClearing] = useState(false), [clearError, setClearError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false), [resetting, setResetting] = useState(false);
  const infoQuery = useQuery({ queryKey: ["app-info"], queryFn: appInfo, staleTime: Infinity });
  const statsQuery = useQuery({ queryKey: ["data-stats"], queryFn: dataStats });
  const info = infoQuery.data, stats = statsQuery.data;
  useEffect(() => {
    let unlisten: UnlistenFn | undefined, disposed = false;
    onUpdateProgress(setUpdateProgress).then((fn) => { if (disposed) fn(); else unlisten = fn; }).catch((error) => console.error("订阅 update-progress 事件失败", error));
    return () => { disposed = true; unlisten?.(); };
  }, []);
  const handleOpenDataDir = () => runOpenDir(() => openDataDir());
  const handleOpenLogsDir = () => runOpenLogs(() => openLogsDir());
  const handleReopenOnboarding = () => runReopen(async () => { if (await patch({ general: { onboarded: false } })) toast.success("已重新打开使用引导"); });
  const handleCheckUpdate = () => runCheck(async () => {
    const result = await checkUpdate();
    setUpdate(result);
    queryClient.setQueryData(UPDATE_INFO_QUERY_KEY, result);
    setUpdateProgress(null);
    setInstallDone(false);
    if (result === null) toast.success("已是最新版本");
  });
  const handleExportDiagnostics = () => runExport(async () => {
    const path = await exportDiagnostics();
    if (path === null) toast.message("已取消导出诊断信息"); else toast.success(`诊断信息已保存：${path}`);
  });
  const handleInstallUpdate = async () => {
    if (installing || installDone) return;
    setInstalling(true); setUpdateProgress(null); setInstallDone(false);
    try { await installUpdate(); setInstallDone(true); } catch (error) { toast.error(`安装更新失败：${toErrorMessage(error)}`); } finally { setInstalling(false); }
  };
  const handleConfirmClear = async () => {
    if (clearing || running) return;
    setClearing(true); setClearError(null);
    try {
      await clearHistory();
      setClearOpen(false);
      toast.success("历史记录已清空");
      for (const queryKey of [["sessions"], ["history-search"], ["session-segments"], ["data-stats"]]) void queryClient.invalidateQueries({ queryKey });
    } catch (error) { const message = toErrorMessage(error); setClearError(message); toast.error(`清空历史记录失败：${message}`); } finally { setClearing(false); }
  };
  const handleConfirmReset = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      if (await resetAll()) { setResetOpen(false); toast.success("已恢复默认设置"); void queryClient.invalidateQueries({ queryKey: ["data-stats"] }); }
    } finally { setResetting(false); }
  };
  const updatePercent = updateProgress && updateProgress.total > 0 ? (updateProgress.downloaded / updateProgress.total) * 100 : 0;
  const showUpdateProgress = installing || installDone || updateProgress !== null;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <SubHeading>应用信息</SubHeading>
        {infoQuery.isLoading ? <LoadingLine label="正在读取应用信息…" /> : infoQuery.isError ? <RetryError label="读取应用信息失败" error={infoQuery.error} busy={infoQuery.isFetching} onRetry={infoQuery.refetch} /> : info ? (
          <div className="flex flex-col gap-3">
            <dl className="flex flex-col divide-y divide-line text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3"><dt className="text-ink-faint">版本</dt><dd className="flex flex-wrap items-center gap-3"><span className="font-mono text-ink">v{info.version}</span><BusyButton variant="outline" size="sm" className="rounded-lg" icon={RefreshCw} busy={checking} onClick={() => void handleCheckUpdate()}>检查更新</BusyButton></dd></div>
              <div className="flex flex-col gap-2.5 pt-3"><dt className="text-ink-faint">数据目录</dt><dd className="flex flex-col gap-2.5">
                <span className="min-w-0 break-all font-mono text-xs leading-relaxed text-ink">{info.dataDir}</span>
                <div className="flex flex-wrap items-center gap-2"><BusyButton variant="outline" size="sm" className="rounded-lg" icon={FolderOpen} busy={openingDir} onClick={() => void handleOpenDataDir()}>打开数据目录</BusyButton><BusyButton variant="outline" size="sm" className="rounded-lg" icon={ScrollText} busy={openingLogs} onClick={() => void handleOpenLogsDir()}>打开日志目录</BusyButton></div>
              </dd></div>
            </dl>
            {update ? (
              <div data-testid="update-panel" className="panel-inset flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[13px] font-medium text-ink">发现新版本 v{update.version}</p>{update.date ? <span className="text-[11px] text-ink-faint">发布日期：{update.date}</span> : null}</div>
                {update.body ? <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-muted">{update.body}</p> : null}
                <p className="text-[11px] leading-relaxed text-ink-faint">当前版本 v{update.currentVersion} · 更新完成后应用会自动重启。</p>
                {showUpdateProgress ? <div className="flex flex-col gap-1.5"><Progress value={installDone ? 100 : updatePercent} aria-label="更新下载进度" /><p className="font-mono text-[11px] tabular-nums text-ink-muted">{installDone ? "更新已安装，应用即将重启…" : updateProgress && updateProgress.total > 0 ? `${formatBytes(updateProgress.downloaded)} / ${formatBytes(updateProgress.total)}` : updateProgress ? `已下载 ${formatBytes(updateProgress.downloaded)}` : "准备下载…"}</p></div> : null}
                <div><BusyButton variant="outline" size="sm" className="rounded-lg" icon={Download} busy={installing} disabled={installing || installDone} onClick={() => void handleInstallUpdate()}>立即更新</BusyButton></div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>诊断与引导</SubHeading>
        <ActionCard title="导出诊断信息" description="导出日志与诊断信息，便于排查问题。" action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={FileText} busy={exporting} onClick={() => void handleExportDiagnostics()}>导出诊断信息</BusyButton>} />
        <ActionCard title="使用引导" description="重新显示首次启动时的使用引导。" action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={BookOpen} busy={reopening} onClick={() => void handleReopenOnboarding()}>重新打开使用引导</BusyButton>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>数据</SubHeading>
        {statsQuery.isLoading ? <LoadingLine label="正在读取数据占用…" /> : statsQuery.isError ? <RetryError label="读取数据占用失败" error={statsQuery.error} busy={statsQuery.isFetching} onRetry={statsQuery.refetch} /> : stats ? (
          <dl data-testid="data-stats" className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
            {([["数据库大小", formatBytes(stats.dbSizeBytes)], ["模型占用", formatBytes(stats.modelSizeBytes)], ["已下载模型", stats.modelsDownloaded], ["会话数量", stats.sessionCount], ["字幕段数", stats.segmentCount]] as const).map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 text-[12.5px]"><dt className="text-ink-faint">{label}</dt><dd className="font-mono tabular-nums text-ink">{value}</dd></div>)}
          </dl>
        ) : null}
        <ActionCard title="清空历史记录" description={running ? "会话进行中无法清空历史记录，请先停止翻译。" : "删除全部会话与字幕，设置与模型文件不受影响。"} action={<Button variant="outline" size="sm" className={cn("rounded-lg", !running && "hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive-text")} onClick={() => { setClearError(null); setClearOpen(true); }} disabled={running} title={running ? "会话进行中无法清空历史记录" : undefined}><Trash2 aria-hidden="true" />清空历史</Button>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>危险区</SubHeading>
        <ActionCard title="恢复默认设置" description="重置全部自定义配置并清除已保存的 API 密钥，此操作无法撤销。" danger action={<Button variant="outline" size="sm" className="rounded-lg border-destructive/30 text-destructive-text hover:bg-destructive/10" onClick={() => setResetOpen(true)}><RotateCcw aria-hidden="true" />恢复默认设置</Button>} />
      </div>
      <ConfirmDialog open={clearOpen} title="清空历史记录" description="确定清空全部历史记录吗？所有会话与字幕都会被删除，且无法撤销。" confirmLabel="确认清空" icon={Trash2} busy={clearing} disabled={running} error={clearError} onCancel={() => setClearOpen(false)} onConfirm={handleConfirmClear} />
      <ConfirmDialog open={resetOpen} title="恢复默认设置" description="确定恢复默认设置吗？所有自定义配置都会重置，包括 API 密钥、模型路径、悬浮窗位置与大小、主窗口尺寸以及快捷键，且无法撤销。" confirmLabel="确认恢复" icon={RotateCcw} busy={resetting} onCancel={() => setResetOpen(false)} onConfirm={handleConfirmReset} />
    </div>
  );
}
