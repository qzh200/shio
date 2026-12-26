import { useState } from "react";
import { Eye, EyeOff, LoaderCircle, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { ApiKeyField } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useClearApiKey, useSecretStatus } from "@/features/settings/useSettings";
import { useDebouncedText } from "./useDebouncedText";

export interface SecretFieldProps {
  id: string;
  /** 对应的后端密钥字段（`secret_status` / `clear_api_key`）。 */
  field: ApiKeyField;
  /** 输入框可访问名称的补充标签，用于切换显示/隐藏按钮。 */
  inputLabel?: string;
  onCommit: (apiKey: string) => Promise<unknown | null> | void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * 已保存密钥永不回显：输入框只承载「本次新输入的密钥」，失焦 / Enter / 450ms 防抖提交。
 * 状态来自 `secret_status`（已保存 / 未配置）；清除需显式调用 `clear_api_key`。
 */
export function SecretField({
  id,
  field,
  inputLabel = "API Key",
  onCommit,
  placeholder = "输入新的 API Key",
  disabled,
  className,
}: SecretFieldProps) {
  const statusQuery = useSecretStatus();
  const clearApiKey = useClearApiKey();
  const [revealed, setRevealed] = useState(false);
  const [clearing, setClearing] = useState(false);
  const configured = statusQuery.data?.[field] ?? false;

  const keyField = useDebouncedText({
    value: "",
    onCommit,
    trim: true,
    resetOnCommit: true,
    allowEmptyCommit: false,
    disabled,
  });

  const handleClear = async () => {
    if (clearing || !configured) return;
    setClearing(true);
    try {
      const saved = await clearApiKey(field);
      if (saved) {
        toast.success("已清除 API Key");
      }
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="relative">
        <Input
          id={id}
          type={revealed ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          disabled={disabled}
          value={keyField.text}
          onChange={(event) => keyField.handleChange(event.target.value)}
          onFocus={keyField.handleFocus}
          onBlur={keyField.handleBlur}
          onKeyDown={keyField.handleKeyDown}
          className="pr-9"
        />
        <button
          type="button"
          aria-label={revealed ? `隐藏 ${inputLabel}` : `显示 ${inputLabel}`}
          aria-pressed={revealed}
          title={revealed ? "隐藏" : "显示"}
          disabled={disabled}
          onClick={() => setRevealed((current) => !current)}
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-md text-ink-faint transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:pointer-events-none disabled:opacity-50"
        >
          {revealed ? (
            <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          data-configured={configured ? "true" : "false"}
          className={cn(
            "flex items-center gap-1.5 text-[11.5px]",
            configured ? "text-success-text" : "text-ink-faint",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              configured ? "bg-success" : "bg-[var(--surface-3)] ring-1 ring-line-strong",
            )}
          />
          {statusQuery.isLoading ? "读取密钥状态…" : configured ? "已保存" : "未配置"}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs text-ink-muted hover:text-ink"
          onClick={() => void handleClear()}
          disabled={disabled || !configured || clearing}
          aria-busy={clearing}
        >
          {clearing ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          清除
        </Button>
      </div>
    </div>
  );
}
