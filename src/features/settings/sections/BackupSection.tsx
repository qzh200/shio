import { useState } from "react";
import { Archive, LoaderCircle, Upload, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { backupData, restoreBackup } from "@/lib/api/history";
import { useI18n } from "@/lib/i18n";
import type { Settings } from "@/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ActionCard, BusyButton, SubHeading } from "@/components/settings/fields";
import { useRequest } from "../helpers";
export interface BackupSectionProps { settings: Settings; running: boolean }
function PassphraseDialog({ id, open, title, description, inputLabel, placeholder, hint, confirmLabel, icon: Icon, busy, error, passphrase, onPassphraseChange, onCancel, onConfirm }: { id: string; open: boolean; title: string; description: string; inputLabel: string; placeholder: string; hint: string; confirmLabel: string; icon: LucideIcon; busy: boolean; error?: string | null; passphrase: string; onPassphraseChange: (value: string) => void; onCancel: () => void; onConfirm: () => Promise<void> | void }) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onCancel(); }}>
      <DialogContent><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader><div className="flex flex-col gap-2"><Label htmlFor={id}>{inputLabel}</Label><Input id={id} type="password" autoComplete="off" spellCheck={false} value={passphrase} disabled={busy} placeholder={placeholder} onChange={(event) => onPassphraseChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void onConfirm(); } }} /><p className="text-[11px] leading-relaxed text-ink-faint">{hint}</p></div>{error ? <p role="alert" className="break-words text-xs text-destructive-text">{error}</p> : null}<DialogFooter><Button variant="outline" size="sm" onClick={onCancel} disabled={busy}>{t("取消")}</Button><Button size="sm" onClick={() => void onConfirm()} disabled={busy} aria-busy={busy}>{busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Icon aria-hidden="true" />}{confirmLabel}</Button></DialogFooter></DialogContent>
    </Dialog>
  );
}
/** 备份与恢复：把历史、设置与音频打包为可选口令加密的 ZIP 备份，或从 ZIP 备份恢复。 */
export function BackupSection({ settings, running }: BackupSectionProps) {
  const { t } = useI18n();
  const historySettings = settings.history, privacyMode = historySettings.enabled === false;
  const backupReq = useRequest(), restoreReq = useRequest();
  const [backupOpen, setBackupOpen] = useState(false), [backupPassphrase, setBackupPassphrase] = useState(""), [restoreOpen, setRestoreOpen] = useState(false), [restorePassphrase, setRestorePassphrase] = useState("");
  const historyBusy = backupReq.busy ? "backup" : restoreReq.busy ? "restore" : null;
  const handleBackup = () => {
    if (historyBusy !== null) return; const passphrase = backupPassphrase.trim();
    void backupReq.run(async () => { const path = await backupData(passphrase === "" ? undefined : passphrase); if (path === null) { toast.message(t("已取消")); return; } setBackupOpen(false); setBackupPassphrase(""); toast.success(t("备份已保存到 {path}", { path })); }, { prefix: "备份数据失败", rawError: true });
  };
  const handleRestore = () => {
    if (historyBusy !== null) return; const passphrase = restorePassphrase.trim();
    void restoreReq.run(async () => { const path = await restoreBackup(passphrase === "" ? undefined : passphrase); if (path === null) { setRestoreOpen(false); setRestorePassphrase(""); toast.message(t("已取消")); return; } setRestoreOpen(false); setRestorePassphrase(""); toast.success(t("已恢复备份，应用即将重启…")); }, { fixed: "恢复备份失败：{error}", rawError: true });
  };
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3"><SubHeading>{t("备份与恢复")}</SubHeading><ActionCard title={t("备份数据")} description={privacyMode ? t("隐私模式下无法备份历史数据，请先开启「保存历史记录」。") : t("把历史数据库、设置与音频打包为 ZIP 备份文件；可设置口令加密备份包。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Archive} busy={historyBusy === "backup"} disabled={privacyMode || historyBusy !== null} onClick={() => { backupReq.setError(null); setBackupPassphrase(""); setBackupOpen(true); }}>{t("立即备份")}</BusyButton>} />
        <ActionCard title={t("恢复备份")} description={t("从 ZIP 备份恢复历史、设置与音频（支持加密备份）；恢复后应用会自动重启。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Upload} busy={historyBusy === "restore"} disabled={historyBusy !== null || running} onClick={() => { restoreReq.setError(null); setRestorePassphrase(""); setRestoreOpen(true); }}>{t("选择备份文件…")}</BusyButton>} /></div>
      <PassphraseDialog id="settings-backup-passphrase" open={backupOpen} title={t("备份数据")} description={t("把历史数据库、设置与音频打包为 ZIP 备份文件。")} inputLabel={t("备份口令（可选）")} placeholder={t("留空则导出未加密备份")} hint={t("填写口令后整个备份包会使用 Argon2 + AES-GCM 加密，恢复时需要输入相同口令。")} confirmLabel={t("开始备份")} icon={Archive} busy={historyBusy === "backup"} error={backupReq.error} passphrase={backupPassphrase} onPassphraseChange={(value) => { setBackupPassphrase(value); if (backupReq.error) backupReq.setError(null); }} onCancel={() => { if (historyBusy !== "backup") setBackupOpen(false); }} onConfirm={handleBackup} />
      <PassphraseDialog id="settings-restore-passphrase" open={restoreOpen} title={t("恢复备份")} description={t("恢复备份会覆盖当前的历史数据库、设置与音频，并自动重启应用。此操作不可撤销。")} inputLabel={t("备份口令（如已加密）")} placeholder={t("未加密备份可留空")} hint={t("如果备份时设置了口令，请输入相同口令；未加密的备份直接留空。")} confirmLabel={t("确认恢复备份")} icon={Upload} busy={historyBusy === "restore"} error={restoreReq.error} passphrase={restorePassphrase} onPassphraseChange={(value) => { setRestorePassphrase(value); if (restoreReq.error) restoreReq.setError(null); }} onCancel={() => { if (historyBusy !== "restore") setRestoreOpen(false); }} onConfirm={handleRestore} /></div>);
}
