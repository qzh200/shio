import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookPlus, Check, Download, LoaderCircle, Mic2, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import * as api from "@/lib/api/history";
import type { SegmentEditPatch } from "@/lib/api/history";
import { useI18n } from "@/lib/i18n";
import { LANGUAGES, languageLabel } from "@/lib/languages";
import { cn } from "@/lib/utils";
import type { Bookmark, GlossaryCandidate, SessionSummary, SubtitleSegment, SummaryResult, VoiceprintInfo } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EXPORT_FORMAT_OPTIONS, EXPORT_VARIANT_OPTIONS, useAppendGlossary, type ExportConfig } from "./historyToolOptions";
const TEXTAREA = "min-h-[72px] w-full resize-y rounded-lg border border-line bg-[var(--surface-2)] px-3 py-2 text-xs leading-relaxed text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-faint focus:border-primary/60 focus:ring-[3px] focus:ring-primary/15 disabled:opacity-50";

export function ExportDialogEx({ open, onClose, config, onChange, pending, onConfirm, title, description, allowRange }: {
  open: boolean; onClose: () => void; config: ExportConfig; onChange: (config: ExportConfig) => void; pending: boolean; onConfirm: () => void;
  title?: string; description?: string; allowRange: boolean;
}) {
  const { t } = useI18n();
  const invalidRange = allowRange && config.startSec.trim() !== "" && config.endSec.trim() !== "" && Number(config.endSec) <= Number(config.startSec);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{title ?? t("导出会话")}</DialogTitle><DialogDescription>{description ?? t("选择导出格式、内容变体与可选的时间范围，确认后会打开系统保存对话框。")}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-3">
          <div role="group" aria-label={t("导出格式")} className="grid gap-1.5 sm:grid-cols-2">
            {EXPORT_FORMAT_OPTIONS.map((option) => (
              <button key={option.value} type="button" aria-label={t(option.label)} aria-pressed={option.value === config.format} disabled={pending} onClick={() => onChange({ ...config, format: option.value })} className={cn("flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left outline-none transition-[background-color,border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-50", option.value === config.format ? "border-primary/35 bg-accent-soft" : "border-line hover:bg-[var(--surface-2)]")}>
                <span className="text-[12.5px] font-medium text-ink">{t(option.label)}</span><span className="text-[11px] leading-relaxed text-ink-muted">{t(option.hint)}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>{t("内容变体")}</Label>
            <div role="group" aria-label={t("内容变体")} className="segmented w-fit">{EXPORT_VARIANT_OPTIONS.map((option) => <button key={option.value} type="button" aria-pressed={config.variant === option.value} disabled={pending} onClick={() => onChange({ ...config, variant: option.value })} className="segmented-item">{t(option.label)}</button>)}</div>
          </div>
          {allowRange ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5"><Label htmlFor="export-start">{t("开始时间（秒，可选）")}</Label><Input id="export-start" type="number" min={0} step={0.1} value={config.startSec} disabled={pending} placeholder={t("从会话开始")} onChange={(event) => onChange({ ...config, startSec: event.target.value })} /></div>
              <div className="flex flex-col gap-1.5"><Label htmlFor="export-end">{t("结束时间（秒，可选）")}</Label><Input id="export-end" type="number" min={0} step={0.1} value={config.endSec} disabled={pending} placeholder={t("到会话结束")} onChange={(event) => onChange({ ...config, endSec: event.target.value })} /></div>
              {invalidRange ? <p role="alert" className="text-[11.5px] text-destructive-text sm:col-span-2">{t("结束时间必须大于开始时间")}</p> : null}
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t("取消")}</Button>
          <Button size="sm" onClick={onConfirm} disabled={pending || invalidRange} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}{t("导出")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function EditSegmentDialog({ segment, pending, onClose, onSave }: { segment: SubtitleSegment; pending: boolean; onClose: () => void; onSave: (patch: SegmentEditPatch) => void }) {
  const { t } = useI18n();
  const [original, setOriginal] = useState(segment.original);
  const [translated, setTranslated] = useState(segment.translated ?? "");
  const [secondary, setSecondary] = useState(segment.translatedSecondary ?? "");
  const [extras, setExtras] = useState(segment.translatedExtra.join("\n"));
  const [speaker, setSpeaker] = useState(segment.speaker ?? "");
  useEffect(() => {
    setOriginal(segment.original);
    setTranslated(segment.translated ?? "");
    setSecondary(segment.translatedSecondary ?? "");
    setExtras(segment.translatedExtra.join("\n"));
    setSpeaker(segment.speaker ?? "");
  }, [segment]);
  const handleSave = () => {
    const extraLines = extras.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    onSave({
      original: original.trim(),
      translated: translated.trim(),
      translatedSecondary: secondary.trim(),
      translatedExtra: extraLines,
      speaker: speaker.trim(),
    });
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{t("编辑字幕")}</DialogTitle><DialogDescription>{t("手工修改后该段会被标记为人工编辑，批量重译默认跳过，可勾选强制覆盖。")}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5"><Label htmlFor="edit-original">{t("原文")}</Label><textarea id="edit-original" value={original} disabled={pending} onChange={(event) => setOriginal(event.target.value)} className={TEXTAREA} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="edit-translated">{t("译文")}</Label><textarea id="edit-translated" value={translated} disabled={pending} onChange={(event) => setTranslated(event.target.value)} className={TEXTAREA} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="edit-secondary">{t("次要译文（可选）")}</Label><textarea id="edit-secondary" value={secondary} disabled={pending} onChange={(event) => setSecondary(event.target.value)} className={TEXTAREA} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="edit-extras">{t("额外译文（每行一个）")}</Label><textarea id="edit-extras" value={extras} disabled={pending} onChange={(event) => setExtras(event.target.value)} className={TEXTAREA} /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="edit-speaker">{t("说话人（可选）")}</Label><Input id="edit-speaker" value={speaker} maxLength={60} disabled={pending} placeholder={t("说话人（可选）")} onChange={(event) => setSpeaker(event.target.value)} className="h-8 text-xs" /></div>
          <p className="text-[11.5px] leading-relaxed text-ink-faint">{t("保存译文后会自动记住该译法，后续相同原文优先复用（可在翻译服务设置中管理译文偏好记忆）。")}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t("取消")}</Button>
          <Button size="sm" onClick={handleSave} disabled={pending || original.trim().length === 0} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Check aria-hidden="true" />}{t("保存修改")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


export function GlossaryCandidatesDialog({ sessionId, onClose }: { sessionId: number; onClose: () => void }) {
  const { t } = useI18n();
  const append = useAppendGlossary();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [applying, setApplying] = useState(false);
  const query = useQuery({ queryKey: ["glossary-candidates", sessionId], queryFn: () => api.glossaryCandidates(sessionId, 100) });
  const candidates = query.data ?? [];
  const keyOf = (candidate: GlossaryCandidate) => `${candidate.source}\u0000${candidate.target}`;
  const toggle = (candidate: GlossaryCandidate) => {
    const key = keyOf(candidate);
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const handleApply = async () => {
    const lines = candidates.filter((candidate) => selected.has(keyOf(candidate))).map((candidate) => `${candidate.source} => ${candidate.target}`);
    setApplying(true);
    const ok = await append(lines);
    setApplying(false);
    if (ok) onClose();
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !applying) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{t("提取术语候选")}</DialogTitle><DialogDescription>{t("来自人工编辑、重复出现或存在多种译法的字幕对；勾选后加入当前术语表。")}</DialogDescription></DialogHeader>
        {query.isLoading ? <p role="status" className="flex items-center gap-2 py-6 text-xs text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在分析字幕…")}</p>
          : query.isError ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("提取术语候选失败"), error: toErrorMessage(query.error) })}</span><Button variant="outline" size="sm" onClick={() => void query.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
          ) : candidates.length === 0 ? <p className="py-6 text-center text-xs text-ink-muted">{t("该会话没有可提取的术语候选。")}</p> : (
            <ul className="flex max-h-[42vh] flex-col gap-1 overflow-y-auto">
              {candidates.map((candidate) => {
                const key = keyOf(candidate);
                const checked = selected.has(key);
                return (
                  <li key={key}>
                    <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-line px-3 py-2 text-xs hover:bg-[var(--surface-2)]">
                      <input type="checkbox" checked={checked} onChange={() => toggle(candidate)} className="h-3.5 w-3.5 accent-[var(--primary)]" />
                      <span className="min-w-0 flex-1 break-words text-ink">{candidate.source} <span className="text-ink-faint">→</span> {candidate.target}</span>
                      <Badge variant="outline">{t("出现 {count} 次", { count: candidate.count })}</Badge>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={applying}>{t("取消")}</Button>
          <Button size="sm" onClick={() => void handleApply()} disabled={applying || selected.size === 0} aria-busy={applying}>{applying ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <BookPlus aria-hidden="true" />}{t("加入术语表 ({count})", { count: selected.size })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function VoiceprintsDialog({ segments, onClose }: { segments: SubtitleSegment[]; onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [segmentId, setSegmentId] = useState<string>(segments[0] ? String(segments[0].id) : "");
  const [pending, setPending] = useState(false);
  const listQuery = useQuery({ queryKey: ["voiceprints"], queryFn: api.listVoiceprints });
  const voiceprints = listQuery.data ?? [];
  const candidates = segments.slice(-100).reverse();
  const handleRegister = async () => {
    const trimmed = name.trim();
    const id = Number(segmentId);
    if (!trimmed || !Number.isFinite(id)) return;
    setPending(true);
    try {
      await api.registerVoiceprint(trimmed, id);
      toast.success(t("已注册声纹：{name}", { name: trimmed }));
      setName("");
      void queryClient.invalidateQueries({ queryKey: ["voiceprints"] });
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("注册声纹失败"), error: toErrorMessage(error) }));
    } finally { setPending(false); }
  };
  const handleDelete = async (voiceprint: VoiceprintInfo) => {
    try {
      await api.deleteVoiceprint(voiceprint.id);
      toast.success(t("已删除声纹：{name}", { name: voiceprint.name }));
      void queryClient.invalidateQueries({ queryKey: ["voiceprints"] });
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("删除声纹失败"), error: toErrorMessage(error) }));
    }
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{t("声纹库")}</DialogTitle><DialogDescription>{t("从带说话人嵌入的字幕段注册声纹；开启说话人分离与声纹匹配后，后续会话会优先使用声纹名称。")}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
          <p className="text-xs font-medium text-ink">{t("从字幕段注册")}</p>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
            <div className="flex flex-col gap-1.5"><Label htmlFor="voiceprint-segment">{t("字幕段")}</Label>
              <Select value={segmentId} disabled={pending || candidates.length === 0} onValueChange={setSegmentId}>
                <SelectTrigger id="voiceprint-segment" aria-label={t("字幕段")} className="h-8 text-xs"><SelectValue placeholder={t("选择字幕段")} /></SelectTrigger>
                <SelectContent>{candidates.map((segment) => <SelectItem key={segment.id} value={String(segment.id)}>{(segment.speaker ? `${segment.speaker} · ` : "") + segment.original.slice(0, 24)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5"><Label htmlFor="voiceprint-name">{t("说话人名称")}</Label><Input id="voiceprint-name" value={name} maxLength={60} disabled={pending} placeholder={t("例如：Alice")} onChange={(event) => setName(event.target.value)} className="h-8 text-xs" /></div>
            <Button size="sm" onClick={() => void handleRegister()} disabled={pending || name.trim().length === 0 || candidates.length === 0} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Mic2 aria-hidden="true" />}{t("注册")}</Button>
          </div>
          {candidates.length === 0 ? <p className="text-[11.5px] text-ink-faint">{t("当前会话没有可用字幕段。")}</p> : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-medium text-ink">{t("已注册声纹")}</p>
          {listQuery.isLoading ? <p role="status" className="flex items-center gap-2 py-3 text-xs text-ink-muted"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{t("正在加载声纹…")}</p>
            : listQuery.isError ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("加载声纹失败"), error: toErrorMessage(listQuery.error) })}</span><Button variant="outline" size="sm" onClick={() => void listQuery.refetch()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div>
              : voiceprints.length === 0 ? <p className="py-3 text-xs text-ink-faint">{t("还没有注册声纹。")}</p> : (
                <ul className="flex flex-col gap-1">
                  {voiceprints.map((voiceprint) => (
                    <li key={voiceprint.id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs">
                      <span className="min-w-0 flex-1 truncate text-ink">{voiceprint.name}</span>
                      <span className="text-[11px] text-ink-faint">{t("样本 {count}", { count: voiceprint.samples })}</span>
                      <Button variant="ghost" size="icon-sm" aria-label={t("删除声纹 {name}", { name: voiceprint.name })} onClick={() => void handleDelete(voiceprint)} className="text-ink-faint hover:bg-destructive/10 hover:text-destructive-text"><Trash2 aria-hidden="true" /></Button>
                    </li>
                  ))}
                </ul>
              )}
        </div>
        <DialogFooter><Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t("关闭")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SpeakerRenameDialog({ sessionId, speakers, onClose }: { sessionId: number; speakers: string[]; onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [from, setFrom] = useState(speakers[0] ?? "");
  const [to, setTo] = useState("");
  const [pending, setPending] = useState(false);
  const handleRename = async () => {
    const next = to.trim();
    if (!from || !next) return;
    setPending(true);
    try {
      const count = await api.renameSpeaker(sessionId, from, next);
      toast.success(t("已重命名 {count} 条字幕的说话人", { count }));
      void queryClient.invalidateQueries({ queryKey: ["session-segments", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      onClose();
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("重命名说话人失败"), error: toErrorMessage(error) }));
    } finally { setPending(false); }
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t("重命名说话人")}</DialogTitle><DialogDescription>{t("把该会话中的某个说话人标签统一改为新名称，可用于对应已注册的声纹名称。")}</DialogDescription></DialogHeader>
        {speakers.length === 0 ? <p className="text-xs text-ink-muted">{t("该会话没有说话人标签。")}</p> : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5"><Label htmlFor="speaker-from">{t("原说话人")}</Label>
              <Select value={from} disabled={pending} onValueChange={setFrom}>
                <SelectTrigger id="speaker-from" aria-label={t("原说话人")} className="h-8 text-xs"><SelectValue placeholder={t("选择说话人")} /></SelectTrigger>
                <SelectContent>{speakers.map((speaker) => <SelectItem key={speaker} value={speaker}>{speaker}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5"><Label htmlFor="speaker-to">{t("新名称")}</Label><Input id="speaker-to" value={to} maxLength={60} disabled={pending} placeholder={t("输入新名称")} onChange={(event) => setTo(event.target.value)} className="h-8 text-xs" /></div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t("取消")}</Button>
          <Button size="sm" onClick={() => void handleRename()} disabled={pending || speakers.length === 0 || !from || to.trim().length === 0} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("确认重命名")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function FindReplaceDialog({ sessionId, onClose }: { sessionId: number; onClose: () => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [fields, setFields] = useState<"original" | "translated" | "both">("both");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handleConfirm = async () => {
    const needle = query.trim();
    if (!needle || pending) return;
    setPending(true);
    setError(null);
    try {
      const count = await api.replaceInSession(sessionId, needle, replacement, fields);
      toast.success(t("已替换 {count} 段字幕", { count }));
      void queryClient.invalidateQueries({ queryKey: ["session-segments", sessionId] });
      void queryClient.invalidateQueries({ queryKey: ["history-search"] });
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      onClose();
    } catch (err) {
      setError(toErrorMessage(err));
      toast.error(t("{prefix}：{error}", { prefix: t("替换失败"), error: toErrorMessage(err) }));
    } finally { setPending(false); }
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t("查找替换")}</DialogTitle><DialogDescription>{t("在当前会话的字幕中查找文本并批量替换，此操作不可撤销。")}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5"><Label htmlFor="replace-query">{t("查找")}</Label><Input id="replace-query" autoFocus value={query} disabled={pending} onChange={(event) => setQuery(event.target.value)} className="h-8 text-xs" /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="replace-value">{t("替换为")}</Label><Input id="replace-value" value={replacement} disabled={pending} onChange={(event) => setReplacement(event.target.value)} className="h-8 text-xs" /></div>
          <div className="flex flex-col gap-1.5"><Label>{t("范围")}</Label>
            <div role="group" aria-label={t("范围")} className="segmented w-fit">
              {(["original", "translated", "both"] as const).map((option) => (
                <button key={option} type="button" aria-pressed={fields === option} disabled={pending} onClick={() => setFields(option)} className="segmented-item">{t(option === "original" ? "原文" : option === "translated" ? "译文" : "两者")}</button>
              ))}
            </div>
          </div>
          {error ? <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs leading-relaxed text-destructive-text">{error}</div> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t("取消")}</Button>
          <Button size="sm" onClick={() => void handleConfirm()} disabled={pending || query.trim().length === 0} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("替换")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SessionTagsDialog({ count, pending, onClose, onConfirm }: { count: number; pending: boolean; onClose: () => void; onConfirm: (tags: string[]) => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const uniqueTags = [...new Set(value.split(/[,，]/).map((tag) => tag.trim()).filter((tag) => tag.length > 0))];
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t("设置标签")}</DialogTitle><DialogDescription>{t("为所选 {count} 个会话设置标签（用逗号分隔），将覆盖原有标签。", { count })}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="batch-tags">{t("标签（逗号分隔）")}</Label>
          <Input id="batch-tags" autoFocus value={value} maxLength={200} disabled={pending} placeholder={t("例如：会议, 重要")} onChange={(event) => setValue(event.target.value)} className="h-8 text-xs" />
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t("取消")}</Button>
          <Button size="sm" onClick={() => onConfirm(uniqueTags)} disabled={pending || uniqueTags.length === 0} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("保存标签")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MergeDialog({ count, pending, onClose, onConfirm }: { count: number; pending: boolean; onClose: () => void; onConfirm: (title: string | null) => void }) {
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{t("合并会话")}</DialogTitle><DialogDescription>{t("将所选 {count} 个会话按时间顺序合并为一个会话：字幕按时间重排并消除重叠，标签与书签一并合并。", { count })}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-1.5"><Label htmlFor="merge-title">{t("合并后标题（可选）")}</Label><Input id="merge-title" value={title} maxLength={80} disabled={pending} placeholder={t("留空沿用第一个会话的标题")} onChange={(event) => setTitle(event.target.value)} className="h-8 text-xs" /></div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={pending}>{t("取消")}</Button>
          <Button size="sm" onClick={() => onConfirm(title.trim() || null)} disabled={pending} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : null}{t("确认合并")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SessionBookmarks({ sessionId, onJump }: { sessionId: number; onJump: (tsMs: number) => void }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["bookmarks", sessionId], queryFn: () => api.listBookmarks(sessionId) });
  const bookmarks = query.data ?? [];
  const handleDelete = async (bookmark: Bookmark) => {
    try {
      await api.deleteBookmark(bookmark.id);
      void queryClient.invalidateQueries({ queryKey: ["bookmarks", sessionId] });
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("删除书签失败"), error: toErrorMessage(error) }));
    }
  };
  if (query.isLoading || bookmarks.length === 0) return null;
  return (
    <div data-testid="session-bookmarks" className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-medium text-ink-faint">{t("书签")}</span>
      {bookmarks.map((bookmark) => (
        <span key={bookmark.id} className="inline-flex items-center gap-1 rounded-md border border-line-strong bg-[var(--surface-2)] px-2 py-0.5 text-[11.5px] text-ink">
          <button type="button" className="max-w-[180px] truncate hover:text-primary" title={bookmark.label} onClick={() => onJump(bookmark.tsMs)}>{bookmark.label}</button>
          <button type="button" aria-label={t("删除书签 {label}", { label: bookmark.label })} className="rounded p-0.5 text-ink-faint hover:text-destructive-text" onClick={() => void handleDelete(bookmark)}><X className="h-3 w-3" aria-hidden="true" /></button>
        </span>
      ))}
    </div>
  );
}

export function SummaryPanel({ session }: { session: SessionSummary }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [result, setResult] = useState<SummaryResult | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stored = session.summary?.trim() || null;
  const summaryText = result?.summary ?? stored;
  useEffect(() => { setResult(null); setError(null); }, [session.id]);
  const handleGenerate = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const next = await api.summarizeSession(session.id);
      setResult(next);
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["history-search"] });
      toast.success(t("已生成会话摘要"));
    } catch (err) {
      setError(toErrorMessage(err));
    } finally { setPending(false); }
  };
  return (
    <div data-testid="session-summary-panel" className="flex flex-col gap-2 rounded-xl border border-line bg-[var(--surface-2)] px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-ink"><Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />{t("会话摘要")}</span>
        <Button variant="outline" size="sm" onClick={() => void handleGenerate()} disabled={pending} aria-busy={pending}>{pending ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}{summaryText ? t("重新生成摘要") : t("生成摘要")}</Button>
      </div>
      {error ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive-text"><span>{t("{prefix}：{error}", { prefix: t("生成摘要失败"), error })}</span><Button variant="outline" size="sm" onClick={() => void handleGenerate()}><RefreshCw aria-hidden="true" />{t("重试")}</Button></div> : null}
      {summaryText ? <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">{summaryText}</p> : <p className="text-[11.5px] text-ink-faint">{t("使用当前 LLM 翻译配置生成摘要、待办与关键词。")}</p>}
      {result && result.actionItems.length > 0 ? <div className="flex flex-col gap-1"><span className="text-[11px] font-medium text-ink-muted">{t("待办")}</span><ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-ink">{result.actionItems.map((item, index) => <li key={index}>{item}</li>)}</ul></div> : null}
      {result && result.keywords.length > 0 ? <div className="flex flex-wrap gap-1.5">{result.keywords.map((keyword, index) => <Badge key={index} variant="outline">{keyword}</Badge>)}</div> : null}
    </div>
  );
}

export function HistoryFilterBar({ value, onChange, tags }: { value: { tag: string; from: string; to: string; language: string; speaker: string }; onChange: (value: { tag: string; from: string; to: string; language: string; speaker: string }) => void; tags: string[] }) {
  const { t } = useI18n();
  const active = value.tag !== "" || value.from !== "" || value.to !== "" || value.language !== "" || value.speaker.trim() !== "";
  return (
    <div className="flex flex-col gap-2 border-t border-line px-3 pb-3 pt-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-ink-faint">{t("筛选")}</span>
        {active ? <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] text-ink-muted" onClick={() => onChange({ tag: "", from: "", to: "", language: "", speaker: "" })}>{t("清除筛选")}</Button> : null}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Select value={value.tag || "all"} onValueChange={(next) => onChange({ ...value, tag: next === "all" ? "" : next })}>
          <SelectTrigger aria-label={t("按标签筛选")} className="h-8 text-xs"><SelectValue placeholder={t("全部标签")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("全部标签")}</SelectItem>{tags.map((tag) => <SelectItem key={tag} value={tag}>{tag}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={value.language || "all"} onValueChange={(next) => onChange({ ...value, language: next === "all" ? "" : next })}>
          <SelectTrigger aria-label={t("按语言筛选")} className="h-8 text-xs"><SelectValue placeholder={t("全部语言")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("全部语言")}</SelectItem>{LANGUAGES.map((language) => <SelectItem key={language.code} value={language.code}>{languageLabel(language.code)}</SelectItem>)}</SelectContent>
        </Select>
        <Input type="date" aria-label={t("开始日期")} value={value.from} onChange={(event) => onChange({ ...value, from: event.target.value })} className="h-8 text-xs" />
        <Input type="date" aria-label={t("结束日期")} value={value.to} onChange={(event) => onChange({ ...value, to: event.target.value })} className="h-8 text-xs" />
        <Input value={value.speaker} aria-label={t("按说话人筛选")} placeholder={t("按说话人筛选")} onChange={(event) => onChange({ ...value, speaker: event.target.value })} className="h-8 text-xs sm:col-span-2" />
      </div>
    </div>
  );
}

export function TagEditor({ sessionId, tags }: { sessionId: number; tags: string[] }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const save = async (next: string[]) => {
    setPending(true);
    try {
      await api.setSessionTags(sessionId, next);
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["history-search"] });
      void queryClient.invalidateQueries({ queryKey: ["tags"] });
    } catch (error) {
      toast.error(t("{prefix}：{error}", { prefix: t("更新标签失败"), error: toErrorMessage(error) }));
    } finally { setPending(false); }
  };
  const addTag = () => {
    const tag = draft.trim().slice(0, 32);
    if (!tag || tags.includes(tag)) { setDraft(""); return; }
    setDraft("");
    void save([...tags, tag]);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {tags.map((tag) => (
        <span key={tag} className="inline-flex items-center gap-1 rounded-md border border-line-strong bg-[var(--surface-2)] px-1.5 py-0.5 text-[11px] text-ink-muted">{tag}<button type="button" disabled={pending} aria-label={t("移除标签 {tag}", { tag })} className="rounded p-0.5 text-ink-faint hover:text-ink disabled:opacity-50" onClick={() => void save(tags.filter((item) => item !== tag))}><X className="h-3 w-3" aria-hidden="true" /></button></span>
      ))}
      <input value={draft} disabled={pending} maxLength={32} aria-label={t("添加标签")} placeholder={t("添加标签…")} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addTag(); } }} onBlur={addTag} className="h-6 w-24 rounded-md border border-dashed border-line-strong bg-transparent px-1.5 text-[11px] text-ink outline-none placeholder:text-ink-faint focus:border-primary/60" />
    </div>
  );
}
