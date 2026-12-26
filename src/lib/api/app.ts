import type { DataStats, ShortcutRegistration, UpdateInfo } from "@/types";
import { invoke } from "@tauri-apps/api/core";

/** 可用更新信息的查询缓存键（侧栏图标徽标、关于页与命令面板共用）。 */
export const UPDATE_INFO_QUERY_KEY = ["update-info"] as const;

/** 当前全局快捷键的注册结果（失败项带系统错误原因）。 */
export function shortcutStatus(): Promise<ShortcutRegistration[]> {
  return invoke<ShortcutRegistration[]>("shortcut_status");
}

/** 检查是否有可用更新；已是最新时返回 `null`。 */
export function checkUpdate(): Promise<UpdateInfo | null> {
  return invoke<UpdateInfo | null>("check_update");
}

/** 下载并安装更新；完成后应用会自动重启。进度通过 `update-progress` 事件推送。 */
export function installUpdate(): Promise<void> {
  return invoke<void>("install_update");
}

/** 打开系统保存对话框写出诊断信息；用户取消返回 `null`。 */
export function exportDiagnostics(): Promise<string | null> {
  return invoke<string | null>("export_diagnostics");
}

/** 数据目录占用与历史库统计（设置页「关于与数据」分区）。 */
export function dataStats(): Promise<DataStats> {
  return invoke<DataStats>("data_stats");
}

/** 在系统文件管理器中打开日志目录。 */
export function openLogsDir(): Promise<void> {
  return invoke<void>("open_logs_dir");
}
