import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, HardDrive, LoaderCircle, RefreshCw, Sparkles, Trash2, TriangleAlert, Upload } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { deleteSpeechModel, downloadSpeechModel, importSpeechModel, listSpeechModels, recommendSpeechModel } from "@/lib/api/providers";
import { formatBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ModelDownloadPayload, ModelDownloadSource, ModelRecommendation, SpeechModelKind, SpeechModelStatus } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { BusyButton, ConfirmDialog, SubHeading } from "@/components/settings/fields";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { MODEL_DOWNLOADS_QUERY_KEY, SPEECH_MODELS_QUERY_KEY } from "./useSettings";
const MODEL_GROUPS: ReadonlyArray<{ kind: SpeechModelKind; label: string }> = [
  { kind: "whisper", label: "本地 Whisper" },
  { kind: "sherpa_streaming", label: "流式 Sherpa" },
  { kind: "speaker_embedding", label: "说话人分离" },
];
const DOWNLOAD_SOURCE_OPTIONS: ReadonlyArray<{ value: ModelDownloadSource; label: string }> = [
  { value: "official", label: "官方 HuggingFace" },
  { value: "mirror", label: "国内镜像 hf-mirror" },
];
/** 后端 `SpeechModelStatus` 只提供目录；Whisper 模型文件名来自模型目录约定。 */
const WHISPER_MODEL_FILES: Record<string, string> = {
  tiny: "ggml-tiny.bin",
  base: "ggml-base.bin",
  small: "ggml-small.bin",
  medium: "ggml-medium-q5_0.bin",
  "large-v3-turbo": "ggml-large-v3-turbo-q5_0.bin",
};
export function whisperModelPath(model: SpeechModelStatus): string | null {
  const fileName = WHISPER_MODEL_FILES[model.id];
  if (fileName) return `${model.dir.replace(/[\\/]+$/, "")}/${fileName}`;
  // 自定义导入的 Whisper 模型：`dir` 即模型文件本身。
  return model.downloaded && /\.bin$/i.test(model.dir) ? model.dir : null;
}
function isCustomWhisperModel(model: SpeechModelStatus): boolean {
  return model.kind === "whisper" && !(model.id in WHISPER_MODEL_FILES);
}
export interface ModelManagerProps {
  className?: string;
  /** 只显示指定类型分组；省略时显示全部模型。 */
  kinds?: ReadonlyArray<SpeechModelKind>;
  downloadSource: ModelDownloadSource;
  onDownloadSourceChange?: (source: ModelDownloadSource) => void;
  onSelectModel?: (model: SpeechModelStatus) => void;
  /** 禁用模型选择与下载操作。 */
  disabled?: boolean;
  /** 隐藏模型下载源选择器（由外层提供统一下载源控件时使用）。 */
  hideDownloadSource?: boolean;
}
/** 统一语音模型管理：按类型分组展示本地 Whisper、Sherpa 流式、说话人嵌入与自定义模型，支持推荐、导入、下载、切换与删除。 */
export function ModelManager({ className, kinds, downloadSource, onDownloadSourceChange, onSelectModel, disabled = false, hideDownloadSource = false }: ModelManagerProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const modelsQuery = useQuery({ queryKey: SPEECH_MODELS_QUERY_KEY, queryFn: listSpeechModels });
  const readDownloads = () => queryClient.getQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY) ?? {};
  const downloadsQuery = useQuery<Record<string, ModelDownloadPayload>>({ queryKey: MODEL_DOWNLOADS_QUERY_KEY, queryFn: readDownloads, initialData: {}, staleTime: Infinity, gcTime: Infinity });
  const downloads = downloadsQuery.data ?? {}, hasActiveDownload = Object.values(downloads).some((entry) => !entry.done);
  const startingRef = useRef(false);
  const [fallbackSource, setFallbackSource] = useState(downloadSource);
  const source = onDownloadSourceChange ? downloadSource : fallbackSource;
  const [downloadError, setDownloadError] = useState<{ modelId: string; message: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SpeechModelStatus | null>(null), [deleting, setDeleting] = useState(false), [deleteError, setDeleteError] = useState<string | null>(null);
  const [recommendation, setRecommendation] = useState<ModelRecommendation | null>(null), [recommending, setRecommending] = useState(false), [recommendError, setRecommendError] = useState<string | null>(null);
  const [applyingRecommendation, setApplyingRecommendation] = useState(false);
  const [importing, setImporting] = useState(false), [importError, setImportError] = useState<string | null>(null);
  const updateDownloads = (updater: (previous: Record<string, ModelDownloadPayload>) => Record<string, ModelDownloadPayload>) => queryClient.setQueryData<Record<string, ModelDownloadPayload>>(MODEL_DOWNLOADS_QUERY_KEY, (previous) => updater(previous ?? {}));
  const clearProgress = (modelId: string) => updateDownloads((previous) => { const next = { ...previous }; delete next[modelId]; return next; });
  const invalidateModelQueries = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: SPEECH_MODELS_QUERY_KEY }),
    queryClient.invalidateQueries({ queryKey: ["engine-readiness"] }),
    queryClient.invalidateQueries({ queryKey: ["data-stats"] }),
  ]);
  const handleSourceChange = (next: ModelDownloadSource) => {
    if (onDownloadSourceChange) onDownloadSourceChange(next);
    else setFallbackSource(next);
  };
  const handleDownload = async (model: SpeechModelStatus) => {
    if (startingRef.current || Object.values(readDownloads()).some((entry) => !entry.done)) return;
    startingRef.current = true;
    setDownloadError(null);
    updateDownloads((previous) => ({ ...previous, [model.id]: { name: model.id, downloaded: 0, total: 0, done: false } }));
    try {
      await downloadSpeechModel(model.id, source);
      await invalidateModelQueries();
      clearProgress(model.id);
      toast.success(t("模型 {label} 下载完成", { label: model.label }));
    } catch (error) {
      const message = t("下载模型失败：{error}", { error: toErrorMessage(error) });
      setDownloadError({ modelId: model.id, message }); clearProgress(model.id); toast.error(message);
    } finally { startingRef.current = false; }
  };
  const handleDelete = async () => {
    const target = deleteTarget;
    if (!target || deleting) return;
    setDeleting(true); setDeleteError(null);
    try {
      await deleteSpeechModel(target.id);
      setDeleteTarget(null);
      await invalidateModelQueries();
      toast.success(t("已删除模型 {label}", { label: target.label }));
    } catch (error) { const message = t("删除模型失败：{error}", { error: toErrorMessage(error) }); setDeleteError(message); toast.error(message); } finally { setDeleting(false); }
  };
  const handleRecommend = async () => {
    if (recommending) return;
    setRecommending(true); setRecommendError(null);
    try {
      setRecommendation(await recommendSpeechModel());
    } catch (error) { const message = toErrorMessage(error); setRecommendError(message); toast.error(t("{prefix}：{error}", { prefix: t("获取模型推荐失败"), error: message })); }
    finally { setRecommending(false); }
  };
  const handleApplyRecommendation = async () => {
    if (!recommendation || applyingRecommendation) return;
    const model = (modelsQuery.data ?? []).find((item) => item.id === recommendation.recommendedId);
    if (!model) { setRecommendError(t("推荐模型不在可用列表中")); return; }
    setApplyingRecommendation(true); setRecommendError(null);
    try {
      if (!model.downloaded) {
        await downloadSpeechModel(model.id, source);
        await invalidateModelQueries();
        toast.success(t("推荐模型 {label} 下载完成", { label: model.label }));
      }
      if (onSelectModel) {
        onSelectModel(model);
        toast.success(t("已应用推荐模型 {label}", { label: model.label }));
      } else {
        toast.success(t("推荐模型 {label} 已就绪", { label: model.label }));
      }
    } catch (error) { const message = t("应用推荐模型失败：{error}", { error: toErrorMessage(error) }); setRecommendError(message); toast.error(message); }
    finally { setApplyingRecommendation(false); }
  };
  const handleImportModel = async () => {
    if (importing || hasActiveDownload) return;
    setImporting(true); setImportError(null);
    try {
      const imported = await importSpeechModel();
      if (imported === null) return;
      await invalidateModelQueries();
      toast.success(t("已导入本地模型 {label}", { label: imported.label }));
    } catch (error) { const message = t("导入本地模型失败：{error}", { error: toErrorMessage(error) }); setImportError(message); toast.error(message); }
    finally { setImporting(false); }
  };
  if (modelsQuery.isLoading) return <div className={cn("flex items-center gap-2 text-[13px] text-ink-muted", className)}><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />{t("正在读取模型列表…")}</div>;
  if (modelsQuery.isError) return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-3 text-[13px]", className)}>
      <span className="flex items-center gap-2 text-destructive-text"><TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />{t("读取模型列表失败：{error}", { error: toErrorMessage(modelsQuery.error) })}</span>
      <Button size="sm" variant="outline" onClick={() => void modelsQuery.refetch()} disabled={modelsQuery.isFetching}><RefreshCw aria-hidden="true" />{t("重试")}</Button>
    </div>
  );
  const models = modelsQuery.data ?? [];
  const groups = MODEL_GROUPS.filter((group) => (!kinds || kinds.includes(group.kind)) && models.some((model) => model.kind === group.kind));
  const recommendedModel = recommendation ? models.find((model) => model.id === recommendation.recommendedId) : undefined;
  const renderModelRow = (model: SpeechModelStatus) => {
    const progress = downloads[model.id], isDownloading = progress !== undefined && !progress.done;
    const percent = progress && progress.total > 0 ? (progress.downloaded / progress.total) * 100 : 0;
    const storedPath = model.kind === "whisper" ? (whisperModelPath(model) ?? model.dir) : model.dir;
    return (
      <li key={model.id} aria-label={model.label} className={cn("rounded-xl border bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3", model.active ? "border-primary/40" : "border-line")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border", model.downloaded ? "border-primary/30 bg-accent-soft text-primary" : "border-line bg-[var(--surface-1)] text-ink-faint")}><HardDrive className="h-4 w-4" aria-hidden="true" /></span>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium text-ink">{model.label}</span>
                {isCustomWhisperModel(model) ? <Badge variant="outline">{t("自定义")}</Badge> : null}
                {model.active ? <Badge variant="success"><Check className="h-3 w-3" aria-hidden="true" />{t("当前使用")}</Badge> : model.downloaded ? <Badge variant="outline">{t("已下载")}</Badge> : null}
                {model.downloaded && model.sizeBytes > 0 ? <span className="font-mono text-[10.5px] tabular-nums text-ink-faint">{formatBytes(model.sizeBytes)}</span> : null}
              </div>
              <p className="break-all text-[11px] leading-relaxed text-ink-faint">{model.downloaded ? t("已保存：{path}", { path: storedPath }) : t("尚未下载")}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {model.downloaded && !model.active && onSelectModel ? <BusyButton size="sm" variant="outline" className="rounded-lg" icon={HardDrive} aria-label={t("设为当前 {label}", { label: model.label })} disabled={hasActiveDownload || deleting || disabled} onClick={() => onSelectModel(model)}>{t("设为当前")}</BusyButton> : null}
            {model.downloaded ? <BusyButton size="sm" variant="outline" className="rounded-lg" icon={Trash2} aria-label={t("删除 {label}", { label: model.label })} disabled={model.active || hasActiveDownload || deleting} title={model.active ? t("当前正在使用的模型无法删除") : undefined} onClick={() => { setDeleteError(null); setDeleteTarget(model); }}>{t("删除")}</BusyButton> : <BusyButton size="sm" variant="outline" className="rounded-lg" icon={Download} aria-label={t("下载 {label}", { label: model.label })} disabled={hasActiveDownload || deleting || disabled || isDownloading} title={isDownloading ? t("该模型正在下载中") : hasActiveDownload ? t("请等待当前模型下载完成") : undefined} onClick={() => void handleDownload(model)}>{t("下载")}</BusyButton>}
          </div>
        </div>
        {isDownloading ? (
          <div className="mt-3 flex flex-col gap-1.5">
            <Progress value={percent} aria-label={t("{label} 下载进度", { label: model.label })} />
            <p className="font-mono text-[11px] tabular-nums text-ink-muted">{progress && progress.total > 0 ? `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}` : progress ? t("已下载 {size}", { size: formatBytes(progress.downloaded) }) : t("准备下载…")}</p>
          </div>
        ) : null}
        {downloadError?.modelId === model.id ? <p role="alert" className="mt-2 break-words text-xs text-destructive-text">{downloadError.message}</p> : null}
      </li>
    );
  };
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {hideDownloadSource ? null : <SegmentedField label={t("模型下载源")} labelId="settings-model-download-source" value={source} options={DOWNLOAD_SOURCE_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))} hint={t("网络较慢时可切换到镜像源。")} onChange={handleSourceChange} />}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <BusyButton variant="outline" size="sm" className="rounded-lg" icon={Sparkles} busy={recommending} disabled={importing || hasActiveDownload} onClick={() => void handleRecommend()}>{t("推荐模型")}</BusyButton>
          <BusyButton variant="outline" size="sm" className="rounded-lg" icon={Upload} busy={importing} disabled={hasActiveDownload || deleting} onClick={() => void handleImportModel()}>{t("导入本地模型")}</BusyButton>
          <span className="text-[11px] text-ink-faint">{t("可导入本地 ggml-*.bin 模型文件。")}</span>
        </div>
        {importError ? <p role="alert" className="text-xs text-destructive-text">{importError}</p> : null}
        {recommendation ? (
          <div data-testid="model-recommendation" className="panel-inset flex flex-col gap-2 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12.5px] font-medium text-ink">{t("推荐模型：{label}", { label: recommendedModel?.label ?? recommendation.recommendedId })}</p>
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted" onClick={() => { setRecommendation(null); setRecommendError(null); }}>{t("关闭")}</Button>
                <BusyButton variant="outline" size="sm" className="rounded-lg" icon={Sparkles} busy={applyingRecommendation} disabled={hasActiveDownload || deleting} onClick={() => void handleApplyRecommendation()}>{t("应用推荐")}</BusyButton>
              </div>
            </div>
            <p className="break-words text-[11.5px] leading-relaxed text-ink-muted">{recommendation.reason}</p>
            {recommendation.alternatives.length > 0 ? <p className="break-words text-[11px] leading-relaxed text-ink-faint">{t("备选：{names}", { names: recommendation.alternatives.map((id) => models.find((model) => model.id === id)?.label ?? id).join("、") })}</p> : null}
          </div>
        ) : null}
        {recommendError ? <p role="alert" className="text-xs text-destructive-text">{recommendError}</p> : null}
      </div>
      {groups.length === 0 ? <p className="text-xs text-ink-muted">{t("暂无可用模型")}</p> : null}
      {groups.map((group) => {
        const groupModels = models.filter((model) => model.kind === group.kind);
        const customModels = groupModels.filter(isCustomWhisperModel);
        const standardModels = groupModels.filter((model) => !isCustomWhisperModel(model));
        return (
          <div key={group.kind} className="flex flex-col gap-2">
            <SubHeading>{t(group.label)}</SubHeading>
            <ul aria-label={t("{group} 模型列表", { group: t(group.label) })} className="flex flex-col gap-2">
              {standardModels.map(renderModelRow)}
            </ul>
            {customModels.length > 0 ? (
              <div className="flex flex-col gap-2">
                <SubHeading>{t("自定义模型")}</SubHeading>
                <ul aria-label={t("自定义模型列表")} className="flex flex-col gap-2">
                  {customModels.map(renderModelRow)}
                </ul>
              </div>
            ) : null}
          </div>
        );
      })}
      <ConfirmDialog open={deleteTarget !== null} title={t("删除模型")} description={t("确定删除本地模型「{label}」吗？删除后需要重新下载才能使用。", { label: deleteTarget?.label ?? "" })} confirmLabel={t("确认删除")} icon={Trash2} busy={deleting} error={deleteError} onCancel={() => setDeleteTarget(null)} onConfirm={handleDelete} />
    </div>
  );
}
