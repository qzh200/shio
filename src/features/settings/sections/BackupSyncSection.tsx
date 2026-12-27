import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Download, FolderOpen, KeyRound, LoaderCircle, RefreshCw, TriangleAlert, Upload, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { pickDirectory } from "@/lib/api/app";
import { backupData, restoreBackup } from "@/lib/api/history";
import { setSyncPassphrase, syncExport, syncImport, syncNow, syncStatus } from "@/lib/api/sync";
import { useI18n } from "@/lib/i18n";
import type { Settings, SyncConflict, SyncResult, SyncSettings } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ActionCard, BusyButton, SettingTextInput, SubHeading, SwitchRow } from "@/components/settings/fields";
import { usePatchSettings } from "../useSettings";
export interface BackupSyncSectionProps { settings: Settings; running: boolean }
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
function PassphraseDialog({ id, open, title, description, inputLabel, placeholder, hint, confirmLabel, icon: Icon, busy, error, passphrase, onPassphraseChange, onCancel, onConfirm }: { id: string; open: boolean; title: string; description: string; inputLabel: string; placeholder: string; hint: string; confirmLabel: string; icon: LucideIcon; busy: boolean; error?: string | null; passphrase: string; onPassphraseChange: (value: string) => void; onCancel: () => void; onConfirm: () => Promise<void> | void }) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onCancel(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor={id}>{inputLabel}</Label>
          <Input id={id} type="password" autoComplete="off" spellCheck={false} value={passphrase} disabled={busy} placeholder={placeholder} onChange={(event) => onPassphraseChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void onConfirm(); } }} />
          <p className="text-[11px] leading-relaxed text-ink-faint">{hint}</p>
        </div>
        {error ? <p role="alert" className="break-words text-xs text-destructive-text">{error}</p> : null}
        <DialogFooter><Button variant="outline" size="sm" onClick={onCancel} disabled={busy}>{t("取消")}</Button><Button size="sm" onClick={() => void onConfirm()} disabled={busy} aria-busy={busy}>{busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Icon aria-hidden="true" />}{confirmLabel}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
