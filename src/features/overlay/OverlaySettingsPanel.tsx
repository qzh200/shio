import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { PanelTopOpen, Pause, Play, RotateCcw, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { OverlaySettings } from "@/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { NumberSliderField } from "@/components/settings/fields";
import { OVERLAY_APPEARANCE_DEFAULTS, isOverlayStyleLocked } from "./overlayOptions";

export interface OverlaySettingsPanelProps {
  settings: OverlaySettings;
  running: boolean;
  paused: boolean;
  onPatch: (patch: Partial<OverlaySettings>) => void;
  onPause: () => void;
  onResume: () => void;
  onOpenMain: () => void;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 悬浮窗内的快捷设置面板：只保留常用显示/字号/透明度/位置控制，其余设置在主窗口「设置 → 悬浮窗」。 */
export function OverlaySettingsPanel({
  settings,
  running,
  paused,
  onPatch,
  onPause,
  onResume,
  onOpenMain,
  onClose,
  returnFocusRef,
}: OverlaySettingsPanelProps) {
  const { t } = useI18n();
  const panelRef = useRef<HTMLElement>(null);
  const styleLocked = isOverlayStyleLocked(settings.stylePreset);

  useEffect(() => {
    const panel = panelRef.current;
    const returnFocus = returnFocusRef?.current;
    panel?.focus();
    return () => {
      returnFocus?.focus();
    };
  }, [returnFocusRef]);

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector('[role="menu"]')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const panel = panelRef.current;
    if (!panel) return;
    const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const switchRows: Array<{ id: string; label: string; checked: boolean; onChange: (checked: boolean) => void }> = [
    { id: "overlay-panel-show-original", label: t("显示原文"), checked: settings.showOriginal, onChange: (showOriginal) => onPatch({ showOriginal }) },
    { id: "overlay-panel-show-translation", label: t("显示译文"), checked: settings.showTranslation, onChange: (showTranslation) => onPatch({ showTranslation }) },
    { id: "overlay-panel-locked", label: t("锁定位置"), checked: settings.locked, onChange: (locked) => onPatch({ locked }) },
  ];

  return (
    <section
      ref={panelRef}
      id="overlay-settings-panel"
      data-testid="overlay-settings-panel"
      data-overlay-panel=""
      role="dialog"
      aria-modal="true"
      aria-label={t("悬浮窗设置")}
      tabIndex={-1}
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={handlePanelKeyDown}
      className="absolute inset-x-2 bottom-2 top-9 z-30 flex flex-col overflow-hidden rounded-xl border border-line-strong bg-[var(--surface-1)] text-xs text-ink shadow-panel focus:outline-none"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h2 className="m-0 text-[12px] font-semibold text-ink">{t("悬浮窗设置")}</h2>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-[11px] text-ink-muted hover:text-ink"
            onClick={() => onPatch(OVERLAY_APPEARANCE_DEFAULTS)}
          >
            <RotateCcw aria-hidden="true" />
            {t("恢复默认外观与显示")}
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={t("关闭悬浮窗设置")} onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div className="flex flex-col divide-y divide-line rounded-lg border border-line bg-[var(--surface-2)] px-2.5">
          {switchRows.map((row) => (
            <div key={row.id} className="flex items-center justify-between gap-3 py-1.5">
              <Label htmlFor={row.id} className="text-[11.5px] text-ink-muted">
                {row.label}
              </Label>
              <Switch id={row.id} aria-label={row.label} checked={row.checked} onCheckedChange={row.onChange} />
            </div>
          ))}
        </div>
        <NumberSliderField
          id="overlay-panel-font-size"
          label={t("字号")}
          value={settings.fontSize}
          min={14}
          max={48}
          step={1}
          unit="px"
          disabled={settings.autoFont}
          hint={settings.autoFont ? t("已开启自动字号，字号会根据行数与窗口高度自动计算；关闭自动字号后可手动调整。") : undefined}
          onCommit={(fontSize) => onPatch({ fontSize })}
        />
        <NumberSliderField
          id="overlay-panel-opacity"
          label={t("不透明度")}
          value={settings.opacity}
          min={0.2}
          max={1}
          step={0.01}
          decimals={2}
          disabled={styleLocked}
          hint={styleLocked ? t("该预设使用固定的颜色与透明度，切换到自定义可调整。") : undefined}
          onCommit={(opacity) => onPatch({ opacity })}
        />
        {running ? (
          <Button variant="outline" size="sm" className="w-fit" onClick={paused ? onResume : onPause}>
            {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
            {paused ? t("继续") : t("暂停")}
          </Button>
        ) : null}
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-[var(--surface-2)] p-2.5">
          <p className="m-0 text-[11px] leading-relaxed text-ink-faint">
            {t("更多外观、布局与 Web 悬浮窗设置请在主窗口 → 设置 → 悬浮窗中调整")}
          </p>
          <Button variant="outline" size="sm" className="w-fit" onClick={onOpenMain}>
            <PanelTopOpen aria-hidden="true" />
            {t("打开主窗口")}
          </Button>
        </div>
      </div>
    </section>
  );
}
