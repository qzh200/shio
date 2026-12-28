import { useState } from "react";
import { History, LoaderCircle, Play } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { formatDateTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePipeline } from "./usePipeline";

/** 启动时提示上次未结束的会话：继续、结束或稍后；关闭弹窗只隐藏提示，不结束会话。 */
export function ResumeSessionDialog() {
  const { t, locale } = useI18n();
  const { state, openSession, resumePromptDismissed, resumeLastSession, dismissOpenSession, dismissResumePrompt } = usePipeline();
  const [pending, setPending] = useState<"resume" | "end" | null>(null);
  const open = openSession !== null && !state.running && !resumePromptDismissed;
  const fail = (prefix: string, err: unknown) => toast.error(t("{prefix}：{error}", { prefix: t(prefix), error: toErrorMessage(err) }));
  const handleResume = async () => {
    if (pending !== null) return;
    setPending("resume");
    try { await resumeLastSession(); } catch (err) { fail("启动会话失败", err); } finally { setPending(null); }
  };
  const handleEnd = async () => {
    if (pending !== null) return;
    setPending("end");
    try { await dismissOpenSession(); } catch (err) { fail("结束会话失败", err); } finally { setPending(null); }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && pending === null) dismissResumePrompt(); }}>
      <DialogContent data-testid="resume-session-dialog" className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><History className="h-4 w-4 text-primary" aria-hidden="true" />{t("上次会话尚未结束")}</DialogTitle>
          <DialogDescription>{t("继续上次会话，或结束它并保留已保存的字幕。")}</DialogDescription>
        </DialogHeader>
        {openSession ? (
          <div className="rounded-xl border border-line bg-[var(--surface-2)] px-4 py-3">
            <p className="break-words text-[13px] font-medium text-ink">{openSession.title?.trim() || t("未命名会话")}</p>
            {openSession.preview ? <p className="mt-1 line-clamp-3 break-words text-xs leading-relaxed text-ink-muted">{openSession.preview}</p> : null}
            <p className="mt-1.5 text-[11px] text-ink-faint">{t("{count} 段字幕 · 开始于 {time}", { count: openSession.segmentCount, time: formatDateTime(openSession.startedAt, locale) })}</p>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={dismissResumePrompt} disabled={pending !== null}>{t("稍后")}</Button>
          <Button variant="outline" size="sm" disabled={pending !== null} aria-busy={pending === "end"} onClick={() => void handleEnd()}>{pending === "end" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("结束该会话")}</Button>
          <Button size="sm" disabled={pending !== null} aria-busy={pending === "resume"} onClick={() => void handleResume()}>{pending === "resume" ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Play className="h-3 w-3 fill-current" aria-hidden="true" />}{t("继续上次会话")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
