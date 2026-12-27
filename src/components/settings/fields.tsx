import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight, Eye, EyeOff, LoaderCircle, Trash2, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ApiKeyField } from "@/types";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useClearApiKey, useSecretStatus } from "@/features/settings/useSettings";
const DEBOUNCE_MS = 300;
interface DebouncedTextOptions { value: string; onCommit: (value: string) => Promise<unknown | null> | unknown; debounceMs?: number; trim?: boolean; resetOnCommit?: boolean; allowEmptyCommit?: boolean; commitOnEnter?: boolean; disabled?: boolean; readOnly?: boolean }
export function useDebouncedText({ value, onCommit, debounceMs = 450, trim = false, resetOnCommit = false, allowEmptyCommit = true, commitOnEnter = true, disabled = false, readOnly = false }: DebouncedTextOptions) {
  const [text, setTextState] = useState(value);
  const state = useRef({ text: value, value, lastSent: value as string | null, timer: null as ReturnType<typeof setTimeout> | null, inFlight: false, editing: false, mounted: true });
  const cfg = useRef({ onCommit, debounceMs, trim, resetOnCommit, allowEmptyCommit, commitOnEnter, disabled, readOnly });
  cfg.current = { onCommit, debounceMs, trim, resetOnCommit, allowEmptyCommit, commitOnEnter, disabled, readOnly };
  const setText = useCallback((next: string) => { state.current.text = next; if (state.current.mounted) setTextState(next); }, []);
  const commit = useCallback((raw: string): Promise<void> => {
    const s = state.current, c = cfg.current;
    clearTimeout(s.timer ?? undefined);
    s.timer = null;
    if (c.disabled || c.readOnly) return Promise.resolve();
    const next = c.trim ? raw.trim() : raw;
    if (!c.allowEmptyCommit && next === "") { s.lastSent = raw; return Promise.resolve(); }
    s.lastSent = raw; s.inFlight = true;
    let outcome: Promise<unknown>;
    try { outcome = Promise.resolve(c.onCommit(next)); } catch { outcome = Promise.reject(); }
    return outcome.then((result) => { if (result === null) { s.lastSent = null; return; } if (c.resetOnCommit) { s.lastSent = ""; setText(""); } }, () => { s.lastSent = null; }).finally(() => { s.inFlight = false; });
  }, [setText]);
  const schedule = (next: string) => { clearTimeout(state.current.timer ?? undefined); state.current.timer = setTimeout(() => { state.current.timer = null; void commit(next); }, cfg.current.debounceMs); };
  useEffect(() => {
    state.current.mounted = true;
    return () => { state.current.mounted = false; if (state.current.timer !== null) { clearTimeout(state.current.timer); state.current.timer = null; void commit(state.current.text); } };
  }, [commit]);
  useEffect(() => {
    const s = state.current;
    if (value === s.value) return;
    s.value = value;
    if (!s.editing && s.timer === null && !s.inFlight) { s.lastSent = value; setText(value); }
  }, [value, setText]);
  const handleChange = (next: string) => { const c = cfg.current; if (c.disabled || c.readOnly) return; setText(next); if (c.debounceMs > 0) schedule(next); else void commit(next); };
  const handleBlur = () => {
    state.current.editing = false;
    const s = state.current, c = cfg.current;
    if (c.disabled || c.readOnly) return;
    if (s.timer !== null) void commit(s.text);
    else if (s.text !== s.lastSent && s.text !== s.value) void commit(s.text);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") { const s = state.current; if (s.timer !== null) { clearTimeout(s.timer); s.timer = null; } s.lastSent = s.value; setText(s.value); return; }
    if (event.key === "Enter" && cfg.current.commitOnEnter && !event.shiftKey) {
      event.preventDefault();
      void commit(state.current.text);
      if (typeof event.currentTarget.blur === "function") event.currentTarget.blur();
    }
  };
  return { text, handleChange, handleFocus: () => { state.current.editing = true; }, handleBlur, handleKeyDown };
}
export function SettingTextInput({ id, value, onCommit, placeholder, disabled, readOnly, mono, autoComplete = "off", ariaLabel, className }: { id: string; value: string; onCommit: (value: string) => Promise<unknown | null> | void; placeholder?: string; disabled?: boolean; readOnly?: boolean; mono?: boolean; autoComplete?: string; ariaLabel?: string; className?: string }) {
  const field = useDebouncedText({ value, onCommit, disabled, readOnly });
  return <Input id={id} type="text" autoComplete={autoComplete} aria-label={ariaLabel} value={field.text} placeholder={placeholder} disabled={disabled} readOnly={readOnly} onChange={(event) => field.handleChange(event.target.value)} onFocus={field.handleFocus} onBlur={field.handleBlur} onKeyDown={field.handleKeyDown} className={cn(mono && "font-mono text-xs", className)} />;
}
export function SettingTextarea({ id, value, onCommit, placeholder, rows = 4, disabled, className }: { id: string; value: string; onCommit: (value: string) => Promise<unknown | null> | void; placeholder?: string; rows?: number; disabled?: boolean; className?: string }) {
  const field = useDebouncedText({ value, onCommit, disabled, commitOnEnter: false });
  return <textarea id={id} rows={rows} value={field.text} placeholder={placeholder} disabled={disabled} onChange={(event) => field.handleChange(event.target.value)} onFocus={field.handleFocus} onBlur={field.handleBlur} onKeyDown={field.handleKeyDown} className={cn("min-h-24 w-full resize-y rounded-md border border-line-strong bg-[var(--surface-2)] px-3 py-2 text-[13px] leading-relaxed text-ink transition-[border-color,box-shadow] duration-150 placeholder:text-ink-faint focus-visible:border-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/15 disabled:cursor-not-allowed disabled:opacity-50", className)} />;
}
export function SwitchRow({ id, label, description, checked, onCheckedChange, disabled, center }: { id: string; label: string; description: string; checked: boolean; onCheckedChange: (checked: boolean) => void; disabled?: boolean; center?: boolean }) {
  return <div className={cn("flex justify-between rounded-xl border border-line bg-[var(--surface-1)] px-3.5 py-3", center ? "items-center gap-4" : "items-start gap-3")}><div className="min-w-0 space-y-1"><Label htmlFor={id} className="text-ink">{label}</Label><p className="text-[11px] leading-relaxed text-ink-faint">{description}</p></div><Switch id={id} aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} /></div>;
}
export function BusyButton({ icon: Icon, busy, disabled, children, ...props }: ButtonProps & { icon?: LucideIcon; busy?: boolean }) {
  return <Button {...props} disabled={disabled || busy} aria-busy={busy}>{busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : Icon ? <Icon aria-hidden="true" /> : null}{children}</Button>;
}
export function SecretField({ id, field, inputLabel = "API Key", onCommit, placeholder, disabled, className }: { id: string; field: ApiKeyField; inputLabel?: string; onCommit: (apiKey: string) => Promise<unknown | null> | void; placeholder?: string; disabled?: boolean; className?: string }) {
  const { t } = useI18n();
  const statusQuery = useSecretStatus(), clearApiKey = useClearApiKey();
  const [revealed, setRevealed] = useState(false), [clearing, setClearing] = useState(false);
  const configured = statusQuery.data?.[field] ?? false;
  const keyField = useDebouncedText({ value: "", onCommit, trim: true, resetOnCommit: true, allowEmptyCommit: false, disabled });
  const resolvedPlaceholder = placeholder ?? t("输入新的 API Key");
  const handleClear = async () => {
    if (clearing || !configured) return;
    setClearing(true);
    try { if (await clearApiKey(field)) toast.success(t("已清除 API Key")); } finally { setClearing(false); }
  };
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="relative">
        <Input id={id} type={revealed ? "text" : "password"} autoComplete="off" spellCheck={false} placeholder={resolvedPlaceholder} disabled={disabled} value={keyField.text} onChange={(event) => keyField.handleChange(event.target.value)} onFocus={keyField.handleFocus} onBlur={keyField.handleBlur} onKeyDown={keyField.handleKeyDown} className="pr-9" />
        <button type="button" aria-label={t(revealed ? "隐藏 {label}" : "显示 {label}", { label: inputLabel })} aria-pressed={revealed} title={revealed ? t("隐藏") : t("显示")} disabled={disabled} onClick={() => setRevealed((current) => !current)} className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-md text-ink-faint transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:pointer-events-none disabled:opacity-50">{revealed ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}</button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2"><span data-configured={configured ? "true" : "false"} className={cn("flex items-center gap-1.5 text-[11.5px]", configured ? "text-success-text" : "text-ink-faint")}><span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", configured ? "bg-success" : "bg-[var(--surface-3)] ring-1 ring-line-strong")} />{statusQuery.isLoading ? t("读取密钥状态…") : configured ? t("已保存") : t("未配置")}</span><BusyButton variant="ghost" size="sm" className="h-7 px-2 text-xs text-ink-muted hover:text-ink" onClick={() => void handleClear()} disabled={disabled || !configured} busy={clearing} icon={Trash2}>{t("清除")}</BusyButton></div>
    </div>
  );
}
export function NumberSliderField({ id, label, value, min, max, step, onCommit, unit, decimals, hint, disabled = false, className }: { id?: string; label: string; value: number; min: number; max: number; step: number; onCommit: (value: number) => Promise<unknown> | void; unit?: string; decimals?: number; hint?: string; disabled?: boolean; className?: string }) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const format = (next: number) => (decimals !== undefined ? String(Number((Number.isFinite(next) ? next : min).toFixed(decimals))) : String(Number.isFinite(next) ? next : min));
  const clamp = (next: number) => { const bounded = Math.min(max, Math.max(min, next)); return decimals !== undefined ? Number(bounded.toFixed(decimals)) : bounded; };
  const [localValue, setLocalValue] = useState(value), [text, setTextState] = useState(() => format(value));
  const state = useRef({ value, local: value, text: format(value), timer: null as ReturnType<typeof setTimeout> | null, editing: false, mounted: true });
  const cb = useRef({ onCommit, disabled, clamp, format });
  cb.current = { onCommit, disabled, clamp, format };
  const applyLocal = useCallback((next: number, nextText: string) => { const s = state.current; s.local = next; s.text = nextText; if (s.mounted) { setLocalValue(next); setTextState(nextText); } }, []);
  const flush = useCallback((next: number) => {
    const s = state.current, c = cb.current;
    if (s.timer !== null) { clearTimeout(s.timer); s.timer = null; }
    const clamped = c.clamp(next);
    applyLocal(clamped, c.format(clamped));
    if (!c.disabled) c.onCommit(clamped);
  }, [applyLocal]);
  const schedule = useCallback((next: number) => { const s = state.current; if (s.timer !== null) clearTimeout(s.timer); s.timer = setTimeout(() => { s.timer = null; flush(next); }, DEBOUNCE_MS); }, [flush]);
  useEffect(() => {
    const s = state.current;
    s.mounted = true;
    return () => {
      s.mounted = false;
      if (s.timer !== null) {
        clearTimeout(s.timer); s.timer = null;
        const parsed = Number.parseFloat(s.text);
        const pending = Number.isFinite(parsed) ? parsed : s.local;
        if (!cb.current.disabled) cb.current.onCommit(cb.current.clamp(pending));
      }
    };
  }, []);
  useEffect(() => {
    const s = state.current;
    if (value === s.value) return;
    s.value = value;
    if (!s.editing && s.timer === null) applyLocal(value, format(value));
  }, [value, min, max, decimals, applyLocal]);
  const handleSliderChange = (next: number[]) => {
    if (next.length === 0) return;
    const s = state.current, candidate = next[0];
    if (candidate === s.local) return;
    const clamped = clamp(candidate);
    applyLocal(clamped, format(clamped));
    schedule(clamped);
  };
  const handleTextChange = (raw: string) => {
    const s = state.current;
    s.text = raw;
    setTextState(raw);
    if (raw.trim() === "") return;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = clamp(parsed);
    s.local = clamped;
    setLocalValue(clamped);
    if (parsed >= min && parsed <= max) schedule(clamped);
  };
  const commitFromInput = () => {
    const s = state.current;
    const parsed = Number.parseFloat(s.text);
    const candidate = Number.isFinite(parsed) ? parsed : s.local;
    const clamped = clamp(candidate);
    if (s.timer !== null || clamped !== s.value) flush(clamped); else applyLocal(clamped, format(clamped));
  };
  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); return; }
    if (event.key === "Escape") { const s = state.current; if (s.timer !== null) { clearTimeout(s.timer); s.timer = null; } applyLocal(s.value, format(s.value)); }
  };
  return (
    <div className={cn("flex flex-col gap-2", className)} onFocusCapture={() => { state.current.editing = true; }} onBlurCapture={() => { state.current.editing = false; }}>
      <div className="flex items-center justify-between gap-3"><Label htmlFor={inputId}>{label}</Label><div className="flex items-center gap-1.5"><Input id={inputId} type="number" inputMode="decimal" aria-label={label} min={min} max={max} step={step} disabled={disabled} value={text} onChange={(event) => handleTextChange(event.target.value)} onFocus={() => { state.current.editing = true; }} onBlur={() => { state.current.editing = false; if (!disabled) commitFromInput(); }} onKeyDown={handleInputKeyDown} className="h-7 w-20 px-2 text-right font-mono text-[11.5px] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />{unit ? <span className="text-[11px] text-ink-faint">{unit}</span> : null}</div></div>
      <Slider thumbLabel={label} min={min} max={max} step={step} disabled={disabled} value={[localValue]} onValueChange={handleSliderChange} onFocus={() => { state.current.editing = true; }} onBlur={() => { state.current.editing = false; }} />
      {hint ? <p className="text-[11px] leading-relaxed text-ink-faint">{hint}</p> : null}
    </div>
  );
}
export function NumberField({ id, label, value, min, max, step = 1, onCommit, unit, hint, disabled = false, className }: { id?: string; label: string; value: number; min: number; max: number; step?: number; onCommit: (value: number) => Promise<unknown> | void; unit?: string; hint?: string; disabled?: boolean; className?: string }) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [text, setText] = useState(() => String(value));
  const editingRef = useRef(false), skipBlurRef = useRef(false);
  useEffect(() => { if (!editingRef.current) setText(String(value)); }, [value]);
  const commit = () => {
    editingRef.current = false;
    const parsed = Number.parseFloat(text);
    const bounded = Math.min(max, Math.max(min, Number.isFinite(parsed) ? parsed : value));
    const next = Number.isInteger(step) ? Math.round(bounded) : bounded;
    setText(String(next));
    if (!disabled && next !== value) void onCommit(next);
  };
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Label htmlFor={inputId}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input id={inputId} type="number" inputMode="numeric" aria-label={label} min={min} max={max} step={step} disabled={disabled} value={text}
          onChange={(event) => { editingRef.current = true; setText(event.target.value); }}
          onFocus={() => { editingRef.current = true; }}
          onBlur={() => { if (skipBlurRef.current) { skipBlurRef.current = false; editingRef.current = false; return; } commit(); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
            else if (event.key === "Escape") { skipBlurRef.current = true; setText(String(value)); event.currentTarget.blur(); }
          }}
          className="h-8 w-28 px-2 text-right font-mono text-[12px] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" />
        {unit ? <span className="text-[11px] text-ink-faint">{unit}</span> : null}
      </div>
      {hint ? <p className="text-[11px] leading-relaxed text-ink-faint">{hint}</p> : null}
    </div>
  );
}
export function Field({ id, label, className, children }: { id: string; label: string; className?: string; children: ReactNode }) {
  return <div className={cn("flex flex-col gap-2", className)}><Label htmlFor={id}>{label}</Label>{children}</div>;
}
export function TextRow({ id, label, value, placeholder, disabled, className, onCommit }: { id: string; label: string; value: string; placeholder?: string; disabled?: boolean; className?: string; onCommit: (value: string) => Promise<unknown | null> | void }) {
  return <Field id={id} label={label} className={className}><SettingTextInput id={id} value={value} placeholder={placeholder} disabled={disabled} onCommit={onCommit} /></Field>;
}
export function SecretRow({ id, field, label, placeholder, disabled, onCommit }: { id: string; field: ApiKeyField; label: string; placeholder?: string; disabled?: boolean; onCommit: (apiKey: string) => Promise<unknown | null> | void }) {
  return <Field id={id} label={label}><SecretField id={id} field={field} inputLabel={label} placeholder={placeholder} disabled={disabled} onCommit={onCommit} /></Field>;
}
export function ActionCard({ title, description, danger, action }: { title: string; description: string; danger?: boolean; action: ReactNode }) {
  return <div className={cn("flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-3", danger ? "border-destructive/25 bg-destructive/[0.05]" : "border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)]")}><div className="min-w-0 space-y-1"><p className="text-[12.5px] font-medium text-ink">{title}</p><p className="text-[11px] leading-relaxed text-ink-faint">{description}</p></div>{action}</div>;
}
export function SubHeading({ children }: { children: ReactNode }) {
  return <span className="text-xs font-medium text-ink-muted">{children}</span>;
}
export function Disclosure({ title, children, className, defaultOpen = false }: { title: string; children: ReactNode; className?: string; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className={cn("group rounded-xl border border-line bg-[color-mix(in_srgb,var(--surface-2)_70%,transparent)] px-3.5 py-3", className)}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden"><ChevronRight className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />{title}</summary>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">{children}</div>
    </details>
  );
}
export function ConfirmDialog({ open, title, description, confirmLabel, icon: Icon, busy, disabled, error, onCancel, onConfirm }: { open: boolean; title: string; description: ReactNode; confirmLabel: string; icon: LucideIcon; busy: boolean; disabled?: boolean; error?: string | null; onCancel: () => void; onConfirm: () => Promise<void> | void }) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onCancel(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        {error ? <p role="alert" className="break-words text-xs text-destructive-text">{error}</p> : null}
        <DialogFooter><Button variant="outline" size="sm" onClick={onCancel} disabled={busy}>{t("取消")}</Button><Button variant="destructive" size="sm" onClick={() => void onConfirm()} disabled={busy || disabled} aria-busy={busy}>{busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Icon aria-hidden="true" />}{confirmLabel}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
