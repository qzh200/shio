import type { OverlayPreset, Settings } from "@/types";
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

/** 把悬浮窗移回默认位置 (100, 100) 并保存设置。 */
export function resetOverlayPosition(): Promise<Settings> {
  return invoke<Settings>("reset_overlay_position");
}

/** 把悬浮窗贴靠到当前显示器的预设位置并保存。 */
export function setOverlayPreset(preset: OverlayPreset): Promise<Settings> {
  return invoke<Settings>("set_overlay_preset", { preset });
}

/** 切换悬浮窗是否显示原文并保存。 */
export function toggleOverlayShowOriginal(): Promise<Settings> {
  return invoke<Settings>("toggle_overlay_show_original");
}
