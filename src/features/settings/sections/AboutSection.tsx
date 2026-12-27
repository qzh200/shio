import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Download, LoaderCircle, RefreshCw, RotateCcw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { checkUpdate, installUpdate, UPDATE_INFO_QUERY_KEY } from "@/lib/api/app";
import { onUpdateProgress, type UnlistenFn } from "@/lib/api/events";
import { appInfo } from "@/lib/api/session";
import { formatBytes } from "@/lib/format";
import { useI18n, type Translate } from "@/lib/i18n";
import type { UpdateInfo, UpdateProgressPayload } from "@/types";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ActionCard, BusyButton, ConfirmDialog, SubHeading } from "@/components/settings/fields";
import { usePatchSettings, useResetSettings } from "../useSettings";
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
/** 关于：应用版本与更新、使用引导、恢复默认设置。 */
export function AboutSection() {
  const { t } = useI18n();
  const queryClient = useQueryClient(), patch = usePatchSettings(), resetAll = useResetSettings();
  const [reopening, runReopen] = useAction(undefined, t), [checking, runCheck] = useAction("检查更新失败", t);
  const [update, setUpdate] = useState<UpdateInfo | null>(() => queryClient.getQueryData<UpdateInfo | null>(UPDATE_INFO_QUERY_KEY) ?? null);
  const [installing, setInstalling] = useState(false), [installDone, setInstallDone] = useState(false), [updateProgress, setUpdateProgress] = useState<UpdateProgressPayload | null>(null);
  const [resetOpen, setResetOpen] = useState(false), [resetting, setResetting] = useState(false);
  const infoQuery = useQuery({ queryKey: ["app-info"], queryFn: appInfo, staleTime: Infinity });
  const info = infoQuery.data;
  useEffect(() => {
    let unlisten: UnlistenFn | undefined, disposed = false;
    onUpdateProgress(setUpdateProgress).then((fn) => { if (disposed) fn(); else unlisten = fn; }).catch((error) => console.error("订阅 update-progress 事件失败", error));
    return () => { disposed = true; unlisten?.(); };
  }, []);
  const handleReopenOnboarding = () => runReopen(async () => { if (await patch({ general: { onboarded: false } })) toast.success(t("已重新打开使用引导")); });
  const handleCheckUpdate = () => runCheck(async () => {
    const result = await checkUpdate();
    setUpdate(result);
    queryClient.setQueryData(UPDATE_INFO_QUERY_KEY, result);
    setUpdateProgress(null);
    setInstallDone(false);
    if (result === null) toast.success(t("已是最新版本"));
  });
  const handleInstallUpdate = async () => {
    if (installing || installDone) return;
    setInstalling(true); setUpdateProgress(null); setInstallDone(false);
    try { await installUpdate(); setInstallDone(true); } catch (error) { toast.error(t("安装更新失败：{error}", { error: toErrorMessage(error) })); } finally { setInstalling(false); }
  };
  const handleConfirmReset = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      if (await resetAll()) { setResetOpen(false); toast.success(t("已恢复默认设置")); void queryClient.invalidateQueries({ queryKey: ["data-stats"] }); }
    } finally { setResetting(false); }
  };
  const updatePercent = updateProgress && updateProgress.total > 0 ? (updateProgress.downloaded / updateProgress.total) * 100 : 0;
  const showUpdateProgress = installing || installDone || updateProgress !== null;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <SubHeading>{t("应用信息")}</SubHeading>
        {infoQuery.isLoading ? <LoadingLine label={t("正在读取应用信息…")} /> : infoQuery.isError ? <RetryError label={t("读取应用信息失败")} error={infoQuery.error} busy={infoQuery.isFetching} onRetry={infoQuery.refetch} /> : info ? (
          <div className="flex flex-col gap-3">
            <dl className="flex flex-col divide-y divide-line text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3"><dt className="text-ink-faint">{t("版本")}</dt><dd className="flex flex-wrap items-center gap-3"><span className="font-mono text-ink">v{info.version}</span><BusyButton variant="outline" size="sm" className="rounded-lg" icon={RefreshCw} busy={checking} onClick={() => void handleCheckUpdate()}>{t("检查更新")}</BusyButton></dd></div>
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
        <SubHeading>{t("使用引导")}</SubHeading>
        <ActionCard title={t("使用引导")} description={t("再次查看初始配置步骤。")} action={<BusyButton variant="outline" size="sm" className="rounded-lg" icon={BookOpen} busy={reopening} onClick={() => void handleReopenOnboarding()}>{t("重新打开")}</BusyButton>} />
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-5">
        <SubHeading>{t("危险区")}</SubHeading>
        <ActionCard title={t("恢复默认设置")} description={t("重置全部自定义配置并清除已保存的 API 密钥，此操作无法撤销。")} danger action={<Button variant="outline" size="sm" className="rounded-lg border-destructive/30 text-destructive-text hover:bg-destructive/10" onClick={() => setResetOpen(true)}><RotateCcw aria-hidden="true" />{t("恢复默认…")}</Button>} />
      </div>
      <ConfirmDialog open={resetOpen} title={t("恢复默认设置")} description={t("确定恢复默认设置吗？所有自定义配置都会重置，包括 API 密钥、模型路径、悬浮窗位置与外观以及快捷键，且无法撤销。")} confirmLabel={t("确认恢复")} icon={RotateCcw} busy={resetting} onCancel={() => setResetOpen(false)} onConfirm={handleConfirmReset} />
    </div>
  );
}
