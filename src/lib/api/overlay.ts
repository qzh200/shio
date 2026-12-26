import type { Settings } from "@/types";
import { invoke } from "@tauri-apps/api/core";

export function showOverlay(): Promise<void> {
  return invoke<void>("show_overlay");
}

export function hideOverlay(): Promise<void> {
  return invoke<void>("hide_overlay");
}

export function toggleOverlay(): Promise<void> {
  return invoke<void>("toggle_overlay");
}

export function showMainWindow(): Promise<void> {
  return invoke<void>("show_main_window");
}

export function setOverlayClickThrough(enabled: boolean): Promise<Settings> {
  return invoke<Settings>("set_overlay_click_through", { enabled });
}
