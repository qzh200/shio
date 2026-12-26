import type { PipelinePhase } from "@/types";
export interface PhaseMeta {
  label: string;
  dot: string;
}
export const PHASE_META: Record<PipelinePhase, PhaseMeta> = {
  idle: { label: "待机", dot: "bg-muted-foreground/60" },
  listening: { label: "监听中", dot: "bg-success" },
  paused: { label: "已暂停", dot: "bg-muted-foreground/60" },
  recognizing: { label: "识别中", dot: "bg-warning" },
  translating: { label: "翻译中", dot: "bg-primary" },
  error: { label: "错误", dot: "bg-destructive" },
  reconnecting: { label: "重连中", dot: "bg-warning" },
};
export const ACTIVE_PHASES: Record<PipelinePhase, boolean> = {
  idle: false,
  listening: true,
  paused: false,
  recognizing: true,
  translating: true,
  error: false,
  reconnecting: true,
};
