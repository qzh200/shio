import { invoke } from "@tauri-apps/api/core";
import type { ApiKeyField, ScenePreset, SecretStatus, Settings, SettingsPatch, SettingsResetSection } from "@/types";
export const getSettings = () => invoke<Settings>("get_settings");
export const patchSettings = (patch: SettingsPatch) => invoke<Settings>("patch_settings", { patch });
export const resetSettings = () => invoke<Settings>("reset_settings");
export const resetSettingsSection = (section: SettingsResetSection) =>
  invoke<Settings>("reset_settings_section", { section });
export const secretStatus = () => invoke<SecretStatus>("secret_status");
export const clearApiKey = (field: ApiKeyField) => invoke<Settings>("clear_api_key", { field });
export const exportPresets = () => invoke<string | null>("export_presets");
export const importPresets = () => invoke<ScenePreset[] | null>("import_presets");
