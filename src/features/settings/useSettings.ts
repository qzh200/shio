import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { clearApiKey, getSettings, patchSettings, resetSettings, resetSettingsSection, secretStatus } from "@/lib/api/settings";
import { useI18n } from "@/lib/i18n";
import type { ApiKeyField, SecretStatus, Settings, SettingsPatch, SettingsResetSection } from "@/types";
export const SETTINGS_QUERY_KEY = ["settings"] as const;
export const SECRET_STATUS_QUERY_KEY = ["secret-status"] as const;
export const MODEL_DOWNLOADS_QUERY_KEY = ["model-downloads"] as const;
export const SPEECH_MODELS_QUERY_KEY = ["speech-models"] as const;
/** 每个 QueryClient 一条串行队列：同一窗口发出的设置补丁按序落盘。 */
const queues = new WeakMap<QueryClient, Promise<unknown>>();
function enqueue<T>(client: QueryClient, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(client) ?? Promise.resolve(), run = previous.then(task, task);
  queues.set(client, run.catch(() => undefined));
  return run;
}
export interface SettingsSaveStatus { pending: number; lastSavedAt: number | null }
let saveStatus: SettingsSaveStatus = { pending: 0, lastSavedAt: null };
const saveStatusListeners = new Set<() => void>();
function setSaveStatus(next: SettingsSaveStatus) { saveStatus = next; for (const listener of saveStatusListeners) listener(); }
function subscribeSaveStatus(listener: () => void) { saveStatusListeners.add(listener); return () => { saveStatusListeners.delete(listener); }; }
const getSaveStatus = () => saveStatus;
const beginSave = () => setSaveStatus({ ...saveStatus, pending: saveStatus.pending + 1 });
const endSave = (saved: boolean) => setSaveStatus({ pending: Math.max(0, saveStatus.pending - 1), lastSavedAt: saved ? Date.now() : saveStatus.lastSavedAt });
/** 订阅设置自动保存状态：在途补丁数与最近一次成功保存时间。 */
export function useSettingsSaveStatus(): SettingsSaveStatus {
  return useSyncExternalStore(subscribeSaveStatus, getSaveStatus, getSaveStatus);
}
const invalidateDerived = (client: QueryClient) => {
  for (const queryKey of [["engine-readiness"], SECRET_STATUS_QUERY_KEY, ["shortcut-status"], SPEECH_MODELS_QUERY_KEY, ["runtime-stats"], ["usage-stats"], ["sessions"], ["data-stats"]]) void client.invalidateQueries({ queryKey });
};
function useSettingsMutation<TArg>(task: (arg: TArg) => Promise<Settings>, errorPrefix: string) {
  const queryClient = useQueryClient();
  const { t } = useI18n();
  return useCallback(async (arg: TArg): Promise<Settings | null> => {
    beginSave();
    try {
      const saved = await enqueue(queryClient, () => task(arg));
      queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
      invalidateDerived(queryClient);
      endSave(true);
      return saved;
    } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t(errorPrefix), error: toErrorMessage(error) })); endSave(false); return null; }
  }, [queryClient, t, errorPrefix]);
}
export const useSettingsData = () => useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: getSettings });
export const useSecretStatus = () => useQuery<SecretStatus>({ queryKey: SECRET_STATUS_QUERY_KEY, queryFn: secretStatus });
export const usePatchSettings = (): ((patch: SettingsPatch) => Promise<Settings | null>) => useSettingsMutation<SettingsPatch>(patchSettings, "保存设置失败");
export const useResetSettingsSection = (): ((section: SettingsResetSection) => Promise<Settings | null>) => useSettingsMutation<SettingsResetSection>(resetSettingsSection, "恢复本节默认失败");
export const useResetSettings = (): (() => Promise<Settings | null>) => useSettingsMutation<void>(() => resetSettings(), "恢复默认失败");
export const useClearApiKey = (): ((field: ApiKeyField) => Promise<Settings | null>) => useSettingsMutation<ApiKeyField>(clearApiKey, "清除 API Key 失败");
/** 服务商连接测试的共享状态：等待在途补丁落盘，再用最新缓存测试。 */
export function useProviderTest<T>(settings: Settings, run: (latest: Settings) => Promise<T>, onSuccess: (output: T) => void, failPrefix: string) {
  const queryClient = useQueryClient(), patch = usePatchSettings(), { t } = useI18n();
  const latest = useRef<Promise<unknown>>(Promise.resolve());
  const [testing, setTesting] = useState(false), [result, setResult] = useState<T | null>(null), [failure, setFailure] = useState<string | null>(null);
  const apply = (next: SettingsPatch) => { const promise = patch(next); latest.current = promise; return promise; };
  const reset = () => { setResult(null); setFailure(null); };
  const test = async () => {
    if (testing) return;
    setTesting(true); setFailure(null);
    try {
      await latest.current.catch(() => undefined);
      const output = await run(queryClient.getQueryData<Settings>(SETTINGS_QUERY_KEY) ?? settings);
      setResult(output); onSuccess(output);
    } catch (error) { const message = toErrorMessage(error); setFailure(message); toast.error(t("{prefix}：{error}", { prefix: t(failPrefix), error: message })); } finally { setTesting(false); }
  };
  return { apply, reset, test, testing, result, failure };
}
