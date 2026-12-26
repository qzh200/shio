import { LoaderCircle, Pause, Play, Square } from "lucide-react";
import { PHASE_ICONS } from "@/lib/icons";
import { ACTIVE_PHASES, PHASE_META } from "@/lib/pipeline-status";
import { ASR_LABELS, TRANSLATION_LABELS } from "@/lib/providers";
import { cn } from "@/lib/utils";
import type {
  AudioDeviceInfo,
  AudioSettings,
  AudioSourceKind,
  PipelineState,
  Settings,
} from "@/types";
import { Button } from "@/components/ui/button";
import { LevelMeter } from "./LevelMeter";
import { SessionStats } from "./SessionStats";
import { SourceControl } from "./SourceControl";

export interface SessionDeckProps {
  state: PipelineState;
  hasError: boolean;
  running: boolean;
  level: number;
  segmentCount: number;
  averageLatency: number | null;
  elapsedSec: number;
  settings?: Settings;
  devices: AudioDeviceInfo[];
  devicesLoading: boolean;
  settingsError: boolean;
  controlsDisabled: boolean;
  disabledHint?: string;
  pending: PipelinePending;
  buttonLabel: string;
  onSourceChange: (source: AudioSourceKind) => void;
  onDeviceChange: (deviceId: string) => void;
  onToggle: () => void;
  onPause: () => void;
  onResume: () => void;
  audio?: AudioSettings;
}

export type PipelinePending = "start" | "stop" | "pause" | "resume" | null;

/** 实时页核心控制台：相位环、引擎链路、音频输入、主操作与会话统计。 */
export function SessionDeck({
  state,
  hasError,
  running,
  level,
  segmentCount,
  averageLatency,
  elapsedSec,
  settings,
  devices,
  devicesLoading,
  settingsError,
  controlsDisabled,
  disabledHint,
  pending,
  buttonLabel,
  onSourceChange,
  onDeviceChange,
  onToggle,
  onPause,
  onResume,
  audio,
}: SessionDeckProps) {
  const meta = PHASE_META[state.phase];
  const PhaseIcon = PHASE_ICONS[state.phase];
  const active = running && ACTIVE_PHASES[state.phase];
  const paused = running && state.phase === "paused";
  const controlsLocked = pending !== null || settings === undefined;
  const chain = settings
    ? `${ASR_LABELS[settings.asr.provider]} → ${TRANSLATION_LABELS[settings.translation.provider]}`
    : "正在读取引擎配置…";

  return (
    <section
      aria-label="会话控制"
      className="panel relative shrink-0 overflow-hidden p-4 md:p-5"
    >
      {/* 运行时的潮汐光晕：只做氛围，不影响文字对比度 */}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute -left-20 -top-28 h-64 w-64 rounded-full bg-[var(--accent-soft-strong)] blur-3xl transition-opacity duration-500",
          running ? "opacity-100" : "opacity-0",
        )}
      />

      <div className="relative flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="relative flex h-11 w-11 shrink-0 items-center justify-center">
              {active ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 rounded-full border border-primary/50 motion-safe:animate-tide-ring"
                />
              ) : null}
              <span className="relative flex h-11 w-11 items-center justify-center rounded-full border border-line-strong bg-[var(--surface-2)]">
                <PhaseIcon
                  className={cn("h-5 w-5", running ? "text-primary" : "text-ink-faint")}
                  aria-hidden="true"
                />
              </span>
              <span
                aria-hidden="true"
                className={cn(
                  "absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-[var(--surface-1)]",
                  meta.dot,
                )}
              />
            </span>

            <div className="min-w-0">
              <span
                role="status"
                aria-live="polite"
                className="flex items-center gap-2 text-[15px] font-semibold leading-5 text-ink"
              >
                {meta.label}
                {hasError && state.phase !== "error" ? (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-destructive"
                  />
                ) : null}
              </span>
              <p className="mt-0.5 truncate text-[11.5px] text-ink-muted">{chain}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {running ? (
              <Button
                size="lg"
                className="min-w-[108px] rounded-full"
                variant="outline"
                onClick={paused ? onResume : onPause}
                disabled={controlsLocked}
                aria-busy={pending === "pause" || pending === "resume"}
              >
                {pending === "pause" || pending === "resume" ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : paused ? (
                  <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                ) : (
                  <Pause className="h-3 w-3 fill-current" aria-hidden="true" />
                )}
                {paused ? "继续翻译" : "暂停"}
              </Button>
            ) : null}
            <Button
              size="lg"
              className={cn(
                "min-w-[118px] shrink-0 rounded-full",
                running &&
                  "hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive-text",
              )}
              variant={running ? "outline" : "default"}
              onClick={onToggle}
              disabled={controlsLocked}
              aria-busy={pending === "start" || pending === "stop"}
            >
              {pending === "start" || pending === "stop" ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : running ? (
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              ) : (
                <Play className="h-3 w-3 fill-current" aria-hidden="true" />
              )}
              {buttonLabel}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[11px] font-medium text-ink-faint">音频输入</span>
          <SourceControl
            audio={audio}
            devices={devices}
            devicesLoading={devicesLoading}
            disabled={controlsDisabled}
            disabledHint={disabledHint}
            settingsError={settingsError}
            onSourceChange={onSourceChange}
            onDeviceChange={onDeviceChange}
          />
        </div>

        <div className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-end">
          <SessionStats
            segmentCount={segmentCount}
            averageLatency={averageLatency}
            elapsedSec={elapsedSec}
            className="w-full sm:w-[310px] sm:shrink-0"
          />
          <LevelMeter
            level={level}
            active={running}
            threshold={audio?.threshold}
            className="min-w-0 flex-1"
          />
        </div>
      </div>
    </section>
  );
}
