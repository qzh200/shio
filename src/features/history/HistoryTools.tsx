import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query"; import { BookPlus, Check, Download, LoaderCircle, Mic2, RefreshCw, Sparkles, Trash2, X } from "lucide-react"; import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors"; import * as api from "@/lib/api/history"; import type { SegmentEditPatch } from "@/lib/api/history"; import { useI18n } from "@/lib/i18n"; import { LANGUAGES, languageLabel } from "@/lib/languages"; import { cn } from "@/lib/utils";
import type { Bookmark, GlossaryCandidate, SessionSummary, SubtitleSegment, VoiceprintInfo } from "@/types"; import { Badge } from "@/components/ui/badge"; import { Button } from "@/components/ui/button"; import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input"; import { Label } from "@/components/ui/label"; import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"; import { ConfirmDialog, Field } from "@/components/settings/fields"; import { SegmentedField } from "@/components/settings/SegmentedField";
import { EMPTY_FILTER, EXPORT_FORMAT_OPTIONS, EXPORT_VARIANT_OPTIONS, invalidateQueries, isFilterActive, toastError, toggleSet, useAppendGlossary, type ExportConfig, type HistoryFilterValue } from "./historyToolOptions";
const TEXTAREA = "min-h-[72px] w-full resize-y rounded-lg border border-line bg-[var(--surface-2)] px-3 py-2 text-xs leading-relaxed text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-faint focus:border-primary/60 focus:ring-[3px] focus:ring-primary/15 disabled:opacity-50", SPEAKER_SEGMENT_PAGE = 500, EMPTY_SPEAKERS: string[] = [];

export type ExportScope = "session" | "selected" | "library";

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
  const { t } = useI18n(), allowRange = scope === "session", invalidRange = allowRange && config.startSec.trim() !== "" && config.endSec.trim() !== "" && Number(config.endSec) <= Number(config.startSec);
  const title = scope === "session" ? t("导出会话") : scope === "selected" ? t("导出所选会话") : t("导出整库");
  const description = scope === "session" ? t("选择导出格式、内容变体与可选的时间范围，确认后会打开系统保存对话框。") : scope === "selected" ? t("选择导出格式与内容变体，确认后会打开系统保存对话框，将所选会话导出为压缩包。") : t("选择导出格式与内容变体，确认后会打开系统保存对话框，将全部会话导出为单个压缩包。");
  const scopeOptions = [{ value: "session" as const, label: t("当前会话") }, ...(canExportSelected ? [{ value: "selected" as const, label: t("所选会话") }] : []), { value: "library" as const, label: t("整个库") }];
  return (
    <DialogShell open={open} onClose={onClose} title={title} description={description} pending={pending} confirmLabel={t("导出")} confirmIcon={<Download aria-hidden="true" />} confirmDisabled={invalidRange || (scope === "selected" && selectedCount === 0)} onConfirm={onConfirm}>
      <div className="flex flex-col gap-3">
        <SegmentedField label={t("导出范围")} value={scope} options={scopeOptions} onChange={onScopeChange} disabled={pending} hint={scope === "selected" && selectedCount > 0 ? t("将导出所选的 {count} 个会话。", { count: selectedCount }) : undefined} />
        <div role="group" aria-label={t("导出格式")} className="grid gap-1.5 sm:grid-cols-2">{EXPORT_FORMAT_OPTIONS.map((option) => <button key={option.value} type="button" aria-label={t(option.label)} aria-pressed={option.value === config.format} disabled={pending} onClick={() => onChange({ ...config, format: option.value })} className={cn("flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50", option.value === config.format ? "border-primary/35 bg-accent-soft" : "border-line hover:bg-[var(--surface-2)]")}><span className="text-[12.5px] font-medium text-ink">{t(option.label)}</span><span className="text-[11px] leading-relaxed text-ink-muted">{t(option.hint)}</span></button>)}</div>
        <SegmentedField label={t("内容变体")} value={config.variant} options={EXPORT_VARIANT_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))} onChange={(variant) => onChange({ ...config, variant })} disabled={pending} />
        {allowRange ? <div className="grid gap-3 sm:grid-cols-2"><div className="flex flex-col gap-1.5"><Label htmlFor="export-start">{t("开始时间（秒，可选）")}</Label><Input id="export-start" type="number" min={0} step={0.1} value={config.startSec} disabled={pending} placeholder={t("从会话开始")} onChange={(event) => onChange({ ...config, startSec: event.target.value })} /></div><div className="flex flex-col gap-1.5"><Label htmlFor="export-end">{t("结束时间（秒，可选）")}</Label><Input id="export-end" type="number" min={0} step={0.1} value={config.endSec} disabled={pending} placeholder={t("到会话结束")} onChange={(event) => onChange({ ...config, endSec: event.target.value })} /></div>{invalidRange ? <p role="alert" className="text-[11.5px] text-destructive-text sm:col-span-2">{t("结束时间必须大于开始时间")}</p> : null}</div> : null}
      </div>
    </DialogShell>
  );
}

