import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Download, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { onModelDownload, type UnlistenFn } from "@/lib/api/events";
import { downloadWhisperModel, listWhisperModels } from "@/lib/api/providers";
import { cn } from "@/lib/utils";
import type { ModelDownloadPayload, WhisperModelStatus } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** exponent).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

export interface ModelManagerProps {
  className?: string;
}

export function ModelManager({ className }: ModelManagerProps) {
  const modelsQuery = useQuery({
    queryKey: ["whisper-models"],
    queryFn: listWhisperModels,
  });
  const [downloading, setDownloading] = useState<string | null>(null);
  const [progressByModel, setProgressByModel] = useState<Record<string, ModelDownloadPayload>>({});
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    onModelDownload((payload) => {
      setProgressByModel((previous) => ({ ...previous, [payload.name]: payload }));
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error: unknown) => {
        console.error("订阅 model-download 事件失败", error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const clearProgress = (modelId: string) => {
    setProgressByModel((previous) => {
      const next = { ...previous };
      delete next[modelId];
      return next;
    });
  };

  const handleDownload = async (model: WhisperModelStatus) => {
    if (downloading !== null) return;
    setDownloading(model.id);
    setDownloadError(null);
    setProgressByModel((previous) => ({
      ...previous,
      [model.id]: { name: model.id, downloaded: 0, total: 0, done: false },
    }));
    try {
      await downloadWhisperModel(model.id);
      await modelsQuery.refetch();
      clearProgress(model.id);
      toast.success(`模型 ${model.label} 下载完成`);
    } catch (error) {
      const message = `下载模型失败：${toErrorMessage(error)}`;
      setDownloadError(message);
      clearProgress(model.id);
      toast.error(message);
    } finally {
      setDownloading(null);
    }
  };

  if (modelsQuery.isLoading) {
    return (
      <div className={cn("flex items-center gap-2 text-[13px] text-muted-foreground", className)}>
        <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
        正在读取模型列表…
      </div>
    );
  }

  if (modelsQuery.isError) {
    return (
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/[0.06] px-3 py-2.5 text-[13px]",
          className,
        )}
      >
        <span className="flex items-center gap-2 text-destructive-text">
          <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          读取模型列表失败：{toErrorMessage(modelsQuery.error)}
        </span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void modelsQuery.refetch()}
          disabled={modelsQuery.isFetching}
        >
          <RefreshCw aria-hidden="true" />
          重试
        </Button>
      </div>
    );
  }

  const models = modelsQuery.data ?? [];

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <ul aria-label="Whisper 模型列表" className="flex flex-col gap-2">
        {models.map((model) => {
          const active = downloading === model.id;
          const progress = progressByModel[model.id];
          const percent = progress
            ? progress.total > 0
              ? (progress.downloaded / progress.total) * 100
              : progress.done
                ? 100
                : 0
            : 0;
          return (
            <li
              key={model.id}
              aria-label={model.label}
              className="rounded-md border border-border bg-background px-3 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium text-foreground">{model.label}</span>
                    {model.downloaded ? (
                      <Badge variant="success">
                        <Check className="h-3 w-3" aria-hidden="true" />
                        已下载
                      </Badge>
                    ) : null}
                  </div>
                  <p className="break-all text-[11px] text-muted-foreground/80">
                    {model.downloaded ? `已保存：${model.path}` : "尚未下载"}
                  </p>
                </div>
                {model.downloaded ? null : (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`下载 ${model.label}`}
                    disabled={downloading !== null}
                    aria-busy={active}
                    onClick={() => void handleDownload(model)}
                  >
                    {active ? (
                      <LoaderCircle className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Download aria-hidden="true" />
                    )}
                    {active ? "下载中…" : "下载"}
                  </Button>
                )}
              </div>
              {active ? (
                <div className="mt-2 flex flex-col gap-1.5">
                  <Progress value={percent} aria-label={`${model.label} 下载进度`} />
                  <p className="font-mono text-xs text-muted-foreground">
                    {progress && progress.total > 0
                      ? `${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}`
                      : progress
                        ? `已下载 ${formatBytes(progress.downloaded)}`
                        : "准备下载…"}
                  </p>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {downloadError ? (
        <p role="alert" className="text-xs text-destructive-text">
          {downloadError}
        </p>
      ) : null}
    </div>
  );
}
