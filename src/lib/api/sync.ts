import type { SyncResult } from "@/types";
import { invoke } from "@tauri-apps/api/core";

export const syncExport = (passphrase: string) => invoke<SyncResult | null>("sync_export", { passphrase });
export const syncImport = (passphrase: string) => invoke<SyncResult | null>("sync_import", { passphrase });
export const syncNow = () => invoke<SyncResult>("sync_now");
export const syncStatus = () => invoke<SyncResult | null>("sync_status");
export const setSyncPassphrase = (passphrase: string | null) =>
  invoke<void>("set_sync_passphrase", { passphrase });
