import { useEffect, useState, type ReactNode } from "react";
import { Check, Download, LoaderCircle } from "lucide-react";
import type { SegmentEditPatch } from "@/lib/api/history"; import { useI18n } from "@/lib/i18n"; import { cn } from "@/lib/utils";
import type { SubtitleSegment } from "@/types"; import { Button } from "@/components/ui/button"; import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label"; import { SegmentedField } from "@/components/settings/SegmentedField";
import { EXPORT_FORMAT_OPTIONS, EXPORT_VARIANT_OPTIONS, type ExportConfig } from "./historyToolOptions";
const TEXTAREA = "min-h-[72px] w-full resize-y rounded-lg border border-line bg-[var(--surface-2)] px-3 py-2 text-xs leading-relaxed text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-faint focus:border-primary/60 focus:ring-[3px] focus:ring-primary/15 disabled:opacity-50";

export type ExportScope = "session" | "selected";

function DialogShell({ open = true, onClose, title, description, pending, wide = true, cancelLabel = "取消", confirmLabel, confirmIcon, confirmDisabled, onConfirm, children }: {
  open?: boolean; onClose: () => void; title: string; description: string; pending: boolean; wide?: boolean; cancelLabel?: string;
  confirmLabel?: string; confirmIcon?: ReactNode; confirmDisabled?: boolean; onConfirm?: () => void; children?: ReactNode;
}) {
  const { t } = useI18n();
  return <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) onClose(); }}><DialogContent className={wide ? "max-h-[85vh] overflow-y-auto" : undefined}><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>{children}<DialogFooter><Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t(cancelLabel)}</Button>{onConfirm ? <Button size="sm" onClick={onConfirm} disabled={pending || confirmDisabled} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : confirmIcon}{confirmLabel}</Button> : null}</DialogFooter></DialogContent></Dialog>;
}

export function ExportDialogEx({ open, onClose, scope, onScopeChange, canExportSelected, selectedCount, config, onChange, pending, onConfirm }: {
  open: boolean; onClose: () => void; scope: ExportScope; onScopeChange: (scope: ExportScope) => void;
  canExportSelected: boolean; selectedCount: number; config: ExportConfig; onChange: (config: ExportConfig) => void; pending: boolean; onConfirm: () => void;
}) {
  const { t } = useI18n();
  const title = scope === "session" ? t("导出会话") : t("导出所选会话");
  const description = scope === "session" ? t("选择导出格式与内容变体，确认后会打开系统保存对话框。") : t("选择导出格式与内容变体，确认后会打开系统保存对话框，将所选会话导出为压缩包。");
  const scopeOptions = [{ value: "session" as const, label: t("当前会话") }, ...(canExportSelected ? [{ value: "selected" as const, label: t("所选会话") }] : [])];
  return (
    <DialogShell open={open} onClose={onClose} title={title} description={description} pending={pending} confirmLabel={t("导出")} confirmIcon={<Download aria-hidden="true" />} confirmDisabled={scope === "selected" && selectedCount === 0} onConfirm={onConfirm}>
      <div className="flex flex-col gap-3">
        <SegmentedField label={t("导出范围")} value={scope} options={scopeOptions} onChange={onScopeChange} disabled={pending} hint={scope === "selected" && selectedCount > 0 ? t("将导出所选的 {count} 个会话。", { count: selectedCount }) : undefined} />
        <div role="group" aria-label={t("导出格式")} className="grid gap-1.5 sm:grid-cols-2">{EXPORT_FORMAT_OPTIONS.map((option) => <button key={option.value} type="button" aria-label={t(option.label)} aria-pressed={option.value === config.format} disabled={pending} onClick={() => onChange({ ...config, format: option.value })} className={cn("flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50", option.value === config.format ? "border-primary/35 bg-accent-soft" : "border-line hover:bg-[var(--surface-2)]")}><span className="text-[12.5px] font-medium text-ink">{t(option.label)}</span><span className="text-[11px] leading-relaxed text-ink-muted">{t(option.hint)}</span></button>)}</div>
        <SegmentedField label={t("内容变体")} value={config.variant} options={EXPORT_VARIANT_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))} onChange={(variant) => onChange({ ...config, variant })} disabled={pending} />
      </div>
    </DialogShell>
  );
}

export function EditSegmentDialog({ segment, pending, onClose, onSave }: { segment: SubtitleSegment; pending: boolean; onClose: () => void; onSave: (patch: SegmentEditPatch) => void }) {
  const { t } = useI18n(), [original, setOriginal] = useState(segment.original), [translated, setTranslated] = useState(segment.translated ?? ""), [secondary, setSecondary] = useState(segment.translatedSecondary ?? ""), [extras, setExtras] = useState(segment.translatedExtra.join("\n"));
  useEffect(() => { setOriginal(segment.original); setTranslated(segment.translated ?? ""); setSecondary(segment.translatedSecondary ?? ""); setExtras(segment.translatedExtra.join("\n")); }, [segment]);
  const handleSave = () => onSave({ original: original.trim(), translated: translated.trim(), translatedSecondary: secondary.trim(), translatedExtra: extras.split("\n").map((line) => line.trim()).filter((line) => line.length > 0) });
  return (
    <DialogShell onClose={onClose} title={t("编辑字幕")} description={t("手工修改后该段会被标记为人工编辑，批量重译默认跳过，可勾选强制覆盖。")} pending={pending} confirmLabel={t("保存修改")} confirmIcon={<Check aria-hidden="true" />} confirmDisabled={original.trim().length === 0} onConfirm={handleSave}>
      <div className="flex flex-col gap-3">
        {([["edit-original", "原文", original, setOriginal], ["edit-translated", "译文", translated, setTranslated], ["edit-secondary", "次要译文（可选）", secondary, setSecondary], ["edit-extras", "额外译文（每行一个）", extras, setExtras]] as const).map(([id, label, value, setter]) => <div key={id} className="flex flex-col gap-1.5"><Label htmlFor={id}>{t(label)}</Label><textarea id={id} value={value} disabled={pending} onChange={(event) => setter(event.target.value)} className={TEXTAREA} /></div>)}
        <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("保存译文后会自动记住该译法，后续相同原文优先复用（可在翻译服务设置中管理译文偏好记忆）。")}</p>
      </div>
    </DialogShell>
  );
}
