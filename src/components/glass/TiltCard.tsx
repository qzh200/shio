import * as React from "react";
import { motion, useMotionValue, useReducedMotion, useSpring } from "framer-motion";
import { cn } from "@/lib/utils";

export interface TiltCardProps {
  className?: string;
  children?: React.ReactNode;
  /** 最大倾角（度），默认 ±3°。 */
  maxTilt?: number;
}

/**
 * 指针跟随的轻微 3D 透视卡片：相对中心 -1..1 映射到 ±maxTilt，
 * 离开/取消时回弹回正；`prefers-reduced-motion` 时退化为普通 div。
 */
export function TiltCard({ className, children, maxTilt = 3 }: TiltCardProps) {
  const reducedMotion = useReducedMotion();
  const rotateXTarget = useMotionValue(0);
  const rotateYTarget = useMotionValue(0);
  const rotateX = useSpring(rotateXTarget, { stiffness: 260, damping: 22 });
  const rotateY = useSpring(rotateYTarget, { stiffness: 260, damping: 22 });

  if (reducedMotion) {
    return <div className={className}>{children}</div>;
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    // 相对中心：中心为 0，右/下边缘为 +1，左/上边缘为 -1，对应 ±maxTilt 度。
    const relativeX = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
    const relativeY = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
    rotateYTarget.set(relativeX * maxTilt);
    rotateXTarget.set(-relativeY * maxTilt);
  };

  const resetTilt = () => {
    rotateXTarget.set(0);
    rotateYTarget.set(0);
  };

  return (
    <motion.div
      className={cn("will-change-transform [transform-style:preserve-3d]", className)}
      style={{ rotateX, rotateY, transformPerspective: 900 }}
      onPointerMove={handlePointerMove}
      onPointerLeave={resetTilt}
      onPointerCancel={resetTilt}
    >
      {children}
    </motion.div>
  );
}
