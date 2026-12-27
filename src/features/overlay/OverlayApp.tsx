import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@/lib/theme";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { OverlayCard } from "./OverlayCard";
import { useOverlay } from "./useOverlay";

export function OverlayApp() {
  const queryClient = useQueryClient(), { t } = useI18n();
  const { settings, settingsError, retrySettings, lines, interim, state, level, pinned, secondary, start, stop, pause, resume, hide, openMain, openOverlaySettings, cycleTargetLanguage, toggleShowOriginal, toggleShowTranslation, patchOverlay, adjustFontSize, pin, resetPosition } = useOverlay();
  const resolvedTheme = useTheme(settings?.general.theme ?? "system");
  // 悬浮窗通过本地状态持有设置；同步到查询缓存，供 useI18n 读取界面语言。
  useEffect(() => { if (settings) queryClient.setQueryData(["settings"], settings); }, [settings, queryClient]);
  useEffect(() => { document.documentElement.style.background = "transparent"; document.body.style.background = "transparent"; }, []);
  if (settingsError) {
    return (
      <div data-testid="overlay-root" className="h-full w-full p-2" style={{ background: "transparent" }}>
        <div role="alert" data-testid="overlay-settings-error" className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-xl border border-line-strong bg-[var(--surface-1)] p-3 text-center text-xs text-ink">
          <p className="m-0 font-medium text-destructive-text">{t("无法加载悬浮窗设置")}</p>
          <p className="m-0 max-w-full break-words text-[11px] text-ink-faint">{settingsError}</p>
          <Button variant="outline" size="sm" onClick={retrySettings}>{t("重试")}</Button>
        </div>
      </div>
    );
  }
  if (!settings) return <div data-testid="overlay-root" className="h-full w-full" style={{ background: "transparent" }} />;
  return (
    <div data-testid="overlay-root" data-mode={secondary ? "secondary" : "primary"} className="h-full w-full" style={{ background: "transparent" }} onContextMenu={(event) => event.preventDefault()}>
      <OverlayCard settings={settings.overlay} glossary={settings.translation.glossary} lines={lines} interim={interim} state={state} level={level} theme={resolvedTheme} privacyMode={!settings.history.enabled} pinned={pinned} secondary={secondary} translationEnabled={settings.translation.enabled}
        onStart={start} onStop={stop} onHide={hide} onOpenMain={openMain} onOpenOverlaySettings={openOverlaySettings} onToggleShowOriginal={toggleShowOriginal} onToggleShowTranslation={toggleShowTranslation} onPatchSettings={patchOverlay}
        onCycleTargetLanguage={cycleTargetLanguage} onPause={pause} onResume={resume} onAdjustFontSize={adjustFontSize} onPin={pin} onResetPosition={resetPosition} />
    </div>
  );
}