/** 备份与同步：加密备份与恢复、多设备同步、同步状态与冲突。 */
export function BackupSyncSection({ settings, running }: BackupSyncSectionProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient(), patch = usePatchSettings();
  const historySettings = settings.history;
  const syncSettings = settings.sync;
  const privacyMode = historySettings.enabled === false;
  const [historyBusy, setHistoryBusy] = useState<null | "backup" | "restore">(null);
  const [backupOpen, setBackupOpen] = useState(false), [backupPassphrase, setBackupPassphrase] = useState(""), [backupError, setBackupError] = useState<string | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false), [restorePassphrase, setRestorePassphrase] = useState(""), [restoreError, setRestoreError] = useState<string | null>(null);
  const [pickingDir, setPickingDir] = useState(false);
  const [syncPassphrase, setSyncPassphraseInput] = useState("");
  const [syncBusy, setSyncBusy] = useState<null | "now" | "export" | "import">(null), [syncError, setSyncError] = useState<string | null>(null), [syncResult, setSyncResult] = useState<SyncResult | null>(null);
  const syncEnabled = syncSettings.enabled;
  const autoSyncActive = syncEnabled && syncSettings.autoSyncIntervalMin > 0;
  const syncStatusQuery = useQuery({ queryKey: ["sync-status"], queryFn: syncStatus, refetchInterval: autoSyncActive ? AUTO_SYNC_REFETCH_MS : false });
  const displayedSyncResult = syncResult ?? syncStatusQuery.data ?? null;
  const appendConflicts = (message: string, result: SyncResult) => {
    const conflicts = result.conflicts?.length ?? 0;
    return conflicts > 0 ? `${message}，${t("冲突 {count} 个", { count: conflicts })}` : message;
  };
  const commitSync = (next: Partial<SyncSettings>) => void patch({ sync: next });
  const handleBackup = async () => {
    if (historyBusy !== null) return;
    const passphrase = backupPassphrase.trim();
    setHistoryBusy("backup"); setBackupError(null);
    try {
      const path = await backupData(passphrase === "" ? undefined : passphrase);
      if (path === null) { toast.message(t("已取消")); return; }
      setBackupOpen(false); setBackupPassphrase("");
      toast.success(t("备份已保存到 {path}", { path }));
    } catch (error) {
      const message = toErrorMessage(error);
      setBackupError(message);
      toast.error(t("{prefix}：{error}", { prefix: t("备份数据失败"), error: message }));
    } finally { setHistoryBusy(null); }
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
    } catch (error) {
      const message = toErrorMessage(error);
      setRestoreError(message);
      toast.error(t("恢复备份失败：{error}", { error: message }));
    } finally { setHistoryBusy(null); }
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
  const handleSyncEnabled = (enabled: boolean) => {
    if (enabled && syncSettings.dir.trim() === "") { toast.error(t("开启同步前请先选择同步目录")); return; }
    commitSync({ enabled });
  };
  const refreshAfterSync = () => {
    for (const queryKey of [["sessions"], ["history-search"], ["session-segments"], ["data-stats"], ["usage-stats"], ["usage-report"], ["runtime-stats"]]) void queryClient.invalidateQueries({ queryKey });
  };
  const handleSyncNow = async () => {
    if (syncBusy !== null) return;
    if (syncSettings.dir.trim() === "") { setSyncError(t("请先设置同步目录")); return; }
    const passphrase = syncPassphrase.trim();
    setSyncBusy("now"); setSyncError(null);
    try {
      if (passphrase !== "") await setSyncPassphrase(passphrase);
      const result = await syncNow();
      setSyncResult(result);
      setSyncPassphraseInput("");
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
      setSyncPassphraseInput("");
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
      setSyncPassphraseInput("");
      toast.success(appendConflicts(t("已导入 {imported} 个会话（跳过 {skipped}）", { imported: result.importedSessions, skipped: result.skippedSessions }), result));
      refreshAfterSync();
    } catch (error) { const message = toErrorMessage(error); setSyncError(message); toast.error(t("{prefix}：{error}", { prefix: t("导入加密包失败"), error: message })); }
    finally { setSyncBusy(null); }
  };
  const syncControlsDisabled = !syncEnabled || syncBusy !== null;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <SubHeading>{t("备份与恢复")}</SubHeading>
        <ActionCard title={t("备份数据")} description={privacyMode ? t("隐私模式下无法备份历史数据，请先开启「保存历史记录」。") : t("把历史数据库、设置与音频打包为 ZIP 备份文件；可设置口令加密备份包。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Archive} busy={historyBusy === "backup"} disabled={privacyMode || historyBusy !== null} onClick={() => { setBackupError(null); setBackupPassphrase(""); setBackupOpen(true); }}>{t("立即备份")}</BusyButton>} />
        <ActionCard title={t("恢复备份")} description={t("从 ZIP 备份恢复历史、设置与音频（支持加密备份）；恢复后应用会自动重启。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Upload} busy={historyBusy === "restore"} disabled={historyBusy !== null || running} onClick={() => { setRestoreError(null); setRestorePassphrase(""); setRestoreOpen(true); }}>{t("选择备份文件…")}</BusyButton>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("多设备同步")}</SubHeading>
        <p className="text-[11px] leading-relaxed text-ink-faint">{t("把历史会话、字幕、标签、书签与声纹加密打包到同步目录；同一 sync_id 的会话不会重复导入。")}</p>
        <SwitchRow id="settings-sync-enabled" label={t("启用同步")} description={t("开启后可在启动或手动触发时同步到指定目录；需要先选择同步目录。")} checked={syncEnabled} onCheckedChange={handleSyncEnabled} />
        {!syncEnabled ? <p className="text-[11px] leading-relaxed text-ink-faint">{t("请先启用多设备同步，再设置自动同步间隔、同步口令与同步操作。")}</p> : null}
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-sync-dir">{t("同步目录")}</Label>
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <SettingTextInput id="settings-sync-dir" value={syncSettings.dir} placeholder={t("选择或输入同步目录路径")} onCommit={(dir) => patch({ sync: { dir } })} />
            </div>
            <BusyButton variant="outline" icon={FolderOpen} busy={pickingDir} onClick={() => void handlePickSyncDir()}>{t("选择目录")}</BusyButton>
          </div>
          <p className="text-[11px] leading-relaxed text-ink-faint">{t("建议选择网盘同步文件夹或局域网共享目录。")}</p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-sync-auto-interval">{t("自动同步间隔")}</Label>
          <Select value={String(syncSettings.autoSyncIntervalMin)} disabled={!syncEnabled} onValueChange={(next) => commitSync({ autoSyncIntervalMin: Number(next) })}>
            <SelectTrigger id="settings-sync-auto-interval" className="sm:w-52" aria-label={t("自动同步间隔")}><SelectValue /></SelectTrigger>
            <SelectContent>
              {AUTO_SYNC_INTERVAL_OPTIONS.map((minutes) => <SelectItem key={minutes} value={String(minutes)}>{minutes === 0 ? t("关闭自动同步") : t("{minutes} 分钟", { minutes })}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-[11px] leading-relaxed text-ink-faint">{t("开启同步并保存口令后，应用会按间隔自动合并同步目录中的加密包；关闭为 0。")}</p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="settings-sync-passphrase">{t("同步口令")}</Label>
          <Input id="settings-sync-passphrase" type="password" autoComplete="off" spellCheck={false} value={syncPassphrase} disabled={syncControlsDisabled} placeholder={t("输入同步口令")} onChange={(event) => { setSyncPassphraseInput(event.target.value); if (syncError) setSyncError(null); }} />
          <p className="text-[11px] leading-relaxed text-ink-faint">{t("用于加密同步包；导出/导入成功后口令会保存到系统凭据库，供「立即同步」使用。")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BusyButton variant="outline" icon={RefreshCw} busy={syncBusy === "now"} disabled={syncControlsDisabled} onClick={() => void handleSyncNow()}>{t("立即同步")}</BusyButton>
          <BusyButton variant="outline" icon={Upload} busy={syncBusy === "export"} disabled={syncControlsDisabled} onClick={() => void handleSyncExport()}>{t("导出加密包")}</BusyButton>
          <BusyButton variant="outline" icon={Download} busy={syncBusy === "import"} disabled={syncControlsDisabled} onClick={() => void handleSyncImport()}>{t("导入加密包")}</BusyButton>
        </div>
        {syncError ? <p role="alert" className="break-words text-xs text-destructive-text">{syncError}</p> : null}
        {syncStatusQuery.isLoading ? <LoadingLine label={t("正在读取同步状态…")} /> : syncStatusQuery.isError ? <RetryError label={t("读取同步状态失败")} error={syncStatusQuery.error} busy={syncStatusQuery.isFetching} onRetry={syncStatusQuery.refetch} /> : displayedSyncResult ? (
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
      <PassphraseDialog id="settings-backup-passphrase" open={backupOpen} title={t("备份数据")} description={t("把历史数据库、设置与音频打包为 ZIP 备份文件。")} inputLabel={t("备份口令（可选）")} placeholder={t("留空则导出未加密备份")} hint={t("填写口令后整个备份包会使用 Argon2 + AES-GCM 加密，恢复时需要输入相同口令。")} confirmLabel={t("开始备份")} icon={Archive} busy={historyBusy === "backup"} error={backupError} passphrase={backupPassphrase} onPassphraseChange={(value) => { setBackupPassphrase(value); if (backupError) setBackupError(null); }} onCancel={() => { if (historyBusy !== "backup") setBackupOpen(false); }} onConfirm={handleBackup} />
      <PassphraseDialog id="settings-restore-passphrase" open={restoreOpen} title={t("恢复备份")} description={t("恢复备份会覆盖当前的历史数据库、设置与音频，并自动重启应用。此操作不可撤销。")} inputLabel={t("备份口令（如已加密）")} placeholder={t("未加密备份可留空")} hint={t("如果备份时设置了口令，请输入相同口令；未加密的备份直接留空。")} confirmLabel={t("确认恢复备份")} icon={Upload} busy={historyBusy === "restore"} error={restoreError} passphrase={restorePassphrase} onPassphraseChange={(value) => { setRestorePassphrase(value); if (restoreError) setRestoreError(null); }} onCancel={() => { if (historyBusy !== "restore") setRestoreOpen(false); }} onConfirm={handleRestore} />
    </div>
  );
}
