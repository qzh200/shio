import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@/lib/theme";
import { useI18n } from "@/lib/i18n";
import { OverlayCard } from "./OverlayCard";
import { useOverlay } from "./useOverlay";
export function OverlayApp() {
  const queryClient = useQueryClient();
  const { settings, lines, interim, state, level, pinned, secondary, start, stop, pause, resume, hide, openMain, cycleTargetLanguage, toggleShowOriginal, toggleShowTranslation, patchOverlay, adjustFontSize, pin, snap } = useOverlay();
  useI18n();
  const resolvedTheme = useTheme(settings?.general.theme ?? "system");
  // 悬浮窗通过本地状态持有设置；同步到查询缓存，供 useI18n 读取界面语言。
  useEffect(() => {
    if (settings) queryClient.setQueryData(["settings"], settings);
  }, [settings, queryClient]);
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
  }, []);
  if (!settings) return <div data-testid="overlay-root" className="h-full w-full" style={{ background: "transparent" }} />;
  return (
    <div data-testid="overlay-root" data-mode={secondary ? "secondary" : "primary"} className="h-full w-full p-2" style={{ background: "transparent" }} onContextMenu={(event) => event.preventDefault()}>
      <OverlayCard
        settings={settings.overlay} glossary={settings.translation.glossary} lines={lines} interim={interim} state={state} level={level} theme={resolvedTheme}
        privacyMode={!settings.history.enabled} pinned={pinned} secondary={secondary}
        onStart={start} onStop={stop} onHide={hide} onOpenMain={openMain} onToggleShowOriginal={toggleShowOriginal} onToggleShowTranslation={toggleShowTranslation} onPatchSettings={patchOverlay}
        onCycleTargetLanguage={cycleTargetLanguage} onPause={pause} onResume={resume} onAdjustFontSize={adjustFontSize}
        onPin={pin} onSnap={snap}
      />
    </div>
  );
}
