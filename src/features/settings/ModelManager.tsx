import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, HardDrive, LoaderCircle, RefreshCw, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { deleteWhisperModel, downloadWhisperModel, listWhisperModels } from "@/lib/api/providers";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ModelDownloadPayload, ModelDownloadSource, WhisperModelStatus } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { BusyButton, ConfirmDialog } from "@/components/settings/fields";
import { MODEL_DOWNLOADS_QUERY_KEY } from "./useSettings";
export interface ModelManagerProps { className?: string; activeModelPath: string; downloadSource: ModelDownloadSource; onSelectModel: (path: string) => void }
/** 本地 Whisper 模型列表：下载、设为当前、删除与错误提示。 */
export function ModelManager({ className, activeModelPath, downloadSource, onSelectModel }: ModelManagerProps) {
  const queryClient = useQueryClient();
  const modelsQuery = useQuery({ queryKey: ["whisper-models"], queryFn: listWhisperModels });
  const readDownloads = () => queryClient.getQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY) ?? {};
  const downloadsQuery = useQuery<Record<string, ModelDownloadPayload>>({ queryKey: MODEL_DOWNLOADS_QUERY_KEY, queryFn: readDownloads, initialData: {}, staleTime: Infinity, gcTime: Infinity });
  const downloads = downloadsQuery.data ?? {}, hasActiveDownload = Object.values(downloads).some((entry) => !entry.done);
  const startingRef = useRef(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WhisperModelStatus | null>(null), [deleting, setDeleting] = useState(false), [deleteError, setDeleteError] = useState<string | null>(null);
  const updateDownloads = (updater: (previous: Record<string, ModelDownloadPayload>) => Record<string, ModelDownloadPayload>) => queryClient.setQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY, (previous) => updater(previous ?? {}));
  const clearProgress = (modelId: string) => updateDownloads((previous) => { const next = { ...previous }; delete next[modelId]; return next; });
  const invalidateModelQueries = () => Promise.all([queryClient.invalidateQueries({ queryKey: ["whisper-models"] }), queryClient.invalidateQueries({ queryKey: ["engine-readiness"] })]);
  const handleDownload = async (model: WhisperModelStatus) => {
    if (startingRef.current || Object.values(readDownloads()).some((entry) => !entry.done)) return;
    startingRef.current = true;
    setDownloadError(null);
    updateDownloads((previous) => ({ ...previous, [model.id]: { name: model.id, downloaded: 0, total: 0, done: false } }));
    try {
      await downloadWhisperModel(model.id, downloadSource);
      await invalidateModelQueries();
      clearProgress(model.id);
      toast.success(`模型 ${model.label} 下载完成`);
    } catch (error) {
      const message = `下载模型失败：${toErrorMessage(error)}`;
      setDownloadError(message); clearProgress(model.id); toast.error(message);
    } finally { startingRef.current = false; }
  };
  const handleDelete = async () => {
    const target = deleteTarget;
    if (!target || deleting) return;
    setDeleting(true); setDeleteError(null);
    try {
      await deleteWhisperModel(target.id);
      setDeleteTarget(null);
      await invalidateModelQueries();
      toast.success(`已删除模型 ${target.label}`);
    } catch (error) { const message = `删除模型失败：${toErrorMessage(error)}`; setDeleteError(message); toast.error(message); } finally { setDeleting(false); }
  };
  if (modelsQuery.isLoading) return <div className={cn("flex items-center gap-2 text-[13px] text-ink-muted", className)}><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />正在读取模型列表…</div>;
  if (modelsQuery.isError) return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-3 text-[13px]", className)}>
      <span className="flex items-center gap-2 text-destructive-text"><TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />读取模型列表失败：{toErrorMessage(modelsQuery.error)}</span>
      <Button size="sm" variant="outline" onClick={() => void modelsQuery.refetch()} disabled={modelsQuery.isFetching}><RefreshCw aria-hidden="true" />重试</Button>
    </div>
  );
  const models = modelsQuery.data ?? [];
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <ul aria-label="Whisper 模型列表" className="flex flex-col gap-2">
        {models.map((model) => {
          const progress = downloads[model.id], isDownloading = progress !== undefined && !progress.done, selected = activeModelPath === model.path;
          const percent = progress && progress.total > 0 ? (progress.downloaded / progress.total) * 100 : 0;
          return (
            <li key={model.id} aria-label={model.label} className={cn("rounded-xl border bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3", selected ? "border-primary/40" : "border-line")}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border", model.downloaded ? "border-primary/30 bg-accent-soft text-primary" : "border-line bg-[var(--surface-1)] text-ink-faint")}><HardDrive className="h-4 w-4" aria-hidden="true" /></span>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-ink">{model.label}</span>
                      {model.downloaded ? <Badge variant="success"><Check className="h-3 w-3" aria-hidden="true" />已下载</Badge> : null}
                      {model.active || selected ? <Badge variant="success"><Check className="h-3 w-3" aria-hidden="true" />当前使用</Badge> : null}
                      {isDownloading ? <Badge variant="warning">该模型正在下载中</Badge> : null}
                    </div>
                    <p className="break-all text-[11px] leading-relaxed text-ink-faint">{model.downloaded ? `已保存：${model.path}` : "尚未下载"}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {model.downloaded && !model.active && !selected ? <BusyButton size="sm" variant="outline" className="rounded-lg" icon={HardDrive} aria-label={`设为当前 ${model.label}`} disabled={hasActiveDownload || deleting} onClick={() => onSelectModel(model.path)}>设为当前</BusyButton> : null}
                  {model.downloaded ? <BusyButton size="sm" variant="outline" className="rounded-lg" icon={Trash2} aria-label={`删除 ${model.label}`} disabled={hasActiveDownload || deleting} onClick={() => { setDeleteError(null); setDeleteTarget(model); }}>删除</BusyButton> : <BusyButton size="sm" variant="outline" className="rounded-lg" icon={Download} aria-label={`下载 ${model.label}`} disabled={hasActiveDownload || deleting} busy={isDownloading} title={isDownloading ? "该模型正在下载中" : hasActiveDownload ? "请等待当前模型下载完成" : undefined} onClick={() => void handleDownload(model)}>{isDownloading ? "下载中…" : "下载"}</BusyButton>}
                </div>
              </div>
              {isDownloading ? (
                <div className="mt-3 flex flex-col gap-1.5">
                  <Progress value={percent} aria-label={`${model.label} 下载进度`} />
                  <p className="font-mono text-[11px] tabular-nums text-ink-muted">{progress && progress.total > 0 ? `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}` : progress ? `已下载 ${formatBytes(progress.downloaded)}` : "准备下载…"}</p>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {downloadError ? <p role="alert" className="text-xs text-destructive-text">{downloadError}</p> : null}
      <ConfirmDialog open={deleteTarget !== null} title="删除模型" description={`确定删除本地模型「${deleteTarget?.label}」吗？删除后需要重新下载才能使用。`} confirmLabel="确认删除" icon={Trash2} busy={deleting} error={deleteError} onCancel={() => setDeleteTarget(null)} onConfirm={handleDelete} />
    </div>
  );
}
