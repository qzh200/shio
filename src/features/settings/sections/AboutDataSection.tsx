import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, BookOpen, Download, FileText, FolderOpen, LoaderCircle, Lock, RefreshCw, RotateCcw, ScrollText, Trash2, TriangleAlert, Upload } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { checkUpdate, dataStats, exportDiagnostics, installUpdate, openLogsDir, runtimeStats, setHistoryEncryption, UPDATE_INFO_QUERY_KEY } from "@/lib/api/app";
import { onUpdateProgress, type UnlistenFn } from "@/lib/api/events";
import { backupData, clearHistory, pruneHistory, restoreBackup } from "@/lib/api/history";
import { appInfo, openDataDir } from "@/lib/api/session";
import { formatBytes } from "@/lib/format";
import { useI18n, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { HistorySettings, RuntimeStatsSnapshot, UpdateInfo, UpdateProgressPayload } from "@/types";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ActionCard, BusyButton, ConfirmDialog, NumberField, NumberSliderField, SubHeading, SwitchRow } from "@/components/settings/fields";
import { SETTINGS_QUERY_KEY, usePatchSettings, useResetSettings, useSettingsData } from "../useSettings";
export interface AboutDataSectionProps { running: boolean }
const LoadingLine = ({ label }: { label: string }) => <p className="flex items-center gap-2 text-[13px] text-ink-muted"><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{label}</p>;
const RetryError = ({ label, error, busy, onRetry }: { label: string; error: unknown; busy: boolean; onRetry: () => void }) => {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px] text-destructive-text">
      <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{t("{prefix}：{error}", { prefix: label, error: toErrorMessage(error) })}</span>
      <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void onRetry()} disabled={busy}><RefreshCw aria-hidden="true" />{t("重试")}</Button>
    </div>
  );
};
function useAction(errorPrefix: string | undefined, t: Translate) {
  const [busy, setBusy] = useState(false);
  const run = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await task(); } catch (error) { if (errorPrefix) toast.error(t("{prefix}：{error}", { prefix: t(errorPrefix), error: toErrorMessage(error) })); } finally { setBusy(false); }
  };
  return [busy, run] as const;
}
/** 关于与数据：应用信息、更新、诊断、使用引导、历史与隐私、运行状态、数据占用与危险区。 */
export function AboutDataSection({ running }: AboutDataSectionProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient(), patch = usePatchSettings(), resetAll = useResetSettings();
  const settingsQuery = useSettingsData();
  const historySettings = settingsQuery.data?.history;
  const [openingDir, runOpenDir] = useAction("打开数据目录失败", t), [openingLogs, runOpenLogs] = useAction("打开日志目录失败", t);
  const [reopening, runReopen] = useAction(undefined, t), [checking, runCheck] = useAction("检查更新失败", t), [exporting, runExport] = useAction("导出诊断信息失败", t);
  const [update, setUpdate] = useState<UpdateInfo | null>(() => queryClient.getQueryData<UpdateInfo | null>(UPDATE_INFO_QUERY_KEY) ?? null);
  const [installing, setInstalling] = useState(false), [installDone, setInstallDone] = useState(false), [updateProgress, setUpdateProgress] = useState<UpdateProgressPayload | null>(null);
  const [clearOpen, setClearOpen] = useState(false), [clearing, setClearing] = useState(false), [clearError, setClearError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false), [resetting, setResetting] = useState(false);
  const [historyBusy, setHistoryBusy] = useState<null | "prune" | "backup" | "restore">(null);
  const [restoreOpen, setRestoreOpen] = useState(false), [restoreError, setRestoreError] = useState<string | null>(null);
  const [encryptTarget, setEncryptTarget] = useState<boolean | null>(null), [encrypting, setEncrypting] = useState(false), [encryptError, setEncryptError] = useState<string | null>(null);
  const infoQuery = useQuery({ queryKey: ["app-info"], queryFn: appInfo, staleTime: Infinity });
  const statsQuery = useQuery({ queryKey: ["data-stats"], queryFn: dataStats });
  const runtimeQuery = useQuery<RuntimeStatsSnapshot>({ queryKey: ["runtime-stats"], queryFn: runtimeStats });
  const info = infoQuery.data, stats = statsQuery.data, runtime = runtimeQuery.data;
  useEffect(() => {
    let unlisten: UnlistenFn | undefined, disposed = false;
    onUpdateProgress(setUpdateProgress).then((fn) => { if (disposed) fn(); else unlisten = fn; }).catch((error) => console.error("订阅 update-progress 事件失败", error));
    return () => { disposed = true; unlisten?.(); };
  }, []);
  const handleOpenDataDir = () => runOpenDir(() => openDataDir());
  const handleOpenLogsDir = () => runOpenLogs(() => openLogsDir());
  const handleReopenOnboarding = () => runReopen(async () => { if (await patch({ general: { onboarded: false } })) toast.success(t("已重新打开使用引导")); });
  const handleCheckUpdate = () => runCheck(async () => {
    const result = await checkUpdate();
    setUpdate(result);
    queryClient.setQueryData(UPDATE_INFO_QUERY_KEY, result);
    setUpdateProgress(null);
    setInstallDone(false);
    if (result === null) toast.success(t("已是最新版本"));
  });
  const handleExportDiagnostics = () => runExport(async () => {
    const path = await exportDiagnostics();
    if (path === null) toast.message(t("已取消导出诊断信息")); else toast.success(t("诊断信息已保存：{path}", { path }));
  });
  const handleInstallUpdate = async () => {
    if (installing || installDone) return;
    setInstalling(true); setUpdateProgress(null); setInstallDone(false);
    try { await installUpdate(); setInstallDone(true); } catch (error) { toast.error(t("安装更新失败：{error}", { error: toErrorMessage(error) })); } finally { setInstalling(false); }
  };
  const handleConfirmClear = async () => {
    if (clearing || running) return;
    setClearing(true); setClearError(null);
    try {
      await clearHistory();
      setClearOpen(false);
      toast.success(t("历史记录已清空"));
      for (const queryKey of [["sessions"], ["history-search"], ["session-segments"], ["data-stats"], ["usage-stats"]]) void queryClient.invalidateQueries({ queryKey });
    } catch (error) { const message = toErrorMessage(error); setClearError(message); toast.error(t("清空历史记录失败：{error}", { error: message })); } finally { setClearing(false); }
  };
  const handleConfirmReset = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      if (await resetAll()) { setResetOpen(false); toast.success(t("已恢复默认设置")); void queryClient.invalidateQueries({ queryKey: ["data-stats"] }); }
    } finally { setResetting(false); }
  };
  const commitHistory = (next: Partial<HistorySettings>) => void patch({ history: next });
  const handlePrune = async () => {
    if (historyBusy !== null) return;
    setHistoryBusy("prune");
    try {
      const count = await pruneHistory();
      toast.success(t("已清理 {count} 条历史会话", { count }));
      for (const queryKey of [["sessions"], ["history-search"], ["session-segments"], ["data-stats"], ["usage-stats"]]) void queryClient.invalidateQueries({ queryKey });
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("清理历史失败"), error: toErrorMessage(error) })); }
    finally { setHistoryBusy(null); }
  };
  const handleBackup = async () => {
    if (historyBusy !== null) return;
    setHistoryBusy("backup");
    try {
      const path = await backupData();
      if (path === null) toast.message(t("已取消")); else toast.success(t("备份已保存到 {path}", { path }));
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("备份数据失败"), error: toErrorMessage(error) })); }
    finally { setHistoryBusy(null); }
  };
  const handleRestore = async () => {
    if (historyBusy !== null) return;
    setHistoryBusy("restore"); setRestoreError(null);
    try {
      const path = await restoreBackup();
      if (path === null) { setRestoreOpen(false); toast.message(t("已取消")); return; }
      setRestoreOpen(false);
      toast.success(t("已恢复备份，应用即将重启…"));
    } catch (error) { const message = toErrorMessage(error); setRestoreError(message); toast.error(t("恢复备份失败：{error}", { error: message })); }
    finally { setHistoryBusy(null); }
  };
  const handleEncryptConfirm = async () => {
    if (encryptTarget === null || encrypting) return;
    const target = encryptTarget;
    setEncrypting(true); setEncryptError(null);
    try {
      const saved = await setHistoryEncryption(target);
      queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
      setEncryptTarget(null);
      toast.success(target ? t("历史加密已开启，应用即将重启…") : t("历史加密已关闭，应用即将重启…"));
    } catch (error) { const message = toErrorMessage(error); setEncryptError(message); toast.error(t("切换历史加密失败：{error}", { error: message })); }
    finally { setEncrypting(false); }
  };
  const updatePercent = updateProgress && updateProgress.total > 0 ? (updateProgress.downloaded / updateProgress.total) * 100 : 0;
  const showUpdateProgress = installing || installDone || updateProgress !== null;
  const runtimeRows: ReadonlyArray<[string, string]> = runtime ? [
    [t("丢弃分段"), String(runtime.droppedSegments)],
    [t("重试次数"), String(runtime.retryAttempts)],
    [t("缓存命中"), String(runtime.cacheHits)],
    [t("缓存未命中"), String(runtime.cacheMisses)],
    [t("缓存条目"), String(runtime.cacheEntries)],
    [t("重连次数"), String(runtime.reconnects)],
    [t("麦克风静音"), runtime.micMuted ? t("是") : t("否")],
  ] : [];
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <SubHeading>{t("应用信息")}</SubHeading>
        {infoQuery.isLoading ? <LoadingLine label={t("正在读取应用信息…")} /> : infoQuery.isError ? <RetryError label={t("读取应用信息失败")} error={infoQuery.error} busy={infoQuery.isFetching} onRetry={infoQuery.refetch} /> : info ? (
          <div className="flex flex-col gap-3">
            <dl className="flex flex-col divide-y divide-line text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3"><dt className="text-ink-faint">{t("版本")}</dt><dd className="flex flex-wrap items-center gap-3"><span className="font-mono text-ink">v{info.version}</span><BusyButton variant="outline" size="sm" className="rounded-lg" icon={RefreshCw} busy={checking} onClick={() => void handleCheckUpdate()}>{t("检查更新")}</BusyButton></dd></div>
              <div className="flex flex-col gap-2.5 pt-3"><dt className="text-ink-faint">{t("数据目录")}</dt><dd className="flex flex-col gap-2.5">
                <span className="min-w-0 break-all font-mono text-xs leading-relaxed text-ink">{info.dataDir}</span>
                <div className="flex flex-wrap items-center gap-2"><BusyButton variant="outline" size="sm" className="rounded-lg" icon={FolderOpen} busy={openingDir} onClick={() => void handleOpenDataDir()}>{t("打开数据目录")}</BusyButton><BusyButton variant="outline" size="sm" className="rounded-lg" icon={ScrollText} busy={openingLogs} onClick={() => void handleOpenLogsDir()}>{t("打开日志目录")}</BusyButton></div>
              </dd></div>
            </dl>
            {update ? (
              <div data-testid="update-panel" className="panel-inset flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[13px] font-medium text-ink">{t("发现新版本 v{version}", { version: update.version })}</p>{update.date ? <span className="text-[11px] text-ink-faint">{t("发布日期：{date}", { date: update.date })}</span> : null}</div>
                {update.body ? <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-muted">{update.body}</p> : null}
                <p className="text-[11px] leading-relaxed text-ink-faint">{t("当前版本 v{current} · 更新完成后应用会自动重启。", { current: update.currentVersion })}</p>
                {showUpdateProgress ? <div className="flex flex-col gap-1.5"><Progress value={installDone ? 100 : updatePercent} aria-label={t("更新下载进度")} /><p className="font-mono text-[11px] tabular-nums text-ink-muted">{installDone ? t("更新已安装，应用即将重启…") : updateProgress && updateProgress.total > 0 ? `${formatBytes(updateProgress.downloaded)} / ${formatBytes(updateProgress.total)}` : updateProgress ? t("已下载 {size}", { size: formatBytes(updateProgress.downloaded) }) : t("准备下载…")}</p></div> : null}
                <div><BusyButton variant="outline" size="sm" className="rounded-lg" icon={Download} busy={installing} disabled={installing || installDone} onClick={() => void handleInstallUpdate()}>{t("立即更新")}</BusyButton></div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("诊断与引导")}</SubHeading>
        <ActionCard title={t("导出诊断信息")} description={t("包含运行日志与当前配置，便于排查问题。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={FileText} busy={exporting} onClick={() => void handleExportDiagnostics()}>{t("导出诊断信息")}</BusyButton>} />
        <ActionCard title={t("使用引导")} description={t("再次查看初始配置步骤。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={BookOpen} busy={reopening} onClick={() => void handleReopenOnboarding()}>{t("重新打开使用引导")}</BusyButton>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("历史与隐私")}</SubHeading>
        <SwitchRow id="settings-history-enabled" label={t("保存历史记录")} description={t("关闭后不保存任何会话与字幕（隐私模式），悬浮窗仍会实时显示字幕。")} checked={historySettings?.enabled ?? true} disabled={!historySettings} onCheckedChange={(enabled) => commitHistory({ enabled })} />
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <NumberSliderField label={t("历史保留天数")} value={historySettings?.retentionDays ?? 0} min={0} max={3650} step={1} unit={t("天")} hint={t("0 表示永久保留；超期的会话会在启动与停止会话时清理。")} disabled={!historySettings} onCommit={(retentionDays) => commitHistory({ retentionDays })} />
          <NumberField label={t("最多保留会话数")} value={historySettings?.retentionMaxSessions ?? 0} min={0} max={100000} step={1} unit={t("条")} hint={t("0 表示不限；超出数量时清理最早的会话。")} disabled={!historySettings} onCommit={(retentionMaxSessions) => commitHistory({ retentionMaxSessions })} />
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <SwitchRow id="settings-history-keep-audio" label={t("保留会话音频")} description={t("保存每个会话的 16kHz 单声道音频，便于在历史记录中回放。")} checked={historySettings?.keepAudio ?? false} disabled={!historySettings} onCheckedChange={(keepAudio) => commitHistory({ keepAudio })} />
          <SwitchRow id="settings-history-encrypt" label={t("加密历史数据库")} description={t("使用 SQLCipher 加密本地历史数据库；切换后需要重启应用。")} checked={historySettings?.encrypt ?? false} disabled={!historySettings || encrypting} onCheckedChange={(enabled) => { setEncryptError(null); setEncryptTarget(enabled); }} />
        </div>
        <ActionCard title={t("备份数据")} description={t("把历史数据库、设置与音频打包为 ZIP 备份文件。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Archive} busy={historyBusy === "backup"} disabled={historyBusy !== null} onClick={() => void handleBackup()}>{t("备份数据")}</BusyButton>} />
        <ActionCard title={t("恢复备份")} description={t("从 ZIP 备份恢复历史、设置与音频；恢复后应用会自动重启。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Upload} busy={historyBusy === "restore"} disabled={historyBusy !== null || running} onClick={() => { setRestoreError(null); setRestoreOpen(true); }}>{t("恢复备份")}</BusyButton>} />
        <ActionCard title={t("立即清理")} description={t("按上面的保留天数与会话数限制立即清理历史记录。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Trash2} busy={historyBusy === "prune"} disabled={historyBusy !== null || running} onClick={() => void handlePrune()}>{t("立即清理")}</BusyButton>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex items-center justify-between gap-2">
          <SubHeading>{t("运行状态")}</SubHeading>
          <BusyButton variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" icon={RefreshCw} busy={runtimeQuery.isFetching} onClick={() => void runtimeQuery.refetch()}>{t("刷新")}</BusyButton>
        </div>
        {runtimeQuery.isLoading ? <LoadingLine label={t("正在读取运行时统计…")} /> : runtimeQuery.isError ? <RetryError label={t("读取运行时统计失败")} error={runtimeQuery.error} busy={runtimeQuery.isFetching} onRetry={runtimeQuery.refetch} /> : runtime ? (
          <dl data-testid="runtime-stats" className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {runtimeRows.map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 text-[12.5px]"><dt className="text-ink-faint">{label}</dt><dd className="font-mono tabular-nums text-ink">{value}</dd></div>)}
          </dl>
        ) : null}
        <p className="text-[11px] leading-relaxed text-ink-faint">{t("运行时统计自本次启动累计，重启应用后清零。")}</p>
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("数据")}</SubHeading>
        {statsQuery.isLoading ? <LoadingLine label={t("正在读取数据占用…")} /> : statsQuery.isError ? <RetryError label={t("读取数据占用失败")} error={statsQuery.error} busy={statsQuery.isFetching} onRetry={statsQuery.refetch} /> : stats ? (
          <dl data-testid="data-stats" className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
            {([[t("数据库大小"), formatBytes(stats.dbSizeBytes)], [t("模型占用"), formatBytes(stats.modelSizeBytes)], [t("已下载模型"), stats.modelsDownloaded], [t("会话数量"), stats.sessionCount], [t("字幕段数"), stats.segmentCount]] as const).map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 text-[12.5px]"><dt className="text-ink-faint">{label}</dt><dd className="font-mono tabular-nums text-ink">{value}</dd></div>)}
          </dl>
        ) : null}
        <ActionCard title={t("清空历史记录")} description={running ? t("会话进行中无法清空历史记录，请先停止翻译。") : t("删除全部会话与字幕，设置与模型文件不受影响。")} action={<Button variant="outline" size="sm" className={cn("rounded-lg", !running && "hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive-text")} onClick={() => { setClearError(null); setClearOpen(true); }} disabled={running} title={running ? t("会话进行中无法清空历史记录") : undefined}><Trash2 aria-hidden="true" />{t("清空历史")}</Button>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("危险区")}</SubHeading>
        <ActionCard title={t("恢复默认设置")} description={t("重置全部自定义配置并清除已保存的 API 密钥，此操作无法撤销。")} danger action={<Button variant="outline" size="sm" className="rounded-lg border-destructive/30 text-destructive-text hover:bg-destructive/10" onClick={() => setResetOpen(true)}><RotateCcw aria-hidden="true" />{t("恢复默认设置")}</Button>} />
      </div>
      <ConfirmDialog open={clearOpen} title={t("清空历史记录")} description={t("确定清空全部历史记录吗？所有会话与字幕都会被删除，且无法撤销。")} confirmLabel={t("确认清空")} icon={Trash2} busy={clearing} disabled={running} error={clearError} onCancel={() => setClearOpen(false)} onConfirm={handleConfirmClear} />
      <ConfirmDialog open={restoreOpen} title={t("恢复备份")} description={t("恢复备份会覆盖当前的历史数据库、设置与音频，并自动重启应用。此操作不可撤销。")} confirmLabel={t("确认恢复备份")} icon={Upload} busy={historyBusy === "restore"} disabled={running} error={restoreError} onCancel={() => setRestoreOpen(false)} onConfirm={handleRestore} />
      <ConfirmDialog open={encryptTarget !== null} title={encryptTarget ? t("开启历史加密") : t("关闭历史加密")} description={encryptTarget ? t("将使用 SQLCipher 加密本地历史数据库，迁移完成后应用会自动重启。") : t("将把加密数据库迁移为明文数据库，完成后应用会自动重启。")} confirmLabel={t("确认并重启")} icon={Lock} busy={encrypting} error={encryptError} onCancel={() => setEncryptTarget(null)} onConfirm={handleEncryptConfirm} />
      <ConfirmDialog open={resetOpen} title={t("恢复默认设置")} description={t("确定恢复默认设置吗？所有自定义配置都会重置，包括 API 密钥、模型路径、悬浮窗位置与外观以及快捷键，且无法撤销。")} confirmLabel={t("确认恢复")} icon={RotateCcw} busy={resetting} onCancel={() => setResetOpen(false)} onConfirm={handleConfirmReset} />
    </div>
  );
}
