import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, BookOpen, Download, FileText, FolderOpen, KeyRound, LoaderCircle, Lock, RefreshCw, RotateCcw, ScrollText, ShieldCheck, Trash2, TriangleAlert, Upload, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { checkUpdate, dataStats, exportDiagnostics, installUpdate, openLogsDir, pickDirectory, resetRuntimeStats, runtimeStats, setHistoryEncryption, UPDATE_INFO_QUERY_KEY } from "@/lib/api/app";
import { onUpdateProgress, type UnlistenFn } from "@/lib/api/events";
import { backupData, clearHistory, pruneHistory, restoreBackup } from "@/lib/api/history";
import { appInfo, openDataDir } from "@/lib/api/session";
import { setSyncPassphrase, syncExport, syncImport, syncNow, syncStatus } from "@/lib/api/sync";
import { formatBytes } from "@/lib/format";
import { useI18n, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { HistorySettings, RuntimeStatsSnapshot, SyncConflict, SyncResult, SyncSettings, UpdateInfo, UpdateProgressPayload } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ActionCard, BusyButton, ConfirmDialog, NumberField, NumberSliderField, SettingTextInput, SubHeading, SwitchRow } from "@/components/settings/fields";
import { SETTINGS_QUERY_KEY, usePatchSettings, useResetSettings, useSecretStatus, useSettingsData } from "../useSettings";
export interface AboutDataSectionProps { running: boolean }
const AUTO_SYNC_INTERVAL_OPTIONS = [0, 5, 15, 30, 60] as const;
const AUTO_SYNC_REFETCH_MS = 30_000;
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
const SyncConflictList = ({ conflicts }: { conflicts: SyncConflict[] }) => {
  const { t } = useI18n();
  return (
    <div data-testid="sync-conflicts" className="flex flex-col gap-1.5 border-t border-line pt-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-medium text-ink-muted">{t("合并冲突")}</span>
        <Badge variant="warning">{t("冲突 {count} 个", { count: conflicts.length })}</Badge>
      </div>
      <ul className="flex flex-col gap-1.5">
        {conflicts.map((conflict, index) => (
          <li key={`${conflict.syncId}-${index}`} className="flex flex-col gap-0.5 rounded-lg border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-2.5 py-2 text-[11.5px]">
            <span className="break-words font-medium text-ink">{conflict.title || conflict.syncId}</span>
            <span className="text-ink-faint">{t("本地 {local} 段 / 远端 {remote} 段 / 新增 {merged} 段", { local: conflict.localSegments, remote: conflict.remoteSegments, merged: conflict.mergedSegments })}</span>
          </li>
        ))}
      </ul>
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
function PassphraseDialog({ open, title, description, inputLabel, placeholder, hint, confirmLabel, icon: Icon, busy, error, passphrase, onPassphraseChange, onCancel, onConfirm }: { open: boolean; title: string; description: string; inputLabel: string; placeholder: string; hint: string; confirmLabel: string; icon: LucideIcon; busy: boolean; error?: string | null; passphrase: string; onPassphraseChange: (value: string) => void; onCancel: () => void; onConfirm: () => Promise<void> | void }) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onCancel(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-backup-passphrase">{inputLabel}</Label>
          <Input id="settings-backup-passphrase" type="password" autoComplete="off" spellCheck={false} value={passphrase} disabled={busy} placeholder={placeholder} onChange={(event) => onPassphraseChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void onConfirm(); } }} />
          <p className="text-[11px] leading-relaxed text-ink-faint">{hint}</p>
        </div>
        {error ? <p role="alert" className="break-words text-xs text-destructive-text">{error}</p> : null}
        <DialogFooter><Button variant="outline" size="sm" onClick={onCancel} disabled={busy}>{t("取消")}</Button><Button size="sm" onClick={() => void onConfirm()} disabled={busy} aria-busy={busy}>{busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Icon aria-hidden="true" />}{confirmLabel}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
/** 关于与数据：应用信息、更新、诊断、使用引导、历史与隐私、加密备份、同步、运行状态、数据占用与危险区。 */
export function AboutDataSection({ running }: AboutDataSectionProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient(), patch = usePatchSettings(), resetAll = useResetSettings();
  const settingsQuery = useSettingsData();
  const secretQuery = useSecretStatus();
  const historySettings = settingsQuery.data?.history;
  const syncSettings = settingsQuery.data?.sync;
  const generalSettings = settingsQuery.data?.general;
  const keyringAvailable = secretQuery.data?.keyringAvailable ?? true;
  const privacyMode = historySettings?.enabled === false;
  const [openingDir, runOpenDir] = useAction("打开数据目录失败", t), [openingLogs, runOpenLogs] = useAction("打开日志目录失败", t);
  const [reopening, runReopen] = useAction(undefined, t), [checking, runCheck] = useAction("检查更新失败", t), [exporting, runExport] = useAction("导出诊断信息失败", t);
  const [update, setUpdate] = useState<UpdateInfo | null>(() => queryClient.getQueryData<UpdateInfo | null>(UPDATE_INFO_QUERY_KEY) ?? null);
  const [installing, setInstalling] = useState(false), [installDone, setInstallDone] = useState(false), [updateProgress, setUpdateProgress] = useState<UpdateProgressPayload | null>(null);
  const [clearOpen, setClearOpen] = useState(false), [clearing, setClearing] = useState(false), [clearError, setClearError] = useState<string | null>(null);
  const [resetOpen, setResetOpen] = useState(false), [resetting, setResetting] = useState(false);
  const [historyBusy, setHistoryBusy] = useState<null | "prune" | "backup" | "restore">(null);
  const [backupOpen, setBackupOpen] = useState(false), [backupPassphrase, setBackupPassphrase] = useState("");
  const [restoreOpen, setRestoreOpen] = useState(false), [restorePassphrase, setRestorePassphrase] = useState(""), [restoreError, setRestoreError] = useState<string | null>(null);
  const [encryptTarget, setEncryptTarget] = useState<boolean | null>(null), [encrypting, setEncrypting] = useState(false), [encryptError, setEncryptError] = useState<string | null>(null);
  const [resettingRuntime, setResettingRuntime] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);
  const [syncPassphrase, setSyncPassphraseInput] = useState("");
  const [syncBusy, setSyncBusy] = useState<null | "now" | "export" | "import">(null), [syncError, setSyncError] = useState<string | null>(null), [syncResult, setSyncResult] = useState<SyncResult | null>(null);
  const autoSyncActive = (syncSettings?.enabled ?? false) && (syncSettings?.autoSyncIntervalMin ?? 0) > 0;
  const syncStatusQuery = useQuery({ queryKey: ["sync-status"], queryFn: syncStatus, refetchInterval: autoSyncActive ? AUTO_SYNC_REFETCH_MS : false });
  const infoQuery = useQuery({ queryKey: ["app-info"], queryFn: appInfo, staleTime: Infinity });
  const statsQuery = useQuery({ queryKey: ["data-stats"], queryFn: dataStats });
  const runtimeQuery = useQuery<RuntimeStatsSnapshot>({ queryKey: ["runtime-stats"], queryFn: runtimeStats });
  const info = infoQuery.data, stats = statsQuery.data, runtime = runtimeQuery.data;
  const displayedSyncResult = syncResult ?? syncStatusQuery.data ?? null;
  const appendConflicts = (message: string, result: SyncResult) => {
    const conflicts = result.conflicts?.length ?? 0;
    return conflicts > 0 ? `${message}，${t("冲突 {count} 个", { count: conflicts })}` : message;
  };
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
      for (const queryKey of [["sessions"], ["history-search"], ["session-segments"], ["data-stats"], ["usage-stats"], ["usage-report"]]) void queryClient.invalidateQueries({ queryKey });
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
      for (const queryKey of [["sessions"], ["history-search"], ["session-segments"], ["data-stats"], ["usage-stats"], ["usage-report"]]) void queryClient.invalidateQueries({ queryKey });
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("清理历史失败"), error: toErrorMessage(error) })); }
    finally { setHistoryBusy(null); }
  };
  const handleBackup = async () => {
    if (historyBusy !== null) return;
    const passphrase = backupPassphrase.trim();
    setHistoryBusy("backup");
    try {
      const path = await backupData(passphrase === "" ? undefined : passphrase);
      if (path === null) { toast.message(t("已取消")); return; }
      setBackupOpen(false); setBackupPassphrase("");
      toast.success(t("备份已保存到 {path}", { path }));
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("备份数据失败"), error: toErrorMessage(error) })); }
    finally { setHistoryBusy(null); }
  };
  const handleRestore = async () => {
    if (historyBusy !== null) return;
    const passphrase = restorePassphrase.trim();
    setHistoryBusy("restore"); setRestoreError(null);
    try {
      const path = await restoreBackup(passphrase === "" ? undefined : passphrase);
      if (path === null) { setRestoreOpen(false); setRestorePassphrase(""); toast.message(t("已取消")); return; }
      setRestoreOpen(false); setRestorePassphrase("");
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
  const handleResetRuntime = async () => {
    if (resettingRuntime) return;
    setResettingRuntime(true);
    try {
      const snapshot = await resetRuntimeStats();
      queryClient.setQueryData(["runtime-stats"], snapshot);
      toast.success(t("运行时统计已清零"));
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("清零运行时统计失败"), error: toErrorMessage(error) })); }
    finally { setResettingRuntime(false); }
  };
  const handlePickSyncDir = async () => {
    if (pickingDir) return;
    setPickingDir(true);
    try {
      const dir = await pickDirectory();
      if (dir === null) return;
      const saved = await patch({ sync: { dir } });
      if (saved) toast.success(t("已设置同步目录"));
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t("选择同步目录失败"), error: toErrorMessage(error) })); }
    finally { setPickingDir(false); }
  };
  const commitSync = (next: Partial<SyncSettings>) => void patch({ sync: next });
  const handleSyncEnabled = (enabled: boolean) => {
    if (enabled && (syncSettings?.dir ?? "").trim() === "") { toast.error(t("开启同步前请先选择同步目录")); return; }
    commitSync({ enabled });
  };
  const refreshAfterSync = () => {
    for (const queryKey of [["sessions"], ["history-search"], ["session-segments"], ["data-stats"], ["usage-stats"], ["usage-report"], ["runtime-stats"]]) void queryClient.invalidateQueries({ queryKey });
  };
  const handleSyncNow = async () => {
    if (syncBusy !== null) return;
    if ((syncSettings?.dir ?? "").trim() === "") { setSyncError(t("请先设置同步目录")); return; }
    const passphrase = syncPassphrase.trim();
    setSyncBusy("now"); setSyncError(null);
    try {
      if (passphrase !== "") await setSyncPassphrase(passphrase);
      const result = await syncNow();
      setSyncResult(result);
      toast.success(appendConflicts(t("同步完成：导入 {imported} 个会话（跳过 {skipped}），导出 {exported} 个会话，合并 {merged} 段", { imported: result.importedSessions, skipped: result.skippedSessions, exported: result.exportedSessions, merged: result.mergedSegments ?? 0 }), result));
      refreshAfterSync();
    } catch (error) { const message = toErrorMessage(error); setSyncError(message); toast.error(t("{prefix}：{error}", { prefix: t("立即同步失败"), error: message })); }
    finally { setSyncBusy(null); }
  };
  const handleSyncExport = async () => {
    if (syncBusy !== null) return;
    const passphrase = syncPassphrase.trim();
    if (passphrase === "") { setSyncError(t("导出加密包前请输入同步口令")); return; }
    setSyncBusy("export"); setSyncError(null);
    try {
      const result = await syncExport(passphrase);
      if (result === null) { toast.message(t("已取消")); return; }
      setSyncResult(result);
      toast.success(appendConflicts(t("加密包已导出：{path}", { path: result.path }), result));
    } catch (error) { const message = toErrorMessage(error); setSyncError(message); toast.error(t("{prefix}：{error}", { prefix: t("导出加密包失败"), error: message })); }
    finally { setSyncBusy(null); }
  };
  const handleSyncImport = async () => {
    if (syncBusy !== null) return;
    const passphrase = syncPassphrase.trim();
    if (passphrase === "") { setSyncError(t("导入加密包前请输入同步口令")); return; }
    setSyncBusy("import"); setSyncError(null);
    try {
      const result = await syncImport(passphrase);
      if (result === null) { toast.message(t("已取消")); return; }
      setSyncResult(result);
      toast.success(appendConflicts(t("已导入 {imported} 个会话（跳过 {skipped}）", { imported: result.importedSessions, skipped: result.skippedSessions }), result));
      refreshAfterSync();
    } catch (error) { const message = toErrorMessage(error); setSyncError(message); toast.error(t("{prefix}：{error}", { prefix: t("导入加密包失败"), error: message })); }
    finally { setSyncBusy(null); }
  };
  const updatePercent = updateProgress && updateProgress.total > 0 ? (updateProgress.downloaded / updateProgress.total) * 100 : 0;
  const showUpdateProgress = installing || installDone || updateProgress !== null;
  const runtimeRows: ReadonlyArray<[string, string]> = runtime ? [
    [t("丢弃分段"), String(runtime.droppedSegments)],
    [t("重试次数"), String(runtime.retryAttempts)],
    [t("回退次数"), String(runtime.fallbacks ?? 0)],
    [t("服务商失败"), String(runtime.providerFailures ?? 0)],
    [t("最近服务商"), runtime.lastProvider ?? "—"],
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
        <SwitchRow id="settings-diagnostics-include-content" label={t("诊断信息包含字幕内容")} description={t("导出诊断信息时附带最近会话的字幕原文与译文；默认不包含以保护隐私。")} checked={generalSettings?.diagnosticsIncludeContent ?? false} disabled={!generalSettings} onCheckedChange={(diagnosticsIncludeContent) => void patch({ general: { diagnosticsIncludeContent } })} />
        <ActionCard title={t("使用引导")} description={t("再次查看初始配置步骤。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={BookOpen} busy={reopening} onClick={() => void handleReopenOnboarding()}>{t("重新打开使用引导")}</BusyButton>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("历史与隐私")}</SubHeading>
        {privacyMode ? <div role="status" data-testid="privacy-mode-badge" className="flex items-start gap-2.5 rounded-xl border border-warning/25 bg-warning/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-warning-text"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><p>{t("隐私模式：不保存历史记录、字幕、音频与用量统计，悬浮窗仍会实时显示字幕。")}</p></div> : null}
        {!keyringAvailable ? <p role="alert" data-testid="keyring-warning" className="flex items-start gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-3.5 py-2.5 text-xs leading-relaxed text-destructive-text"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("系统凭据库不可用：无法保存 API 密钥，也无法开启历史数据库加密。")}</p> : null}
        <SwitchRow id="settings-history-enabled" label={t("保存历史记录")} description={t("关闭后不保存任何会话与字幕（隐私模式），悬浮窗仍会实时显示字幕。")} checked={historySettings?.enabled ?? true} disabled={!historySettings} onCheckedChange={(enabled) => commitHistory({ enabled })} />
        <SwitchRow id="settings-auto-summary" label={t("会话结束后自动生成摘要")} description={t("结束会话时调用已配置的 LLM 生成摘要、要点与关键词；需要先在翻译服务中配置 LLM。")} checked={generalSettings?.autoSummary ?? false} disabled={!generalSettings} onCheckedChange={(autoSummary) => void patch({ general: { autoSummary } })} />
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <NumberSliderField label={t("历史保留天数")} value={historySettings?.retentionDays ?? 0} min={0} max={3650} step={1} unit={t("天")} hint={t("0 表示永久保留；超期的会话会在启动与停止会话时清理。")} disabled={!historySettings} onCommit={(retentionDays) => commitHistory({ retentionDays })} />
          <NumberField label={t("最多保留会话数")} value={historySettings?.retentionMaxSessions ?? 0} min={0} max={100000} step={1} unit={t("条")} hint={t("0 表示不限；超出数量时清理最早的会话。")} disabled={!historySettings} onCommit={(retentionMaxSessions) => commitHistory({ retentionMaxSessions })} />
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <SwitchRow id="settings-history-keep-audio" label={t("保留会话音频")} description={t("保存每个会话的 16kHz 单声道音频，便于在历史记录中回放。")} checked={historySettings?.keepAudio ?? false} disabled={!historySettings} onCheckedChange={(keepAudio) => commitHistory({ keepAudio })} />
          <SwitchRow id="settings-history-encrypt" label={t("加密历史数据库")} description={!keyringAvailable ? t("系统凭据库不可用，无法开启加密。") : t("使用 SQLCipher 加密本地历史数据库；切换后需要重启应用。")} checked={historySettings?.encrypt ?? false} disabled={!historySettings || encrypting || !keyringAvailable} onCheckedChange={(enabled) => { setEncryptError(null); setEncryptTarget(enabled); }} />
        </div>
        <ActionCard title={t("备份数据")} description={t("把历史数据库、设置与音频打包为 ZIP 备份文件；可设置口令加密备份包。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Archive} busy={historyBusy === "backup"} disabled={historyBusy !== null} onClick={() => { setBackupPassphrase(""); setBackupOpen(true); }}>{t("备份数据")}</BusyButton>} />
        <ActionCard title={t("恢复备份")} description={t("从 ZIP 备份恢复历史、设置与音频（支持加密备份）；恢复后应用会自动重启。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Upload} busy={historyBusy === "restore"} disabled={historyBusy !== null || running} onClick={() => { setRestoreError(null); setRestorePassphrase(""); setRestoreOpen(true); }}>{t("恢复备份")}</BusyButton>} />
        <ActionCard title={t("立即清理")} description={t("按上面的保留天数与会话数限制立即清理历史记录。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Trash2} busy={historyBusy === "prune"} disabled={historyBusy !== null || running} onClick={() => void handlePrune()}>{t("立即清理")}</BusyButton>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("多设备同步")}</SubHeading>
        <p className="text-[11px] leading-relaxed text-ink-faint">{t("把历史会话、字幕、标签、书签与声纹加密打包到同步目录；同一 sync_id 的会话不会重复导入。")}</p>
        <SwitchRow id="settings-sync-enabled" label={t("启用同步")} description={t("开启后可在启动或手动触发时同步到指定目录；需要先选择同步目录。")} checked={syncSettings?.enabled ?? false} disabled={!syncSettings} onCheckedChange={handleSyncEnabled} />
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-sync-dir">{t("同步目录")}</Label>
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <SettingTextInput id="settings-sync-dir" value={syncSettings?.dir ?? ""} placeholder={t("选择或输入同步目录路径")} disabled={!syncSettings} onCommit={(dir) => patch({ sync: { dir } })} />
            </div>
            <BusyButton variant="outline" icon={FolderOpen} busy={pickingDir} disabled={!syncSettings} onClick={() => void handlePickSyncDir()}>{t("选择目录")}</BusyButton>
          </div>
          <p className="text-[11px] leading-relaxed text-ink-faint">{t("建议选择网盘同步文件夹或局域网共享目录。")}</p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-sync-auto-interval">{t("自动同步间隔")}</Label>
          <Select value={String(syncSettings?.autoSyncIntervalMin ?? 0)} disabled={!syncSettings} onValueChange={(next) => commitSync({ autoSyncIntervalMin: Number(next) })}>
            <SelectTrigger id="settings-sync-auto-interval" className="sm:w-52" aria-label={t("自动同步间隔")}><SelectValue /></SelectTrigger>
            <SelectContent>
              {AUTO_SYNC_INTERVAL_OPTIONS.map((minutes) => <SelectItem key={minutes} value={String(minutes)}>{minutes === 0 ? t("关闭自动同步") : t("{minutes} 分钟", { minutes })}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-[11px] leading-relaxed text-ink-faint">{t("开启同步并保存口令后，应用会按间隔自动合并同步目录中的加密包；关闭为 0。")}</p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-sync-passphrase">{t("同步口令")}</Label>
          <Input id="settings-sync-passphrase" type="password" autoComplete="off" spellCheck={false} value={syncPassphrase} disabled={syncBusy !== null} placeholder={t("输入同步口令")} onChange={(event) => { setSyncPassphraseInput(event.target.value); if (syncError) setSyncError(null); }} />
          <p className="text-[11px] leading-relaxed text-ink-faint">{t("用于加密同步包；导出/导入成功后口令会保存到系统凭据库，供「立即同步」使用。")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BusyButton variant="outline" icon={RefreshCw} busy={syncBusy === "now"} disabled={syncBusy !== null || !syncSettings} onClick={() => void handleSyncNow()}>{t("立即同步")}</BusyButton>
          <BusyButton variant="outline" icon={Upload} busy={syncBusy === "export"} disabled={syncBusy !== null} onClick={() => void handleSyncExport()}>{t("导出加密包")}</BusyButton>
          <BusyButton variant="outline" icon={Download} busy={syncBusy === "import"} disabled={syncBusy !== null} onClick={() => void handleSyncImport()}>{t("导入加密包")}</BusyButton>
        </div>
        {syncError ? <p role="alert" className="break-words text-xs text-destructive-text">{syncError}</p> : null}
        {displayedSyncResult ? (
          <div data-testid="sync-result" className="panel-inset flex flex-col gap-2 p-3.5">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-success-text"><KeyRound className="h-3.5 w-3.5" aria-hidden="true" />{t("上次同步结果")}</p>
            <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              {([[t("导入会话"), displayedSyncResult.importedSessions], [t("跳过会话"), displayedSyncResult.skippedSessions], [t("导入字幕段"), displayedSyncResult.importedSegments], [t("导出会话"), displayedSyncResult.exportedSessions], [t("合并字幕段"), displayedSyncResult.mergedSegments ?? 0]] as const).map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 text-[12px]"><dt className="text-ink-faint">{label}</dt><dd className="font-mono tabular-nums text-ink">{value}</dd></div>)}
            </dl>
            {displayedSyncResult.path ? <p className="break-all font-mono text-[11px] leading-relaxed text-ink-faint">{displayedSyncResult.path}</p> : null}
            {displayedSyncResult.conflicts && displayedSyncResult.conflicts.length > 0 ? <SyncConflictList conflicts={displayedSyncResult.conflicts} /> : null}
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SubHeading>{t("运行状态")}</SubHeading>
          <div className="flex items-center gap-1">
            <BusyButton variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" icon={RotateCcw} busy={resettingRuntime} disabled={!runtime || resettingRuntime} onClick={() => void handleResetRuntime()}>{t("清零统计")}</BusyButton>
            <BusyButton variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" icon={RefreshCw} busy={runtimeQuery.isFetching} onClick={() => void runtimeQuery.refetch()}>{t("刷新")}</BusyButton>
          </div>
        </div>
        {runtimeQuery.isLoading ? <LoadingLine label={t("正在读取运行时统计…")} /> : runtimeQuery.isError ? <RetryError label={t("读取运行时统计失败")} error={runtimeQuery.error} busy={runtimeQuery.isFetching} onRetry={runtimeQuery.refetch} /> : runtime ? (
          <dl data-testid="runtime-stats" className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {runtimeRows.map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 text-[12.5px]"><dt className="text-ink-faint">{label}</dt><dd className="font-mono tabular-nums text-ink">{value}</dd></div>)}
          </dl>
        ) : null}
        <p className="text-[11px] leading-relaxed text-ink-faint">{t("运行时统计自本次启动累计；清零会同时重置已持久化的计数，重启应用后不会恢复。")}</p>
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
      <PassphraseDialog open={backupOpen} title={t("备份数据")} description={t("把历史数据库、设置与音频打包为 ZIP 备份文件。")} inputLabel={t("备份口令（可选）")} placeholder={t("留空则导出未加密备份")} hint={t("填写口令后整个备份包会使用 Argon2 + AES-GCM 加密，恢复时需要输入相同口令。")} confirmLabel={t("开始备份")} icon={Archive} busy={historyBusy === "backup"} passphrase={backupPassphrase} onPassphraseChange={setBackupPassphrase} onCancel={() => { if (historyBusy !== "backup") setBackupOpen(false); }} onConfirm={handleBackup} />
      <PassphraseDialog open={restoreOpen} title={t("恢复备份")} description={t("恢复备份会覆盖当前的历史数据库、设置与音频，并自动重启应用。此操作不可撤销。")} inputLabel={t("备份口令（如已加密）")} placeholder={t("未加密备份可留空")} hint={t("如果备份时设置了口令，请输入相同口令；未加密的备份直接留空。")} confirmLabel={t("确认恢复备份")} icon={Upload} busy={historyBusy === "restore"} error={restoreError} passphrase={restorePassphrase} onPassphraseChange={(value) => { setRestorePassphrase(value); if (restoreError) setRestoreError(null); }} onCancel={() => { if (historyBusy !== "restore") setRestoreOpen(false); }} onConfirm={handleRestore} />
      <ConfirmDialog open={encryptTarget !== null} title={encryptTarget ? t("开启历史加密") : t("关闭历史加密")} description={encryptTarget ? t("将使用 SQLCipher 加密本地历史数据库，迁移完成后应用会自动重启。") : t("将把加密数据库迁移为明文数据库，完成后应用会自动重启。")} confirmLabel={t("确认并重启")} icon={Lock} busy={encrypting} error={encryptError} onCancel={() => setEncryptTarget(null)} onConfirm={handleEncryptConfirm} />
      <ConfirmDialog open={resetOpen} title={t("恢复默认设置")} description={t("确定恢复默认设置吗？所有自定义配置都会重置，包括 API 密钥、模型路径、悬浮窗位置与外观以及快捷键，且无法撤销。")} confirmLabel={t("确认恢复")} icon={RotateCcw} busy={resetting} onCancel={() => setResetOpen(false)} onConfirm={handleConfirmReset} />
    </div>
  );
}
