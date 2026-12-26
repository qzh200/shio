import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { shortcutStatus } from "@/lib/api/app";
import {
  GLOBAL_SHORTCUT_ACTIONS,
  WINDOW_SHORTCUTS,
  acceleratorFromEvent,
  formatAccelerator,
  validateShortcuts,
  type ShortcutAction,
} from "@/lib/shortcuts";
import type { ShortcutSettings } from "@/types";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { usePatchSettings } from "../useSettings";

export interface ShortcutsSectionProps {
  value: ShortcutSettings;
}

/** 全局快捷键录制/清除/校验 + 窗口内固定快捷键展示。 */
export function ShortcutsSection({ value }: ShortcutsSectionProps) {
  const patch = usePatchSettings();
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: ["shortcut-status"],
    queryFn: shortcutStatus,
  });
  const failedShortcuts = (statusQuery.data ?? []).filter(
    (entry) => entry.registered === false && entry.error !== null,
  );

  useEffect(() => {
    setValidationError(null);
  }, [value]);

  const applyShortcut = (action: ShortcutAction, accelerator: string): boolean => {
    const candidate: ShortcutSettings = { ...value, [action]: accelerator };
    const validation = validateShortcuts(candidate);
    if (validation !== null) {
      setValidationError(validation);
      return false;
    }
    setValidationError(null);
    void patch({ general: { shortcuts: { [action]: accelerator } } });
    return true;
  };

  // 录制快捷键：捕获阶段拦截按键，Esc 取消，Backspace/Delete 解绑。
  useEffect(() => {
    if (recording === null) return;
    const action = recording;
    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        return;
      }
      const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      if (plain && (event.key === "Backspace" || event.key === "Delete")) {
        applyShortcut(action, "");
        setRecording(null);
        return;
      }
      const accelerator = acceleratorFromEvent(event);
      if (accelerator === null) return;
      applyShortcut(action, accelerator);
      setRecording(null);
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [recording, value, patch]);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <span className="pb-1 text-[11px] font-medium text-ink-faint">全局</span>
        <div className="flex flex-col divide-y divide-line">
          {GLOBAL_SHORTCUT_ACTIONS.map((meta) => {
            const binding = value[meta.action];
            const tokens = formatAccelerator(binding);
            const isRecording = recording === meta.action;
            return (
              <div
                key={meta.action}
                role="group"
                aria-label={meta.label}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3 text-[12.5px] first:pt-0 last:pb-0"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="text-ink">{meta.label}</p>
                  <p className="text-[11px] leading-relaxed text-ink-faint">{meta.description}</p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="flex items-center gap-1">
                    {tokens.length > 0 ? (
                      tokens.map((token, index) => (
                        <Kbd key={`${token}-${index}`}>{token}</Kbd>
                      ))
                    ) : (
                      <span className="text-[11.5px] text-ink-faint">未绑定</span>
                    )}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    aria-pressed={isRecording}
                    onClick={() => setRecording(isRecording ? null : meta.action)}
                  >
                    修改
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={binding.trim() === ""}
                    onClick={() => {
                      applyShortcut(meta.action, "");
                      if (isRecording) setRecording(null);
                    }}
                  >
                    清除
                  </Button>
                </div>
                {isRecording ? (
                  <p className="w-full text-[11px] font-medium text-primary">
                    请按下新的快捷键，按 Esc 取消
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
        {validationError ? (
          <p
            role="alert"
            className="mt-2 break-words rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-2.5 text-xs text-destructive-text"
          >
            {validationError}
          </p>
        ) : null}
        {failedShortcuts.length > 0 ? (
          <div
            role="alert"
            className="mt-2 rounded-xl border border-warning/25 bg-warning/[0.08] px-3.5 py-2.5 text-xs text-warning-text"
          >
            <p className="font-medium">部分全局快捷键未生效</p>
            <ul aria-label="未生效的快捷键" className="mt-1.5 flex flex-col gap-1">
              {failedShortcuts.map((entry) => (
                <li key={entry.action} className="flex items-start gap-2 leading-relaxed">
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {entry.accelerator} — {entry.error}（可能被其他程序占用）
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-5">
        <span className="text-[11px] font-medium text-ink-faint">窗口内</span>
        <dl className="grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
          {WINDOW_SHORTCUTS.map((shortcut) => (
            <div
              key={shortcut.keys}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"
            >
              <dt className="text-ink-muted">{shortcut.label}</dt>
              <dd>
                <Kbd>{shortcut.keys}</Kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
