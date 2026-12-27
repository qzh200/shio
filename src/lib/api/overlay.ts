import type { OverlaySnap, Settings, SubtitleSegment } from "@/types";
import { invoke } from "@tauri-apps/api/core";
export const hideOverlay = () => invoke<void>("hide_overlay"); export const toggleOverlay = () => invoke<void>("toggle_overlay"); export const getOverlayVisible = () => invoke<boolean>("get_overlay_visible"); export const showMainWindow = () => invoke<void>("show_main_window");
export const openOverlaySettings = () => invoke<void>("open_overlay_settings");
export const setOverlayClickThrough = (enabled: boolean) => invoke<Settings>("set_overlay_click_through", { enabled }); export const resetOverlayPosition = () => invoke<Settings>("reset_overlay_position");
export const toggleOverlayShowOriginal = () => invoke<Settings>("toggle_overlay_show_original"); export const toggleOverlayShowTranslation = () => invoke<Settings>("toggle_overlay_show_translation");
export const snapOverlay = (slot: OverlaySnap) => invoke<void>("snap_overlay", { slot });
export const setOverlayPin = (segmentId: number | null) => invoke<SubtitleSegment | null>("set_overlay_pin", { segmentId }); export const getOverlayPin = () => invoke<SubtitleSegment | null>("get_overlay_pin");
export const notifyUser = (title: string, body: string) => invoke<void>("notify_user", { title, body });
