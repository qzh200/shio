import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { LucideIcon } from "lucide-react";
import { useI18n } from "@/lib/i18n";
interface ContextMenuItemBase {
  icon?: LucideIcon;
  onSelect?: () => void;
  disabled?: boolean;
}
export type ContextMenuItem =
  | (ContextMenuItemBase & { separator: true; label?: string })
  | (ContextMenuItemBase & { separator?: false; label: string });
export interface ContextMenuState { x: number; y: number; items: ContextMenuItem[]; }
export function useContextMenu() {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const open = useCallback((event: { clientX: number; clientY: number; preventDefault: () => void }, items: ContextMenuItem[]) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, items });
  }, []);
  const close = useCallback(() => setMenu(null), []);
  return { menu, open, close };
}
function enabledItems(container: HTMLElement | null): HTMLButtonElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
}
/** 自定义右键菜单：固定在视口内、自动避让边缘，支持键盘导航，点击外部或按 Esc 关闭。 */
export function ContextMenu({ state, onClose }: { state: ContextMenuState | null; onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!state || !ref.current) { setPos(null); return; }
    const rect = ref.current.getBoundingClientRect();
    const left = Math.min(state.x, Math.max(8, window.innerWidth - rect.width - 8));
    const top = Math.min(state.y, Math.max(8, window.innerHeight - rect.height - 8));
    setPos((current) => current && current.left === left && current.top === top ? current : { left, top });
  }, [state]);
  useEffect(() => {
    if (!state) {
      if (restoreFocusRef.current) {
        restoreFocusRef.current = false;
        previousFocusRef.current?.focus();
      }
      previousFocusRef.current = null;
      return;
    }
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    restoreFocusRef.current = false;
    enabledItems(ref.current)[0]?.focus();
  }, [state]);
  useEffect(() => {
    if (!state) return;
    const onPointerDown = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        restoreFocusRef.current = true;
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [state, onClose]);
  if (!state) return null;
  const left = pos?.left ?? state.x, top = pos?.top ?? state.y;
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = enabledItems(ref.current);
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    else if (event.key === "ArrowUp") nextIndex = currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = items.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    items[nextIndex]?.focus();
  };
  return (
    <div ref={ref} role="menu" aria-label={t("右键菜单")} style={{ left, top }} onKeyDown={handleKeyDown} className="fixed z-[100] max-h-[min(70vh,420px)] min-w-[176px] max-w-[260px] overflow-y-auto rounded-lg border border-line-strong bg-[var(--surface-1)] p-1 text-xs text-ink shadow-lift">
      {state.items.map((item, index) => item.separator ? (
        <div key={`separator-${index}`} role="separator" className="my-1 h-px bg-line" />
      ) : (
        <button key={`${item.label}-${index}`} type="button" role="menuitem" tabIndex={-1} disabled={item.disabled} onClick={() => { onClose(); item.onSelect?.(); }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-ink outline-none transition-colors hover:bg-[var(--surface-2)] focus-visible:bg-[var(--surface-2)] disabled:pointer-events-none disabled:opacity-40">
          {item.icon ? <item.icon className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" /> : <span className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
          <span className="truncate">{item.label}</span>
        </button>
      ))}
    </div>
  );
}
