import { useQuery } from "@tanstack/react-query";
import { getSettings } from "@/lib/api/settings";
import { usePipeline } from "@/features/live/usePipeline";
import { ACTIVE_PHASES, PHASE_META } from "@/lib/pipeline-status";
import { cn } from "@/lib/utils";
import type { AsrProviderKind, TranslationProviderKind } from "@/types";

const ASR_LABELS: Record<AsrProviderKind, string> = {
  whisper_local: "本地 Whisper",
  openai: "OpenAI 兼容",
};

const TRANSLATION_LABELS: Record<TranslationProviderKind, string> = {
  google: "Google 翻译",
  deepl: "DeepL",
  microsoft: "Microsoft Translator",
  llm: "LLM",
  libretranslate: "LibreTranslate",
};

/** 底部状态条：当前管线阶段与「识别 → 翻译」链路，类似桌面开发工具的状态栏。 */
export function StatusBar() {
  const { state, segmentCount } = usePipeline();
  const meta = PHASE_META[state.phase];
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: getSettings,
  });
  const chain = settings
    ? `${ASR_LABELS[settings.asr.provider]} → ${TRANSLATION_LABELS[settings.translation.provider]}`
    : "—";

  return (
    <footer className="flex h-6 shrink-0 items-center justify-between gap-4 border-t border-border bg-[var(--chrome)] px-3 text-[11px] text-muted-foreground">
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          data-testid="statusbar-phase-dot"
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            meta.dot,
            state.running && ACTIVE_PHASES[state.phase] && "motion-safe:animate-pulse",
          )}
        />
        <span className="font-medium text-foreground/80">{meta.label}</span>
        {state.running ? (
          <span className="font-mono tabular-nums text-muted-foreground/80">
            {segmentCount} 段
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-3">
        <span className="hidden truncate sm:inline">{chain}</span>
        <span className="hidden font-mono text-muted-foreground/70 md:inline">Ctrl 1–3 切换</span>
      </div>
    </footer>
  );
}