export function EditSegmentDialog({ segment, pending, onClose, onSave }: { segment: SubtitleSegment; pending: boolean; onClose: () => void; onSave: (patch: SegmentEditPatch) => void }) {
  const { t } = useI18n(), [original, setOriginal] = useState(segment.original), [translated, setTranslated] = useState(segment.translated ?? ""), [secondary, setSecondary] = useState(segment.translatedSecondary ?? ""), [extras, setExtras] = useState(segment.translatedExtra.join("\n")), [speaker, setSpeaker] = useState(segment.speaker ?? "");
  useEffect(() => { setOriginal(segment.original); setTranslated(segment.translated ?? ""); setSecondary(segment.translatedSecondary ?? ""); setExtras(segment.translatedExtra.join("\n")); setSpeaker(segment.speaker ?? ""); }, [segment]);
  const handleSave = () => onSave({ original: original.trim(), translated: translated.trim(), translatedSecondary: secondary.trim(), translatedExtra: extras.split("\n").map((line) => line.trim()).filter((line) => line.length > 0), speaker: speaker.trim() });
  return (
    <DialogShell onClose={onClose} title={t("编辑字幕")} description={t("手工修改后该段会被标记为人工编辑，批量重译默认跳过，可勾选强制覆盖。")} pending={pending} confirmLabel={t("保存修改")} confirmIcon={<Check aria-hidden="true" />} confirmDisabled={original.trim().length === 0} onConfirm={handleSave}>
      <div className="flex flex-col gap-3">
        {([["edit-original", "原文", original, setOriginal], ["edit-translated", "译文", translated, setTranslated], ["edit-secondary", "次要译文（可选）", secondary, setSecondary], ["edit-extras", "额外译文（每行一个）", extras, setExtras]] as const).map(([id, label, value, setter]) => <div key={id} className="flex flex-col gap-1.5"><Label htmlFor={id}>{t(label)}</Label><textarea id={id} value={value} disabled={pending} onChange={(event) => setter(event.target.value)} className={TEXTAREA} /></div>)}
        <div className="flex flex-col gap-1.5"><Label htmlFor="edit-speaker">{t("说话人（可选）")}</Label><Input id="edit-speaker" value={speaker} maxLength={60} disabled={pending} placeholder={t("说话人（可选）")} onChange={(event) => setSpeaker(event.target.value)} className="h-8 text-xs" /></div>
        <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("保存译文后会自动记住该译法，后续相同原文优先复用（可在翻译服务设置中管理译文偏好记忆）。")}</p>
      </div>
    </DialogShell>
  );
}

