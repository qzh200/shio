import type {
  ApiKeyField,
  SecretStatus,
  Settings,
  SettingsPatch,
  SettingsResetSection,
} from "@/types";
import { invoke } from "@tauri-apps/api/core";

/** 当前设置；API Key 字段始终为空（由系统凭据库保存）。 */
export function getSettings(): Promise<Settings> {
  return invoke<Settings>("get_settings");
}

/** 局部更新设置：后端深度合并、校验、持久化并广播 `settings-changed`。 */
export function patchSettings(patch: SettingsPatch): Promise<Settings> {
  return invoke<Settings>("patch_settings", { patch });
}

/** 恢复全部默认设置（同时清空系统凭据库中的 API Key）。 */
export function resetSettings(): Promise<Settings> {
  return invoke<Settings>("reset_settings");
}

/** 只恢复某个分区的默认设置。 */
export function resetSettingsSection(section: SettingsResetSection): Promise<Settings> {
  return invoke<Settings>("reset_settings_section", { section });
}

/** 查询各服务商是否已保存 API Key。 */
export function secretStatus(): Promise<SecretStatus> {
  return invoke<SecretStatus>("secret_status");
}

/** 清除某个服务商已保存的 API Key。 */
export function clearApiKey(field: ApiKeyField): Promise<Settings> {
  return invoke<Settings>("clear_api_key", { field });
}
