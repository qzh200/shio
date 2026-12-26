import { Keyboard } from "lucide-react";
import { PAGES, type PageKey } from "@/lib/navigation";
import { formatAccelerator, GLOBAL_SHORTCUT_ACTIONS } from "@/lib/shortcuts";
import type { Settings } from "@/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";

const WINDOW_SHORTCUTS: ReadonlyArray<{ tokens: string[]; label: string }> = [
  { tokens: ["Ctrl", "K"], label: "命令面板" },
  ...PAGES.map((page) => ({ tokens: ["Ctrl", page.shortcut], label: page.label })),
];

function ShortcutTokens({ accelerator }: { accelerator: string }) {
  const tokens = formatAccelerator(accelerator);
  if (tokens.length === 0) {
    return <span className="text-[11.5px] text-ink-faint">未绑定</span>;
  }
  return (
    <span className="flex flex-wrap items-center justify-end gap-1">
      {tokens.map((token, index) => (
        <Kbd key={`${token}-${index}`}>{token}</Kbd>
      ))}
    </span>
  );
}

export interface ShortcutHelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: Settings | undefined;
  onNavigate: (page: PageKey, section?: string) => void;
}

/** 快捷键帮助：窗口内快捷键与当前全局快捷键一览。 */
export function ShortcutHelpDialog({
  open,
  onOpenChange,
  settings,
  onNavigate,
}: ShortcutHelpDialogProps) {
  const handleEditShortcuts = () => {
    onOpenChange(false);
    onNavigate("settings", "shortcuts");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg gap-4 p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-primary" aria-hidden="true" />
            快捷键
          </DialogTitle>
          <DialogDescription>
            窗口内快捷键与全局快捷键一览；按 <Kbd>?</Kbd> 可随时再次打开本帮助。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
          <section aria-labelledby="shortcut-help-window">
            <h3
              id="shortcut-help-window"
              className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint"
            >
              窗口内
            </h3>
            <dl className="panel-inset flex flex-col gap-2.5 p-4">
              {WINDOW_SHORTCUTS.map((shortcut) => (
                <div
                  key={shortcut.label}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"
                >
                  <dt className="text-ink-muted">{shortcut.label}</dt>
                  <dd className="flex items-center gap-1">
                    {shortcut.tokens.map((token, index) => (
                      <Kbd key={`${token}-${index}`}>{token}</Kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          <section aria-labelledby="shortcut-help-global">
            <h3
              id="shortcut-help-global"
              className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint"
            >
              全局（任意窗口生效）
            </h3>
            {settings ? (
              <dl className="panel-inset flex flex-col gap-3 p-4">
                {GLOBAL_SHORTCUT_ACTIONS.map((meta) => (
                  <div
                    key={meta.action}
                    className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px]"
                  >
                    <dt className="min-w-0">
                      <span className="block text-ink-muted">{meta.label}</span>
                      <span className="block text-[11px] leading-relaxed text-ink-faint">
                        {meta.description}
                      </span>
                    </dt>
                    <dd className="shrink-0">
                      <ShortcutTokens accelerator={settings.general.shortcuts[meta.action]} />
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="panel-inset p-4 text-[12.5px] text-ink-faint" aria-busy="true">
                正在读取设置…
              </p>
            )}
          </section>
        </div>

        <div className="flex justify-end border-t border-line pt-4">
          <Button variant="outline" size="sm" onClick={handleEditShortcuts}>
            在设置中修改
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