export function GlossaryCandidatesDialog({ sessionId, onClose }: { sessionId: number; onClose: () => void }) {
  const { t } = useI18n(), append = useAppendGlossary(), [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set()), [applying, setApplying] = useState(false);
  const query = useQuery({ queryKey: ["glossary-candidates", sessionId], queryFn: () => api.glossaryCandidates(sessionId, 100) }), candidates = query.data ?? [], keyOf = (candidate: GlossaryCandidate) => `${candidate.source}\u0000${candidate.target}`;
  const handleApply = async () => {
    if (applying) return;
    const lines = candidates.filter((candidate) => selected.has(keyOf(candidate))).map((candidate) => `${candidate.source} => ${candidate.target}`);
    setApplying(true); const ok = await append(lines); setApplying(false); if (ok) onClose();
  };
  return (
    <DialogShell onClose={onClose} title={t("提取术语候选")} description={t("来自人工编辑、重复出现或存在多种译法的字幕对；勾选后加入当前术语表。")} pending={applying} confirmLabel={t("加入术语表 ({count})", { count: selected.size })} confirmIcon={<BookPlus aria-hidden="true" />} confirmDisabled={selected.size === 0} onConfirm={() => void handleApply()}>
      {query.isLoading ? <p role="status" className="flex items-center gap-2 py-6 text-xs text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在分析字幕…")}</p>
        : query.isError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("提取术语候选失败"), error: toErrorMessage(query.error) })}</span><Button variant="outline" size="sm" onClick={() => void query.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
          : candidates.length === 0 ? <p className="py-6 text-center text-xs text-ink-muted">{t("该会话没有可提取的术语候选。")}</p> : <ul className="flex max-h-[42vh] flex-col gap-1 overflow-y-auto">{candidates.map((candidate) => { const key = keyOf(candidate); return <li key={key}><label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-line px-3 py-2 text-xs hover:bg-[var(--surface-2)]"><input type="checkbox" checked={selected.has(key)} onChange={() => setSelected((previous) => toggleSet(previous, key))} className="h-3.5 w-3.5 accent-[var(--primary)]" /><span className="min-w-0 flex-1 break-words text-ink">{candidate.source} <span className="text-ink-faint">→</span> {candidate.target}</span><Badge variant="outline">{t("出现 {count} 次", { count: candidate.count })}</Badge></label></li>; })}</ul>}
    </DialogShell>
  );
}

export function VoiceprintsDialog({ segments, onClose }: { segments: SubtitleSegment[]; onClose: () => void }) {
  const { t } = useI18n(), queryClient = useQueryClient(), [name, setName] = useState(""), [segmentId, setSegmentId] = useState<string>(segments[0] ? String(segments[0].id) : ""), [pending, setPending] = useState(false), [deleteTarget, setDeleteTarget] = useState<VoiceprintInfo | null>(null), [deletePending, setDeletePending] = useState(false);
  const listQuery = useQuery({ queryKey: ["voiceprints"], queryFn: api.listVoiceprints }), voiceprints = listQuery.data ?? [], candidates = segments.slice(-100).reverse();
  const handleRegister = async () => {
    const trimmed = name.trim(), id = Number(segmentId);
    if (pending || !trimmed || !Number.isFinite(id)) return;
    setPending(true);
    try { await api.registerVoiceprint(trimmed, id); toast.success(t("已注册声纹：{name}", { name: trimmed })); setName(""); invalidateQueries(queryClient, ["voiceprints"]); } catch (error) { toastError(t, "注册声纹失败", error); } finally { setPending(false); }
  };
  const handleDelete = async () => {
    if (!deleteTarget || deletePending) return;
    setDeletePending(true);
    try { await api.deleteVoiceprint(deleteTarget.id); toast.success(t("已删除声纹：{name}", { name: deleteTarget.name })); invalidateQueries(queryClient, ["voiceprints"]); setDeleteTarget(null); } catch (error) { toastError(t, "删除声纹失败", error); } finally { setDeletePending(false); }
  };
  return (
    <>
      <DialogShell onClose={onClose} title={t("声纹库")} description={t("从带说话人嵌入的字幕段注册声纹；开启说话人分离与声纹匹配后，后续会话会优先使用声纹名称。")} pending={pending || deletePending} cancelLabel="关闭">
        <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
          <p className="text-xs font-medium text-ink">{t("从字幕段注册")}</p>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
            <div className="flex flex-col gap-1.5"><Label htmlFor="voiceprint-segment">{t("字幕段")}</Label><Select value={segmentId} disabled={pending || candidates.length === 0} onValueChange={setSegmentId}><SelectTrigger id="voiceprint-segment" aria-label={t("字幕段")} className="h-8 text-xs"><SelectValue placeholder={t("选择字幕段")} /></SelectTrigger><SelectContent>{candidates.map((segment) => <SelectItem key={segment.id} value={String(segment.id)}>{(segment.speaker ? `${segment.speaker} · ` : "") + segment.original.slice(0, 24)}</SelectItem>)}</SelectContent></Select></div>
            <div className="flex flex-col gap-1.5"><Label htmlFor="voiceprint-name">{t("说话人名称")}</Label><Input id="voiceprint-name" value={name} maxLength={60} disabled={pending} placeholder={t("例如：Alice")} onChange={(event) => setName(event.target.value)} className="h-8 text-xs" /></div>
            <Button size="sm" onClick={() => void handleRegister()} disabled={pending || name.trim().length === 0 || candidates.length === 0} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Mic2 aria-hidden="true" />}{t("注册")}</Button>
          </div>
          {candidates.length === 0 ? <p className="text-[11.5px] text-ink-faint">{t("当前会话没有可用字幕段。")}</p> : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-medium text-ink">{t("已注册声纹")}</p>
          {listQuery.isLoading ? <p role="status" className="flex items-center gap-2 py-3 text-xs text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在加载声纹…")}</p>
            : listQuery.isError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("加载声纹失败"), error: toErrorMessage(listQuery.error) })}</span><Button variant="outline" size="sm" onClick={() => void listQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
              : voiceprints.length === 0 ? <p className="py-3 text-xs text-ink-faint">{t("还没有注册声纹。")}</p> : <ul className="flex flex-col gap-1">{voiceprints.map((voiceprint) => <li key={voiceprint.id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs"><span className="min-w-0 flex-1 truncate text-ink">{voiceprint.name}</span><span className="text-[11px] text-ink-faint">{t("样本 {count}", { count: voiceprint.samples })}</span><Button variant="ghost" size="icon-sm" aria-label={t("删除声纹 {name}", { name: voiceprint.name })} disabled={deletePending} onClick={() => setDeleteTarget(voiceprint)} className="text-ink-faint hover:bg-destructive/10 hover:text-destructive-text"><Trash2 aria-hidden="true" /></Button></li>)}</ul>}
        </div>
      </DialogShell>
      <ConfirmDialog open={deleteTarget !== null} title={t("删除声纹")} description={deleteTarget ? t("将删除声纹“{name}”及其全部样本，此操作不可撤销。", { name: deleteTarget.name }) : ""} confirmLabel={t("确认删除")} icon={Trash2} busy={deletePending} onCancel={() => { if (!deletePending) setDeleteTarget(null); }} onConfirm={handleDelete} />
    </>
  );
}

async function fetchSessionSpeakers(sessionId: number): Promise<string[]> {
  const speakers = new Set<string>(); let offset = 0;
  for (;;) { const rows = await api.sessionSegments(sessionId, SPEAKER_SEGMENT_PAGE, offset); for (const row of rows) if (row.speaker) speakers.add(row.speaker); if (rows.length < SPEAKER_SEGMENT_PAGE) break; offset += rows.length; }
  return [...speakers];
}

export function SpeakerRenameDialog({ sessionId, onClose }: { sessionId: number; onClose: () => void }) {
  const { t } = useI18n(), queryClient = useQueryClient(), speakersQuery = useQuery({ queryKey: ["session-speakers", sessionId], queryFn: () => fetchSessionSpeakers(sessionId) }), speakers = speakersQuery.data ?? EMPTY_SPEAKERS;
  const [from, setFrom] = useState(""), [to, setTo] = useState(""), [pending, setPending] = useState(false);
  useEffect(() => { if (from === "" && speakers.length > 0) setFrom(speakers[0]); }, [from, speakers]);
  const handleRename = async () => {
    const next = to.trim();
    if (pending || !from || !next) return;
    setPending(true);
    try { const count = await api.renameSpeaker(sessionId, from, next); toast.success(t("已重命名 {count} 条字幕的说话人", { count })); invalidateQueries(queryClient, ["session-segments", sessionId], ["sessions"]); onClose(); } catch (error) { toastError(t, "重命名说话人失败", error); } finally { setPending(false); }
  };
  return (
    <DialogShell wide={false} onClose={onClose} title={t("重命名说话人")} description={t("把该会话中的某个说话人标签统一改为新名称，可用于对应已注册的声纹名称。")} pending={pending} confirmLabel={t("确认重命名")} confirmDisabled={speakersQuery.isLoading || speakers.length === 0 || !from || to.trim().length === 0} onConfirm={() => void handleRename()}>
      {speakersQuery.isLoading ? <p role="status" className="flex items-center gap-2 py-3 text-xs text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在加载说话人…")}</p>
        : speakersQuery.isError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("加载说话人失败"), error: toErrorMessage(speakersQuery.error) })}</span><Button variant="outline" size="sm" onClick={() => void speakersQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
          : speakers.length === 0 ? <p className="text-xs text-ink-muted">{t("该会话没有说话人标签。")}</p> : <div className="grid gap-3 sm:grid-cols-2"><div className="flex flex-col gap-1.5"><Label htmlFor="speaker-from">{t("原说话人")}</Label><Select value={from} disabled={pending} onValueChange={setFrom}><SelectTrigger id="speaker-from" aria-label={t("原说话人")} className="h-8 text-xs"><SelectValue placeholder={t("选择说话人")} /></SelectTrigger><SelectContent>{speakers.map((speaker) => <SelectItem key={speaker} value={speaker}>{speaker}</SelectItem>)}</SelectContent></Select></div><div className="flex flex-col gap-1.5"><Label htmlFor="speaker-to">{t("新名称")}</Label><Input id="speaker-to" value={to} maxLength={60} disabled={pending} placeholder={t("输入新名称")} onChange={(event) => setTo(event.target.value)} className="h-8 text-xs" /></div></div>}
    </DialogShell>
  );
}

