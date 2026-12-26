import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { onSettingsChanged, type UnlistenFn } from "@/lib/api/events";
import { getSettings, resetSettings, saveSettings } from "@/lib/api/settings";
import type { Settings } from "@/types";

const SETTINGS_QUERY_KEY = ["settings"] as const;

/** 两个设置快照除主窗口宽高外是否完全一致。 */
function sameSettingsExceptMainWindowSize(a: Settings, b: Settings): boolean {
  const normalize = (settings: Settings) =>
    JSON.stringify({
      ...settings,
      general: { ...settings.general, mainWindowWidth: 0, mainWindowHeight: 0 },
    });
  return normalize(a) === normalize(b);
}

export interface UseSettingsResult {
  /** 当前表单草稿；设置加载完成前为 `null`。 */
  draft: Settings | null;
  updateDraft: (updater: (previous: Settings) => Settings) => void;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  error: unknown;
  retry: () => void;
  saving: boolean;
  resetting: boolean;
  saveError: string | null;
  save: () => Promise<boolean>;
  reset: () => Promise<boolean>;
}

export function useSettings(): UseSettingsResult {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: getSettings });
  const cached = query.data ?? null;
  const [draft, setDraftState] = useState<Settings | null>(cached);
  const draftRef = useRef<Settings | null>(cached);
  const lastDataRef = useRef<Settings | undefined>(query.data);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const resettingRef = useRef(false);

  const replaceDraft = useCallback((next: Settings | null) => {
    draftRef.current = next;
    setDraftState(next);
  }, []);

  // 查询缓存变化（首次加载、save/reset 返回值、settings-changed 外部事件）同步到草稿。
  useEffect(() => {
    if (query.data !== undefined && query.data !== lastDataRef.current) {
      lastDataRef.current = query.data;
      replaceDraft(query.data);
      setSaveError(null);
    }
  }, [query.data, replaceDraft]);

  // 其他窗口或托盘修改设置时，同步到表单与查询缓存。
  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    onSettingsChanged((next) => {
      const previous = lastDataRef.current;
      if (previous !== undefined && sameSettingsExceptMainWindowSize(previous, next)) {
        // 查询缓存默认做结构共享，返回的是实际写入的新对象；同步后 query.data effect 不会再重置草稿。
        const stored = queryClient.setQueryData<Settings>(SETTINGS_QUERY_KEY, next);
        lastDataRef.current = stored ?? next;
        const draft = draftRef.current;
        if (
          draft !== null &&
          draft.general.mainWindowWidth === previous.general.mainWindowWidth &&
          draft.general.mainWindowHeight === previous.general.mainWindowHeight &&
          (draft.general.mainWindowWidth !== next.general.mainWindowWidth ||
            draft.general.mainWindowHeight !== next.general.mainWindowHeight)
        ) {
          replaceDraft({
            ...draft,
            general: {
              ...draft.general,
              mainWindowWidth: next.general.mainWindowWidth,
              mainWindowHeight: next.general.mainWindowHeight,
            },
          });
        }
        return;
      }
      queryClient.setQueryData(SETTINGS_QUERY_KEY, next);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error: unknown) => {
        console.error("订阅 settings-changed 事件失败", error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [queryClient, replaceDraft]);

  const updateDraft = useCallback(
    (updater: (previous: Settings) => Settings) => {
      const previous = draftRef.current;
      if (previous === null) return;
      replaceDraft(updater(previous));
      setSaveError(null);
    },
    [replaceDraft],
  );

  const save = useCallback(async (): Promise<boolean> => {
    const current = draftRef.current;
    if (current === null || savingRef.current || resettingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await saveSettings(current);
      lastDataRef.current = saved;
      replaceDraft(saved);
      queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
      toast.success("设置已保存");
      return true;
    } catch (error) {
      const message = `保存设置失败：${toErrorMessage(error)}`;
      setSaveError(message);
      toast.error(message);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [queryClient, replaceDraft]);

  const reset = useCallback(async (): Promise<boolean> => {
    if (savingRef.current || resettingRef.current) return false;
    resettingRef.current = true;
    setResetting(true);
    setSaveError(null);
    try {
      const defaults = await resetSettings();
      lastDataRef.current = defaults;
      replaceDraft(defaults);
      queryClient.setQueryData(SETTINGS_QUERY_KEY, defaults);
      toast.success("已恢复默认设置");
      return true;
    } catch (error) {
      const message = `恢复默认失败：${toErrorMessage(error)}`;
      setSaveError(message);
      toast.error(message);
      return false;
    } finally {
      resettingRef.current = false;
      setResetting(false);
    }
  }, [queryClient, replaceDraft]);

  return {
    draft,
    updateDraft,
    isLoading: query.isLoading,
    isError: query.isError,
    isFetching: query.isFetching,
    error: query.error,
    retry: () => {
      void query.refetch();
    },
    saving,
    resetting,
    saveError,
    save,
    reset,
  };
}
