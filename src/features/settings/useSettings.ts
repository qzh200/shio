import { useCallback } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import {
  clearApiKey,
  getSettings,
  patchSettings,
  resetSettings,
  resetSettingsSection,
  secretStatus,
} from "@/lib/api/settings";
import type {
  ApiKeyField,
  SecretStatus,
  Settings,
  SettingsPatch,
  SettingsResetSection,
} from "@/types";

export const SETTINGS_QUERY_KEY = ["settings"] as const;
export const SECRET_STATUS_QUERY_KEY = ["secret-status"] as const;
export const MODEL_DOWNLOADS_QUERY_KEY = ["model-downloads"] as const;

/**
 * 每个 QueryClient 一条串行队列：同一窗口发出的设置补丁按序落盘，
 * 响应也按序返回，避免较早的响应覆盖较新的缓存。
 */
const queues = new WeakMap<QueryClient, Promise<unknown>>();

function enqueue<T>(client: QueryClient, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(client) ?? Promise.resolve();
  const run = previous.then(task, task);
  queues.set(client, run.catch(() => undefined));
  return run;
}

function invalidateDerived(client: QueryClient) {
  void client.invalidateQueries({ queryKey: ["engine-readiness"] });
  void client.invalidateQueries({ queryKey: SECRET_STATUS_QUERY_KEY });
  void client.invalidateQueries({ queryKey: ["shortcut-status"] });
  void client.invalidateQueries({ queryKey: ["whisper-models"] });
}

/** 设置查询（API Key 字段已脱敏为空）。 */
export function useSettingsData() {
  return useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: getSettings });
}

/** 各服务商 API Key 是否已保存（不返回明文）。 */
export function useSecretStatus() {
  return useQuery<SecretStatus>({ queryKey: SECRET_STATUS_QUERY_KEY, queryFn: secretStatus });
}

/**
 * 局部更新设置：串行落盘、更新 `["settings"]` 缓存并刷新派生查询。
 * 失败时弹出错误 toast 并返回 `null`，调用方保留本地输入即可重试。
 */
export function usePatchSettings(): (patch: SettingsPatch) => Promise<Settings | null> {
  const queryClient = useQueryClient();
  return useCallback(
    async (patch: SettingsPatch): Promise<Settings | null> => {
      try {
        const saved = await enqueue(queryClient, () => patchSettings(patch));
        queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
        invalidateDerived(queryClient);
        return saved;
      } catch (error) {
        toast.error(`保存设置失败：${toErrorMessage(error)}`);
        return null;
      }
    },
    [queryClient],
  );
}

/** 只恢复某个分区的默认设置。 */
export function useResetSettingsSection(): (
  section: SettingsResetSection,
) => Promise<Settings | null> {
  const queryClient = useQueryClient();
  return useCallback(
    async (section: SettingsResetSection): Promise<Settings | null> => {
      try {
        const saved = await enqueue(queryClient, () => resetSettingsSection(section));
        queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
        invalidateDerived(queryClient);
        return saved;
      } catch (error) {
        toast.error(`恢复本节默认失败：${toErrorMessage(error)}`);
        return null;
      }
    },
    [queryClient],
  );
}

/** 恢复全部默认设置并清空系统凭据库中的 API Key。 */
export function useResetSettings(): () => Promise<Settings | null> {
  const queryClient = useQueryClient();
  return useCallback(async (): Promise<Settings | null> => {
    try {
      const saved = await enqueue(queryClient, () => resetSettings());
      queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
      invalidateDerived(queryClient);
      return saved;
    } catch (error) {
      toast.error(`恢复默认失败：${toErrorMessage(error)}`);
      return null;
    }
  }, [queryClient]);
}

/** 清除某个服务商已保存的 API Key。 */
export function useClearApiKey(): (field: ApiKeyField) => Promise<Settings | null> {
  const queryClient = useQueryClient();
  return useCallback(
    async (field: ApiKeyField): Promise<Settings | null> => {
      try {
        const saved = await enqueue(queryClient, () => clearApiKey(field));
        queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
        invalidateDerived(queryClient);
        return saved;
      } catch (error) {
        toast.error(`清除 API Key 失败：${toErrorMessage(error)}`);
        return null;
      }
    },
    [queryClient],
  );
}
