import type { DataStats, RuntimeStatsSnapshot, Settings, ShortcutRegistration, UpdateInfo } from "@/types";
import { invoke } from "@tauri-apps/api/core";
export const UPDATE_INFO_QUERY_KEY = ["update-info"] as const;
export const shortcutStatus = () => invoke<ShortcutRegistration[]>("shortcut_status");
export const checkUpdate = () => invoke<UpdateInfo | null>("check_update");
export const installUpdate = () => invoke<void>("install_update");
export const exportDiagnostics = () => invoke<string | null>("export_diagnostics");
export const dataStats = () => invoke<DataStats>("data_stats");
export const runtimeStats = () => invoke<RuntimeStatsSnapshot>("runtime_stats");
export const resetRuntimeStats = () => invoke<RuntimeStatsSnapshot>("reset_runtime_stats");
export const pickDirectory = () => invoke<string | null>("pick_directory");
export const openLogsDir = () => invoke<void>("open_logs_dir");
export const setHistoryEncryption = (enabled: boolean) =>
  invoke<Settings>("set_history_encryption", { enabled });
