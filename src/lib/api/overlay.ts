import type { OverlayPreset, Settings } from "@/types";
import { invoke } from "@tauri-apps/api/core";
export const showOverlay = () => invoke<void>("show_overlay");
export const hideOverlay = () => invoke<void>("hide_overlay");
export const toggleOverlay = () => invoke<void>("toggle_overlay");
export const showMainWindow = () => invoke<void>("show_main_window");
export const setOverlayClickThrough = (enabled: boolean) =>
  invoke<Settings>("set_overlay_click_through", { enabled });
export const resetOverlayPosition = () => invoke<Settings>("reset_overlay_position");
export const setOverlayPreset = (preset: OverlayPreset) => invoke<Settings>("set_overlay_preset", { preset });
export const toggleOverlayShowOriginal = () => invoke<Settings>("toggle_overlay_show_original");