export function FindReplaceDialog({ sessionId, onClose }: { sessionId: number; onClose: () => void }) {
  const { t } = useI18n(), queryClient = useQueryClient(), [query, setQuery] = useState(""), [replacement, setReplacement] = useState(""), [fields, setFields] = useState<"original" | "translated" | "both">("both"), [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null);
  const handleConfirm = async () => {
    const needle = query.trim();
    if (!needle || pending) return;
    setPending(true); setError(null);
    try { const count = await api.replaceInSession(sessionId, needle, replacement, fields); toast.success(t("已替换 {count} 段字幕", { count })); invalidateQueries(queryClient, ["session-segments", sessionId], ["history-search"], ["sessions"]); onClose(); } catch (err) { setError(toErrorMessage(err)); } finally { setPending(false); }
  };
  return (
    <DialogShell wide={false} onClose={onClose} title={t("查找替换")} description={t("在当前会话的字幕中查找文本并批量替换，此操作不可撤销。")} pending={pending} confirmLabel={t("替换")} confirmDisabled={query.trim().length === 0} onConfirm={() => void handleConfirm()}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5"><Label htmlFor="replace-query">{t("查找")}</Label><Input id="replace-query" autoFocus value={query} disabled={pending} onChange={(event) => setQuery(event.target.value)} className="h-8 text-xs" /></div>
        <div className="flex flex-col gap-1.5"><Label htmlFor="replace-value">{t("替换为")}</Label><Input id="replace-value" value={replacement} disabled={pending} onChange={(event) => setReplacement(event.target.value)} className="h-8 text-xs" /></div>
        <SegmentedField label={t("范围")} value={fields} options={[{ value: "original", label: t("原文") }, { value: "translated", label: t("译文") }, { value: "both", label: t("两者") }]} onChange={setFields} disabled={pending} />
        {error ? <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs leading-relaxed text-destructive-text">{error}</div> : null}
      </div>
    </DialogShell>
  );
}

export function SessionTagsDialog({ count, pending, onClose, onConfirm }: { count: number; pending: boolean; onClose: () => void; onConfirm: (tags: string[]) => void }) {
  const { t } = useI18n(), [value, setValue] = useState(""), uniqueTags = [...new Set(value.split(/[,，]/).map((tag) => tag.trim()).filter((tag) => tag.length > 0))];
  return <DialogShell wide={false} onClose={onClose} title={t("设置标签")} description={t("为所选 {count} 个会话设置标签（用逗号分隔），将覆盖原有标签。", { count })} pending={pending} confirmLabel={t("保存标签")} confirmDisabled={uniqueTags.length === 0} onConfirm={() => onConfirm(uniqueTags)}><div className="flex flex-col gap-1.5"><Label htmlFor="batch-tags">{t("标签（逗号分隔）")}</Label><Input id="batch-tags" autoFocus value={value} maxLength={200} disabled={pending} placeholder={t("例如：会议, 重要")} onChange={(event) => setValue(event.target.value)} className="h-8 text-xs" /></div></DialogShell>;
}

export function MergeDialog({ count, pending, onClose, onConfirm }: { count: number; pending: boolean; onClose: () => void; onConfirm: (title: string | null) => void }) {
  const { t } = useI18n(), [title, setTitle] = useState("");
  return <DialogShell wide={false} onClose={onClose} title={t("合并会话")} description={t("将所选 {count} 个会话按时间顺序合并为一个会话：字幕按时间重排并消除重叠，标签与书签一并合并。", { count })} pending={pending} confirmLabel={t("确认合并")} onConfirm={() => onConfirm(title.trim() || null)}><div className="flex flex-col gap-1.5"><Label htmlFor="merge-title">{t("合并后标题（可选）")}</Label><Input id="merge-title" value={title} maxLength={80} disabled={pending} placeholder={t("留空沿用第一个会话的标题")} onChange={(event) => setTitle(event.target.value)} className="h-8 text-xs" /></div></DialogShell>;
}

export function SessionBookmarks({ sessionId, onJump }: { sessionId: number; onJump: (tsMs: number) => void }) {
  const { t } = useI18n(), queryClient = useQueryClient(), [deletingId, setDeletingId] = useState<number | null>(null), query = useQuery({ queryKey: ["bookmarks", sessionId], queryFn: () => api.listBookmarks(sessionId) }), bookmarks = query.data ?? [];
  const handleDelete = async (bookmark: Bookmark) => {
    if (deletingId !== null) return;
    setDeletingId(bookmark.id);
    try { await api.deleteBookmark(bookmark.id); invalidateQueries(queryClient, ["bookmarks", sessionId]); } catch (error) { toastError(t, "删除书签失败", error); } finally { setDeletingId(null); }
  };
  if (query.isLoading) return <p role="status" data-testid="session-bookmarks" className="flex items-center gap-2 text-[11px] text-ink-faint"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />{t("正在加载书签…")}</p>;
  if (query.isError) return <div role="alert" className="flex flex-wrap items-center gap-2 text-[11px] text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("加载书签失败"), error: toErrorMessage(query.error) })}</span><Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={() => void query.refetch()}>{t("重试")}</Button></div>;
  if (bookmarks.length === 0) return null;
  return (
    <div data-testid="session-bookmarks" className="flex flex-wrap items-center gap-1.5"><span className="text-[11px] font-medium text-ink-faint">{t("书签")}</span>
      {bookmarks.map((bookmark) => <span key={bookmark.id} className="inline-flex items-center gap-1 rounded-md border border-line-strong bg-[var(--surface-2)] px-2 py-0.5 text-[11.5px] text-ink"><button type="button" className="max-w-[180px] truncate hover:text-primary" title={bookmark.label} onClick={() => onJump(bookmark.tsMs)}>{bookmark.label}</button><button type="button" aria-label={t("删除书签 {label}", { label: bookmark.label })} disabled={deletingId !== null} aria-busy={deletingId === bookmark.id} className="rounded p-0.5 text-ink-faint hover:text-destructive-text disabled:opacity-40" onClick={() => void handleDelete(bookmark)}>{deletingId === bookmark.id ? <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" /> : <X className="h-3 w-3" aria-hidden="true" />}</button></span>)}
    </div>
  );
}

export function SummaryPanel({ session, onClose }: { session: SessionSummary; onClose: () => void }) {
  const { t } = useI18n(), queryClient = useQueryClient(), [generated, setGenerated] = useState<string | null>(null), [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null), summaryText = generated ?? (session.summary?.trim() || null);
  useEffect(() => { setGenerated(null); setError(null); }, [session.id]);
  const handleGenerate = async () => {
    if (pending) return;
    setPending(true); setError(null);
    try { const next = await api.summarizeSession(session.id); setGenerated(next.summary); invalidateQueries(queryClient, ["sessions"], ["history-search"]); toast.success(t("已生成会话摘要")); } catch (err) { setError(toErrorMessage(err)); } finally { setPending(false); }
  };
  return (
    <div data-testid="session-summary-panel" className="flex flex-col gap-2 rounded-xl border border-line bg-[var(--surface-2)] px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="flex items-center gap-1.5 text-xs font-medium text-ink"><Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />{t("会话摘要")}</span><div className="flex items-center gap-1.5"><Button variant="outline" size="sm" onClick={() => void handleGenerate()} disabled={pending} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}{summaryText ? t("重新生成摘要") : t("生成摘要")}</Button><Button variant="ghost" size="icon-sm" aria-label={t("关闭摘要")} onClick={onClose} className="text-ink-faint hover:text-ink"><X aria-hidden="true" /></Button></div></div>
      {error ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("生成摘要失败"), error })}</span><Button variant="outline" size="sm" onClick={() => void handleGenerate()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div> : null}
      {summaryText ? <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">{summaryText}</p> : <p className="text-[11.5px] text-ink-faint">{t("使用当前 LLM 翻译配置生成会话摘要。")}</p>}
    </div>
  );
}

export function HistoryFilterPanel({ value, onChange, tags, tagsLoading, tagsError, onRetryTags }: {
  value: HistoryFilterValue; onChange: (value: HistoryFilterValue) => void; tags: string[]; tagsLoading: boolean; tagsError: unknown; onRetryTags: () => void;
}) {
  const { t } = useI18n();
  return (
    <div id="history-filter-panel" className="flex flex-col gap-2.5 border-t border-line px-3 pb-3 pt-2.5">
      <div className="flex items-center justify-between gap-2"><span className="text-[11px] font-medium text-ink-faint">{t("筛选")}</span>{isFilterActive(value) ? <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] text-ink-muted" onClick={() => onChange(EMPTY_FILTER)}>{t("清除筛选")}</Button> : null}</div>
      <div className="grid grid-cols-2 gap-2">
        <Field id="history-filter-tag" label={t("标签")}><Select value={value.tag || "all"} disabled={tagsLoading} onValueChange={(next) => onChange({ ...value, tag: next === "all" ? "" : next })}><SelectTrigger id="history-filter-tag" aria-label={t("按标签筛选")} className="h-8 text-xs"><SelectValue placeholder={tagsLoading ? t("正在加载标签…") : t("全部标签")} /></SelectTrigger><SelectContent><SelectItem value="all">{t("全部标签")}</SelectItem>{tags.map((tag) => <SelectItem key={tag} value={tag}>{tag}</SelectItem>)}</SelectContent></Select></Field>
        <Field id="history-filter-language" label={t("语言")}><Select value={value.language || "all"} onValueChange={(next) => onChange({ ...value, language: next === "all" ? "" : next })}><SelectTrigger id="history-filter-language" aria-label={t("按语言筛选")} className="h-8 text-xs"><SelectValue placeholder={t("全部语言")} /></SelectTrigger><SelectContent><SelectItem value="all">{t("全部语言")}</SelectItem>{LANGUAGES.map((language) => <SelectItem key={language.code} value={language.code}>{languageLabel(language.code)}</SelectItem>)}</SelectContent></Select></Field>
        <Field id="history-filter-from" label={t("开始日期")}><Input id="history-filter-from" type="date" value={value.from} onChange={(event) => onChange({ ...value, from: event.target.value })} className="h-8 text-xs" /></Field>
        <Field id="history-filter-to" label={t("结束日期")}><Input id="history-filter-to" type="date" value={value.to} onChange={(event) => onChange({ ...value, to: event.target.value })} className="h-8 text-xs" /></Field>
        <Field id="history-filter-speaker" label={t("说话人")} className="col-span-2"><Input id="history-filter-speaker" value={value.speaker} placeholder={t("按说话人筛选")} onChange={(event) => onChange({ ...value, speaker: event.target.value })} className="h-8 text-xs" /></Field>
      </div>
      {tagsError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("加载标签失败"), error: toErrorMessage(tagsError) })}</span><Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]" onClick={onRetryTags}>{t("重试")}</Button></div> : null}
    </div>
  );
}

