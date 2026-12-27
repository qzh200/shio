import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

const WAVE_PATH = "M6 17.5 C 10 11.8, 14.6 11.8, 17.5 15.6 S 23.2 19.4, 26 14.5";
const UNDERLINE = { x: 9.4, y: 22.8, width: 13.2, height: 2.6, rx: 1.3 } as const;

function AnimatedBrandMark({ className }: { className?: string }) {
  const reducedMotion = useReducedMotion() ?? false;
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false" className={cn("block shrink-0", className)}>
      <motion.path
        d={WAVE_PATH}
        stroke="var(--text-strong)"
        strokeWidth="3"
        strokeLinecap="round"
        initial={reducedMotion ? { opacity: 1 } : { pathLength: 0, opacity: 0 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={reducedMotion ? { duration: 0 } : { pathLength: { duration: 0.95, ease: [0.65, 0, 0.35, 1] }, opacity: { duration: 0.16 } }}
      />
      <motion.rect
        {...UNDERLINE}
        fill="hsl(var(--primary))"
        style={{ originX: 0.5, originY: 0.5 }}
        initial={reducedMotion ? { opacity: 1 } : { scaleX: 0, opacity: 0 }}
        animate={{ scaleX: 1, opacity: 1 }}
        transition={reducedMotion ? { duration: 0 } : { scaleX: { delay: 0.58, duration: 0.46, ease: [0.22, 1, 0.36, 1] }, opacity: { delay: 0.58, duration: 0.16 } }}
      />
    </svg>
  );
}

/** Shio 品牌标记：潮汐波形 + 青绿底线；`animated` 时按绘制动画入场（启动画面使用）。 */
export function BrandMark({ className, animated = false }: { className?: string; animated?: boolean }) {
  if (animated) return <AnimatedBrandMark className={className} />;
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false" className={cn("block shrink-0", className)}>
      <path d={WAVE_PATH} stroke="var(--text-strong)" strokeWidth="3" strokeLinecap="round" />
      <rect {...UNDERLINE} fill="hsl(var(--primary))" />
    </svg>
  );
}
