import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, HardDrive, LoaderCircle, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteSpeechModel, downloadSpeechModel, listSpeechModels } from "@/lib/api/providers";
import { formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ModelDownloadPayload, ModelDownloadSource, SpeechModelKind, SpeechModelStatus } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { BusyButton, ConfirmDialog } from "@/components/settings/fields";
import { errorText, QueryError, useRequest } from "./helpers";
import { MODEL_DOWNLOADS_QUERY_KEY, SPEECH_MODELS_QUERY_KEY } from "./useSettings";
/** 后端 `SpeechModelStatus.dir` 对 Whisper 是 models 根目录；模型文件名来自模型目录约定。 */
const WHISPER_MODEL_FILES: Record<string, string> = { "large-v3-turbo": "ggml-large-v3-turbo-q5_0.bin" };
export function whisperModelPath(model: SpeechModelStatus): string | null {
  const fileName = WHISPER_MODEL_FILES[model.id];
  return fileName ? `${model.dir.replace(/[\\/]+$/, "")}/${fileName}` : null;
}
export interface ModelManagerProps { className?: string; /** 只显示指定类型的模型卡片；省略时显示全部模型。 */ kinds?: ReadonlyArray<SpeechModelKind>; downloadSource: ModelDownloadSource; onSelectModel?: (model: SpeechModelStatus) => void; /** 禁用模型选择与下载操作。 */ disabled?: boolean; }
/** 语音模型管理：展示 Whisper、X-ASR 与 Qwen3-ASR 模型卡片，支持下载、切换与删除。 */
export function ModelManager({ className, kinds, downloadSource, onSelectModel, disabled = false }: ModelManagerProps) {
  const { t } = useI18n(), queryClient = useQueryClient(), modelsQuery = useQuery({ queryKey: SPEECH_MODELS_QUERY_KEY, queryFn: listSpeechModels });
  const readDownloads = () => queryClient.getQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY) ?? {};
  const downloadsQuery = useQuery<Record<string, ModelDownloadPayload>>({ queryKey: MODEL_DOWNLOADS_QUERY_KEY, queryFn: readDownloads, initialData: {}, staleTime: Infinity, gcTime: Infinity });
  const downloads = downloadsQuery.data ?? {}, hasActiveDownload = Object.values(downloads).some((entry) => !entry.done), startingRef = useRef(false);
  const [downloadError, setDownloadError] = useState<{ modelId: string; message: string } | null>(null), [deleteTarget, setDeleteTarget] = useState<SpeechModelStatus | null>(null);
  const { busy: deleting, error: deleteError, setError: setDeleteError, run: runDelete } = useRequest();
  const updateDownloads = (updater: (previous: Record<string, ModelDownloadPayload>) => Record<string, ModelDownloadPayload>) => queryClient.setQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY, (previous) => updater(previous ?? {}));
  const clearProgress = (modelId: string) => updateDownloads((previous) => { const next = { ...previous }; delete next[modelId]; return next; });
  const invalidateModelQueries = () => Promise.all([queryClient.invalidateQueries({ queryKey: SPEECH_MODELS_QUERY_KEY }), queryClient.invalidateQueries({ queryKey: ["engine-readiness"] }), queryClient.invalidateQueries({ queryKey: ["data-stats"] })]);
  const handleDownload = async (model: SpeechModelStatus) => {
    if (startingRef.current || Object.values(readDownloads()).some((entry) => !entry.done)) return; startingRef.current = true; setDownloadError(null);
    updateDownloads((previous) => ({ ...previous, [model.id]: { name: model.id, downloaded: 0, total: 0, done: false } })); try { await downloadSpeechModel(model.id, downloadSource); await invalidateModelQueries(); clearProgress(model.id); toast.success(t("模型 {label} 下载完成", { label: model.label })); }
    catch (error) { const message = errorText(t, "下载模型失败：{error}", error); setDownloadError({ modelId: model.id, message }); clearProgress(model.id); toast.error(message); } finally { startingRef.current = false; }
  };
  const handleDelete = () => { const target = deleteTarget; if (!target) return; void runDelete(async () => { await deleteSpeechModel(target.id); setDeleteTarget(null); await invalidateModelQueries(); toast.success(t("已删除模型 {label}", { label: target.label })); }, { fixed: "删除模型失败：{error}" }); };
  if (modelsQuery.isLoading) return <div className={cn("flex items-center gap-2 text-[13px] text-ink-muted", className)}><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在读取模型列表…")}</div>;
  if (modelsQuery.isError) return <QueryError className={className} label="读取模型列表失败：{error}" error={modelsQuery.error} busy={modelsQuery.isFetching} onRetry={modelsQuery.refetch} />;
  const models = (modelsQuery.data ?? []).filter((model) => !kinds || kinds.includes(model.kind));
  const renderModelRow = (model: SpeechModelStatus) => {
    const progress = downloads[model.id], activeProgress = progress && !progress.done ? progress : undefined, isDownloading = activeProgress !== undefined, processing = activeProgress !== undefined && activeProgress.total > 0 && activeProgress.downloaded >= activeProgress.total, percent = activeProgress && activeProgress.total > 0 ? Math.min(100, (activeProgress.downloaded / activeProgress.total) * 100) : 0, storedPath = model.kind === "whisper" ? (whisperModelPath(model) ?? model.dir) : model.dir;
    return (
      <li key={model.id} aria-label={model.label} className={cn("rounded-xl border bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3", model.active ? "border-primary/40" : "border-line")}><div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3"><span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border", model.downloaded ? "border-primary/30 bg-accent-soft text-primary" : "border-line bg-[var(--surface-1)] text-ink-faint")}><HardDrive className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 space-y-1"><div className="flex flex-wrap items-center gap-2"><span className="text-[13px] font-medium text-ink">{model.label}</span>{model.active ? <Badge variant="success"><Check className="h-3 w-3" aria-hidden="true" />{t("当前使用")}</Badge> : model.downloaded ? <Badge variant="outline">{t("已下载")}</Badge> : null}{model.downloaded && model.sizeBytes > 0 ? <span className="font-mono text-[10.5px] tabular-nums text-ink-faint">{formatBytes(model.sizeBytes)}</span> : null}</div><p className="break-all text-[11px] leading-relaxed text-ink-faint">{model.downloaded ? t("已保存：{path}", { path: storedPath }) : activeProgress ? (processing ? t("正在校验并解压模型…") : t("正在下载…")) : t("尚未下载")}</p></div></div>
          <div className="flex flex-wrap items-center gap-2">{model.downloaded && !model.active && onSelectModel ? <BusyButton size="sm" variant="outline" className="rounded-lg" icon={HardDrive} aria-label={t("设为当前 {label}", { label: model.label })} disabled={hasActiveDownload || deleting || disabled} onClick={() => onSelectModel(model)}>{t("设为当前")}</BusyButton> : null}{model.downloaded ? <BusyButton size="sm" variant="outline" className="rounded-lg" icon={Trash2} aria-label={t("删除 {label}", { label: model.label })} disabled={model.active || hasActiveDownload || deleting} title={model.active ? t("当前正在使用的模型无法删除") : undefined} onClick={() => { setDeleteError(null); setDeleteTarget(model); }}>{t("删除")}</BusyButton> : activeProgress ? <BusyButton size="sm" variant="outline" className="rounded-lg" busy title={processing ? t("正在校验并解压模型…") : t("该模型正在下载中")}>{t("下载中")}</BusyButton> : <BusyButton size="sm" variant="outline" className="rounded-lg" icon={Download} aria-label={t("下载 {label}", { label: model.label })} disabled={hasActiveDownload || deleting || disabled} title={hasActiveDownload ? t("请等待当前模型下载完成") : undefined} onClick={() => void handleDownload(model)}>{t("下载")}</BusyButton>}</div></div>
        {isDownloading ? <div className="mt-3 flex flex-col gap-1.5"><Progress value={percent} aria-label={t("{label} 下载进度", { label: model.label })} /><p className="font-mono text-[11px] tabular-nums text-ink-muted">{activeProgress.total > 0 ? `${formatBytes(activeProgress.downloaded)} / ${formatBytes(activeProgress.total)}` : t("已下载 {size}", { size: formatBytes(activeProgress.downloaded) })}</p></div> : null}
        {downloadError?.modelId === model.id ? <p role="alert" className="mt-2 break-words text-xs text-destructive-text">{downloadError.message}</p> : null}
      </li>);
  };
  return <div className={cn("flex flex-col gap-3", className)}>
      {models.length === 0 ? <p className="text-xs text-ink-muted">{t("暂无可用模型")}</p> : <ul aria-label={t("模型列表")} className="flex flex-col gap-2">{models.map(renderModelRow)}</ul>}
      <ConfirmDialog open={deleteTarget !== null} title={t("删除模型")} description={t("确定删除本地模型「{label}」吗？删除后需要重新下载才能使用。", { label: deleteTarget?.label ?? "" })} confirmLabel={t("确认删除")} icon={Trash2} busy={deleting} error={deleteError} onCancel={() => setDeleteTarget(null)} onConfirm={handleDelete} />
    </div>;
}