export function TagEditor({ sessionId, tags }: { sessionId: number; tags: string[] }) {
  const { t } = useI18n(), queryClient = useQueryClient(), [draft, setDraft] = useState(""), [pending, setPending] = useState(false);
  const save = async (next: string[]) => { setPending(true); try { await api.setSessionTags(sessionId, next); invalidateQueries(queryClient, ["sessions"], ["history-search"], ["tags"]); } catch (error) { toastError(t, "更新标签失败", error); } finally { setPending(false); } };
  const addTag = () => { const tag = draft.trim().slice(0, 32); if (!tag || tags.includes(tag)) { setDraft(""); return; } setDraft(""); void save([...tags, tag]); };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {tags.map((tag) => <span key={tag} className="inline-flex items-center gap-1 rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 text-[11px] text-ink-muted">{tag}<button type="button" disabled={pending} aria-label={t("移除标签 {tag}", { tag })} className="rounded p-0.5 text-ink-faint hover:text-ink disabled:opacity-50" onClick={() => void save(tags.filter((item) => item !== tag))}><X className="h-3 w-3" aria-hidden="true" /></button></span>)}
      <Input value={draft} disabled={pending} maxLength={32} aria-label={t("添加标签")} placeholder={t("添加标签…")} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addTag(); } }} onBlur={addTag} className="h-6 w-24 rounded-md border-dashed bg-transparent px-1.5 text-[11px]" />
    </div>
  );
}
