import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, FolderOpen, LoaderCircle, Lock, RefreshCw, ScrollText, ShieldCheck, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { dataStats, exportDiagnostics, openLogsDir, setHistoryEncryption } from "@/lib/api/app";
import { clearHistory, pruneHistory } from "@/lib/api/history";
import { appInfo, openDataDir } from "@/lib/api/session";
import { formatBytes } from "@/lib/format";
import { useI18n, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { HistorySettings, Settings } from "@/types";
import { Button } from "@/components/ui/button";
import { ActionCard, BusyButton, ConfirmDialog, NumberField, NumberSliderField, SubHeading, SwitchRow } from "@/components/settings/fields";
import { SETTINGS_QUERY_KEY, usePatchSettings, useSecretStatus } from "../useSettings";
export interface DataPrivacySectionProps { settings: Settings; running: boolean }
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
/** 数据与隐私：历史记录与隐私模式、保留与加密、清理、数据占用、目录与诊断信息。 */
export function DataPrivacySection({ settings, running }: DataPrivacySectionProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient(), patch = usePatchSettings();
  const secretQuery = useSecretStatus();
  const historySettings = settings.history;
  const generalSettings = settings.general;
  const privacyMode = historySettings.enabled === false;
  const keyringAvailable = secretQuery.data?.keyringAvailable ?? true;
  const [openingDir, runOpenDir] = useAction("打开数据目录失败", t), [openingLogs, runOpenLogs] = useAction("打开日志目录失败", t);
  const [exporting, runExport] = useAction("导出诊断信息失败", t);
  const [pruneOpen, setPruneOpen] = useState(false), [pruning, setPruning] = useState(false), [pruneError, setPruneError] = useState<string | null>(null);
  const [clearOpen, setClearOpen] = useState(false), [clearing, setClearing] = useState(false), [clearError, setClearError] = useState<string | null>(null);
  const [encryptTarget, setEncryptTarget] = useState<boolean | null>(null), [encrypting, setEncrypting] = useState(false), [encryptError, setEncryptError] = useState<string | null>(null);
  const infoQuery = useQuery({ queryKey: ["app-info"], queryFn: appInfo, staleTime: Infinity });
  const statsQuery = useQuery({ queryKey: ["data-stats"], queryFn: dataStats });
  const info = infoQuery.data, stats = statsQuery.data;
  const historyControlsDisabled = privacyMode;
  const invalidateHistory = () => {
    for (const queryKey of [["sessions"], ["history-search"], ["session-segments"], ["data-stats"], ["usage-stats"], ["usage-report"]]) void queryClient.invalidateQueries({ queryKey });
  };
  const handleOpenDataDir = () => runOpenDir(() => openDataDir());
  const handleOpenLogsDir = () => runOpenLogs(() => openLogsDir());
  const handleExportDiagnostics = () => runExport(async () => {
    const path = await exportDiagnostics();
    if (path === null) toast.message(t("已取消导出诊断信息")); else toast.success(t("诊断信息已保存：{path}", { path }));
  });
  const handleConfirmPrune = async () => {
    if (pruning || running || privacyMode) return;
    setPruning(true); setPruneError(null);
    try {
      const count = await pruneHistory();
      setPruneOpen(false);
      toast.success(t("已清理 {count} 条历史会话", { count }));
      invalidateHistory();
    } catch (error) {
      const message = toErrorMessage(error);
      setPruneError(message);
      toast.error(t("{prefix}：{error}", { prefix: t("清理历史失败"), error: message }));
    } finally { setPruning(false); }
  };
  const handleConfirmClear = async () => {
    if (clearing || running || privacyMode) return;
    setClearing(true); setClearError(null);
    try {
      await clearHistory();
      setClearOpen(false);
      toast.success(t("历史记录已清空"));
      invalidateHistory();
    } catch (error) {
      const message = toErrorMessage(error);
      setClearError(message);
      toast.error(t("清空历史记录失败：{error}", { error: message }));
    } finally { setClearing(false); }
  };
  const commitHistory = (next: Partial<HistorySettings>) => void patch({ history: next });
  const handleEncryptConfirm = async () => {
    if (encryptTarget === null || encrypting) return;
    const target = encryptTarget;
    setEncrypting(true); setEncryptError(null);
    try {
      const saved = await setHistoryEncryption(target);
      queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
      setEncryptTarget(null);
      toast.success(target ? t("历史加密已开启，应用即将重启…") : t("历史加密已关闭，应用即将重启…"));
    } catch (error) {
      const message = toErrorMessage(error);
      setEncryptError(message);
      toast.error(t("切换历史加密失败：{error}", { error: message }));
    } finally { setEncrypting(false); }
  };
  const privacyHint = t("隐私模式下不可用，请先开启「保存历史记录」。");
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <SubHeading>{t("历史与隐私")}</SubHeading>
        {privacyMode ? <div role="status" data-testid="privacy-mode-badge" className="flex items-start gap-2.5 rounded-xl border border-warning/25 bg-warning/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-warning-text"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><p>{t("隐私模式：不保存历史记录、字幕、音频与用量统计，悬浮窗仍会实时显示字幕。")}</p></div> : null}
        {!keyringAvailable ? <p role="alert" data-testid="keyring-warning" className="flex items-start gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-3.5 py-2.5 text-xs leading-relaxed text-destructive-text"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{t("系统凭据库不可用：无法保存 API 密钥，也无法开启历史数据库加密。")}</p> : null}
        <SwitchRow id="settings-history-enabled" label={t("保存历史记录")} description={t("关闭后不保存任何会话与字幕（隐私模式），悬浮窗仍会实时显示字幕。")} checked={historySettings.enabled} onCheckedChange={(enabled) => commitHistory({ enabled })} />
        <SwitchRow id="settings-auto-summary" label={t("会话结束后自动生成摘要")} description={t("结束会话时调用已配置的 LLM 生成摘要、要点与关键词；需要先在翻译服务中配置 LLM。")} checked={generalSettings.autoSummary} onCheckedChange={(autoSummary) => void patch({ general: { autoSummary } })} />
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <NumberSliderField label={t("历史保留天数")} value={historySettings.retentionDays} min={0} max={3650} step={1} unit={t("天")} hint={t("0 表示永久保留；超期的会话会在启动与停止会话时清理。")} disabled={historyControlsDisabled} onCommit={(retentionDays) => commitHistory({ retentionDays })} />
          <NumberField label={t("最多保留会话数")} value={historySettings.retentionMaxSessions} min={0} max={100000} step={1} unit={t("条")} hint={t("0 表示不限；超出数量时清理最早的会话。")} disabled={historyControlsDisabled} onCommit={(retentionMaxSessions) => commitHistory({ retentionMaxSessions })} />
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <SwitchRow id="settings-history-keep-audio" label={t("保留会话音频")} description={t("保存每个会话的 16kHz 单声道音频，便于在历史记录中回放。")} checked={historySettings.keepAudio} disabled={historyControlsDisabled} onCheckedChange={(keepAudio) => commitHistory({ keepAudio })} />
          <SwitchRow id="settings-history-encrypt" label={t("加密历史数据库")} description={!keyringAvailable ? t("系统凭据库不可用，无法开启加密。") : t("使用 SQLCipher 加密本地历史数据库；切换后需要重启应用。")} checked={historySettings.encrypt} disabled={historyControlsDisabled || encrypting || !keyringAvailable} onCheckedChange={(enabled) => { setEncryptError(null); setEncryptTarget(enabled); }} />
        </div>
        {privacyMode ? <p className="text-[11px] leading-relaxed text-ink-faint">{privacyHint}</p> : null}
        <ActionCard title={t("过期会话清理")} description={privacyMode ? privacyHint : running ? t("会话进行中无法清理历史记录，请先停止翻译。") : t("按上面的保留天数与会话数限制清理过期会话。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={Trash2} busy={pruning} disabled={running || privacyMode} onClick={() => { setPruneError(null); setPruneOpen(true); }}>{t("清理过期会话")}</BusyButton>} />
        <ActionCard title={t("清空历史记录")} description={privacyMode ? privacyHint : running ? t("会话进行中无法清空历史记录，请先停止翻译。") : t("删除全部会话与字幕，设置与模型文件不受影响。")} action={<Button variant="outline" size="sm" className={cn("rounded-lg", !running && !privacyMode && "hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive-text")} onClick={() => { setClearError(null); setClearOpen(true); }} disabled={running || privacyMode} title={running ? t("会话进行中无法清空历史记录") : privacyMode ? privacyHint : undefined}><Trash2 aria-hidden="true" />{t("清空历史…")}</Button>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("数据统计")}</SubHeading>
        {statsQuery.isLoading ? <LoadingLine label={t("正在读取数据占用…")} /> : statsQuery.isError ? <RetryError label={t("读取数据占用失败")} error={statsQuery.error} busy={statsQuery.isFetching} onRetry={statsQuery.refetch} /> : stats ? (
          <dl data-testid="data-stats" className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
            {([[t("数据库大小"), formatBytes(stats.dbSizeBytes)], [t("模型占用"), formatBytes(stats.modelSizeBytes)], [t("已下载模型"), stats.modelsDownloaded], [t("会话数量"), stats.sessionCount], [t("字幕段数"), stats.segmentCount]] as const).map(([label, value]) => <div key={label} className="flex items-center justify-between gap-3 text-[12.5px]"><dt className="text-ink-faint">{label}</dt><dd className="font-mono tabular-nums text-ink">{value}</dd></div>)}
          </dl>
        ) : null}
        {infoQuery.isLoading ? <LoadingLine label={t("正在读取应用信息…")} /> : infoQuery.isError ? <RetryError label={t("读取应用信息失败")} error={infoQuery.error} busy={infoQuery.isFetching} onRetry={infoQuery.refetch} /> : info ? (
          <div className="flex flex-col gap-2">
            <span className="text-[11.5px] font-medium text-ink-muted">{t("数据目录")}</span>
            <span className="min-w-0 break-all font-mono text-xs leading-relaxed text-ink">{info.dataDir}</span>
            <div className="flex flex-wrap items-center gap-2">
              <BusyButton variant="outline" size="sm" className="rounded-lg" icon={FolderOpen} busy={openingDir} onClick={() => void handleOpenDataDir()}>{t("打开数据目录")}</BusyButton>
              <BusyButton variant="outline" size="sm" className="rounded-lg" icon={ScrollText} busy={openingLogs} onClick={() => void handleOpenLogsDir()}>{t("打开日志目录")}</BusyButton>
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("诊断信息")}</SubHeading>
        <ActionCard title={t("导出诊断信息")} description={t("包含运行日志与当前配置，便于排查问题。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={FileText} busy={exporting} onClick={() => void handleExportDiagnostics()}>{t("导出")}</BusyButton>} />
        <SwitchRow id="settings-diagnostics-include-content" label={t("诊断信息包含字幕内容")} description={t("导出诊断信息时附带最近会话的字幕原文与译文；默认不包含以保护隐私。")} checked={generalSettings.diagnosticsIncludeContent} onCheckedChange={(diagnosticsIncludeContent) => void patch({ general: { diagnosticsIncludeContent } })} />
      </div>
      <ConfirmDialog open={pruneOpen} title={t("清理过期会话")} description={t("确定按当前保留天数与会话数限制清理过期会话吗？此操作无法撤销。")} confirmLabel={t("确认清理")} icon={Trash2} busy={pruning} disabled={running || privacyMode} error={pruneError} onCancel={() => setPruneOpen(false)} onConfirm={handleConfirmPrune} />
      <ConfirmDialog open={clearOpen} title={t("清空历史记录")} description={t("确定清空全部历史记录吗？所有会话与字幕都会被删除，且无法撤销。")} confirmLabel={t("确认清空")} icon={Trash2} busy={clearing} disabled={running || privacyMode} error={clearError} onCancel={() => setClearOpen(false)} onConfirm={handleConfirmClear} />
      <ConfirmDialog open={encryptTarget !== null} title={encryptTarget ? t("开启历史加密") : t("关闭历史加密")} description={encryptTarget ? t("将使用 SQLCipher 加密本地历史数据库，迁移完成后应用会自动重启。") : t("将把加密数据库迁移为明文数据库，完成后应用会自动重启。")} confirmLabel={t("确认并重启")} icon={Lock} busy={encrypting} error={encryptError} onCancel={() => setEncryptTarget(null)} onConfirm={handleEncryptConfirm} />
    </div>
  );
}
