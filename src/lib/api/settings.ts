import type { Settings } from "@/types";
import { invoke } from "@tauri-apps/api/core";

export function getSettings(): Promise<Settings> {
  return invoke<Settings>("get_settings");
}

export function saveSettings(settings: Settings): Promise<Settings> {
  return invoke<Settings>("save_settings", { settings });
}

export function resetSettings(): Promise<Settings> {
  return invoke<Settings>("reset_settings");
}
