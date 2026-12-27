import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { SegmentedField } from "@/components/settings/SegmentedField";
import { useI18n } from "@/lib/i18n";
import { LANGUAGES } from "@/lib/languages";
import type { LiveSessionConfig, LiveSessionOptions, Settings } from "@/types";

export function LiveSessionControls({ settings, config, running, disabled, onChange }: { settings: Settings; config: LiveSessionConfig; running: boolean; disabled: boolean; onChange: (next: LiveSessionOptions) => void }) {
  const { t } = useI18n();
  const translating = config.translationProvider !== undefined;
  const choices = [{ value: "original", label: t("只看原文") }, { value: "bilingual", label: t("双语字幕") }] as const;
  return <div className="flex flex-col gap-2 border-t border-line pt-3">
    {!running && <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
      <SegmentedField label={t("本场字幕")} labelId="live-caption-mode" value={translating ? "bilingual" : "original"} options={choices} onChange={(value) => onChange({ translationEnabled: value === "bilingual" })} disabled={disabled} />
      {translating && <div className="grid gap-1"><Label htmlFor="live-target-language" className="text-xs">{t("本场目标语言")}</Label><Select value={config.targetLanguage} onValueChange={(targetLanguage) => onChange({ targetLanguage })} disabled={disabled}><SelectTrigger id="live-target-language" className="h-8 min-w-32"><SelectValue /></SelectTrigger><SelectContent>{LANGUAGES.map(({ code, name }) => <SelectItem key={code} value={code}>{name}</SelectItem>)}</SelectContent></Select></div>}
      <div className="flex min-h-8 items-center gap-2"><Switch id="live-save-history" checked={config.saveHistory} onCheckedChange={(saveHistory) => onChange({ saveHistory })} disabled={disabled || !settings.history.enabled} aria-describedby={!settings.history.enabled ? "live-save-policy" : undefined} /><Label htmlFor="live-save-history" className="text-xs">{t("保存本场")}</Label></div>
      {!settings.history.enabled && <p id="live-save-policy" className="self-center text-xs text-ink-muted">{t("全局已关闭保存历史")}</p>}
    </div>}
  </div>;
}
