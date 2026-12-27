import type { PipelinePhase } from "@/types";
/** 会话级状态：识别/翻译是逐段的瞬时活动，不切换顶部状态标签，避免高频抖动。 */
export type SessionPhase = Exclude<PipelinePhase, "recognizing" | "translating">;
export interface PhaseMeta { label: string; dot: string }
export const sessionPhase = (phase: PipelinePhase): SessionPhase => (phase === "recognizing" || phase === "translating" ? "listening" : phase);
export const PHASE_META: Record<SessionPhase, PhaseMeta> = {
  idle: { label: "待机", dot: "bg-muted-foreground/60" }, listening: { label: "监听中", dot: "bg-success" }, paused: { label: "已暂停", dot: "bg-muted-foreground/60" }, error: { label: "错误", dot: "bg-destructive" },
  reconnecting: { label: "重连中", dot: "bg-warning" },
};
export const ACTIVE_PHASES: Record<PipelinePhase, boolean> = { idle: false, listening: true, paused: false, recognizing: true, translating: true, error: false, reconnecting: true };
/** 会话进行中提示：即时生效项与下次会话生效项的区分。 */
export const RUNNING_NOTICE = "翻译服务、分段参数与术语表即时生效，识别引擎/音频来源/模型在下次会话生效";
