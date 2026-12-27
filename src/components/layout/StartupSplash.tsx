import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { BrandMark } from "./BrandMark";
import { useI18n } from "@/lib/i18n";

const MIN_VISIBLE_MS = 1400;
const REDUCED_MIN_VISIBLE_MS = 400;
const MAX_WAIT_MS = 3000;
const EXIT_MS = 340;
const REDUCED_EXIT_MS = 120;

/** 启动画面：主窗口挂载时播放品牌绘制动画，设置读取完成且达到最短展示时间后淡出。 */
export function StartupSplash({ ready, onDismiss }: { ready: boolean; onDismiss: () => void }) {
  const { t } = useI18n();
  const reducedMotion = useReducedMotion() ?? false;
  const [minElapsed, setMinElapsed] = useState(false);
  const [maxElapsed, setMaxElapsed] = useState(false);
  const minVisibleMs = reducedMotion ? REDUCED_MIN_VISIBLE_MS : MIN_VISIBLE_MS;
  const exitMs = reducedMotion ? REDUCED_EXIT_MS : EXIT_MS;

  useEffect(() => {
    const minTimer = window.setTimeout(() => setMinElapsed(true), minVisibleMs);
    const maxTimer = window.setTimeout(() => setMaxElapsed(true), MAX_WAIT_MS);
    return () => { window.clearTimeout(minTimer); window.clearTimeout(maxTimer); };
  }, [minVisibleMs]);

  const leaving = minElapsed && (ready || maxElapsed);

  useEffect(() => {
    if (!leaving) return;
    // 后台窗口或测试环境可能不触发动画完成回调，超时兜底移除遮罩。
    const fallback = window.setTimeout(onDismiss, exitMs + 120);
    return () => window.clearTimeout(fallback);
  }, [leaving, onDismiss, exitMs]);

  return (
    <motion.div
      data-testid="startup-splash"
      role="status"
      aria-label={t("正在启动")}
      initial={{ opacity: 1 }}
      animate={{ opacity: leaving ? 0 : 1 }}
      transition={{ duration: leaving ? exitMs / 1000 : 0, ease: [0.22, 1, 0.36, 1] }}
      onAnimationComplete={() => { if (leaving) onDismiss(); }}
      className="fixed inset-0 z-[100] flex items-center justify-center overflow-hidden bg-[var(--canvas)]"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{ backgroundImage: "radial-gradient(1100px 560px at 6% -12%, var(--canvas-glow-1), transparent 62%), radial-gradient(900px 520px at 100% -6%, var(--canvas-glow-2), transparent 58%)" }}
      />
      <div aria-hidden="true" className="grid-noise pointer-events-none absolute inset-0 opacity-40" />
      <div className="relative flex flex-col items-center">
        <div className="relative flex h-28 w-28 items-center justify-center">
          {reducedMotion ? null : (
            <motion.span
              aria-hidden="true"
              className="absolute inset-0 rounded-full border border-[hsl(var(--primary)/0.4)]"
              initial={{ scale: 0.55, opacity: 0 }}
              animate={{ scale: 1.55, opacity: [0, 0.55, 0] }}
              transition={{ delay: 0.15, duration: 1.25, times: [0, 0.35, 1], ease: [0.2, 0.7, 0.3, 1] }}
            />
          )}
          <BrandMark animated className="h-20 w-20" />
        </div>
        <motion.p
          className="mt-5 pl-[0.2em] text-[22px] font-semibold leading-none tracking-[0.2em] text-ink"
          initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reducedMotion ? { duration: 0 } : { delay: 0.42, duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
        >
          Shio
        </motion.p>
        <div aria-hidden="true" className="mt-6 h-[2px] w-24 overflow-hidden rounded-full bg-[var(--border-strong)]">
          <motion.span
            className="block h-full w-full origin-left rounded-full bg-[hsl(var(--primary))]"
            initial={reducedMotion ? { scaleX: 1 } : { scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={reducedMotion ? { duration: 0 } : { duration: minVisibleMs / 1000, ease: [0.22, 1, 0.36, 1] }}
          />
        </div>
      </div>
    </motion.div>
  );
}
