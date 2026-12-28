import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";
export const Dialog = DialogPrimitive.Root;
export const DialogOverlay = React.forwardRef<React.ElementRef<typeof DialogPrimitive.Overlay>, React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>>(({ className, ...props }, ref) => <DialogPrimitive.Overlay ref={ref} className={cn("fixed inset-0 z-50 bg-black/55 backdrop-blur-[3px] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0", className)} {...props} />);
/** 居中外层用 flex 定位而非 translate，避免进出场缩放动画覆盖平移导致弹窗从侧边滑入。 */
export const DialogContent = React.forwardRef<React.ElementRef<typeof DialogPrimitive.Content>, React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>>(({ className, children, ...props }, ref) => {
  const { t } = useI18n();
  return (
    <DialogPrimitive.Portal>
      <DialogOverlay />
      <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
        <DialogPrimitive.Content ref={ref} className={cn("pointer-events-auto relative grid max-h-[calc(100vh-2rem)] w-full max-w-sm gap-5 overflow-y-auto rounded-2xl border border-line-strong bg-[var(--surface-1)] p-5 text-ink shadow-lift duration-150 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95", className)} {...props}>
          {children}
          <DialogPrimitive.Close className="absolute right-4 top-4 rounded-lg p-1.5 text-ink-muted transition-colors hover:bg-[var(--surface-2)] hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:pointer-events-none"><X className="h-4 w-4" /><span className="sr-only">{t("关闭")}</span></DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </div>
    </DialogPrimitive.Portal>
  );
});
export function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) { return <div className={cn("flex flex-col gap-1.5 pr-6 text-left", className)} {...props} />; }
export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) { return <div className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)} {...props} />; }
export const DialogTitle = React.forwardRef<React.ElementRef<typeof DialogPrimitive.Title>, React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>>(({ className, ...props }, ref) => <DialogPrimitive.Title ref={ref} className={cn("text-[15px] font-semibold leading-6 tracking-tight text-ink outline-none", className)} {...props} />);
export const DialogDescription = React.forwardRef<React.ElementRef<typeof DialogPrimitive.Description>, React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>>(({ className, ...props }, ref) => <DialogPrimitive.Description ref={ref} className={cn("text-[13px] leading-relaxed text-ink-muted", className)} {...props} />);
export interface DialogShellProps extends Omit<React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>, "title" | "children"> {
  open?: boolean; onOpenChange?: (open: boolean) => void; onClose?: () => void; busy?: boolean;
  title: React.ReactNode; description?: React.ReactNode; footer?: React.ReactNode; footerClassName?: string; error?: string | null; children?: React.ReactNode;
  titleRef?: React.Ref<HTMLHeadingElement>; titleProps?: Omit<React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>, "children">; descriptionProps?: Omit<React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>, "children">;
}
/** 统一的居中弹窗：标题、描述、内容、错误提示与操作区复用同一套壳层和关闭规则。 */
export function DialogShell({ open = true, onOpenChange, onClose, busy = false, title, description, footer, footerClassName, error, children, titleRef, titleProps, descriptionProps, ...contentProps }: DialogShellProps) {
  const handleOpenChange = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange?.(next);
    if (!next) onClose?.();
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent {...contentProps}>
        <DialogHeader><DialogTitle ref={titleRef} {...titleProps}>{title}</DialogTitle>{description !== undefined ? <DialogDescription {...descriptionProps}>{description}</DialogDescription> : null}</DialogHeader>
        {children}
        {error ? <div role="alert" className="break-words rounded-lg border border-destructive/25 bg-destructive/[0.07] px-3 py-2 text-xs leading-relaxed text-destructive-text">{error}</div> : null}
        {footer ? <DialogFooter className={footerClassName}>{footer}</DialogFooter> : null}
      </DialogContent>
    </Dialog>
  );
}
