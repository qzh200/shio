import { useEffect } from "react";
import { useTheme } from "@/lib/theme";
import { OverlayCard } from "./OverlayCard";
import { useOverlay } from "./useOverlay";
export function OverlayApp() {
  const { settings, lines, interim, state, level, start, stop, hide, openMain, toggleShowOriginal, patchOverlay } = useOverlay();
  const resolvedTheme = useTheme(settings?.general.theme ?? "system");
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
  }, []);
  if (!settings) return <div data-testid="overlay-root" className="h-full w-full" style={{ background: "transparent" }} />;
  return (
    <div data-testid="overlay-root" className="h-full w-full p-2" style={{ background: "transparent" }} onContextMenu={(event) => event.preventDefault()}>
      <OverlayCard
        settings={settings.overlay} lines={lines} interim={interim} state={state} level={level} theme={resolvedTheme}
        onStart={start} onStop={stop} onHide={hide} onOpenMain={openMain} onToggleShowOriginal={toggleShowOriginal} onPatchSettings={patchOverlay}
      />
    </div>
  );
}
