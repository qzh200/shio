import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AudioLines,
  Check,
  Eye,
  History,
  Languages,
  Lock,
  Mic,
  Monitor,
  MonitorSpeaker,
  Moon,
  MousePointerClick,
  Move,
  Palette,
  Play,
  Search,
  Settings as SettingsIcon,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Unlock,
  Waves,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import {
  resetOverlayPosition,
  setOverlayClickThrough,
  toggleOverlay,
} from "@/lib/api/overlay";
import { getSettings, saveSettings } from "@/lib/api/settings";
import { PAGES, type PageKey } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import type { AudioSourceKind, Settings, ThemeMode } from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";

interface PaletteCommand {
  id: string;
  section: "导航" | "会话" | "音频" | "悬浮窗" | "界面" | "设置";
  label: string;
  hint?: string;
  keywords: string;
  icon: LucideIcon;
  run: () => void | Promise<void>;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  page: PageKey;
  /** 页面跳转；跳转到设置页时可携带目标分区 id。 */
  onNavigate: (page: PageKey, section?: string) => void;
}

const THEME_COMMANDS: ReadonlyArray<{
  mode: ThemeMode;
  label: string;
  keywords: string;
  icon: LucideIcon;
}> = [
  {
    mode: "system",
    label: "主题：跟随系统",
    keywords: "theme system 主题 外观 跟随系统 auto",
    icon: Monitor,
  },
  {
    mode: "light",
    label: "主题：浅色",
    keywords: "theme light 主题 外观 浅色 亮色",
    icon: Sun,
  },
  {
    mode: "dark",
    label: "主题：深色",
    keywords: "theme dark 主题 外观 深色 暗色",
    icon: Moon,
  },
];

const PAGE_COMMAND_ICONS: Record<PageKey, LucideIcon> = {
  live: Waves,
  history: History,
  settings: SettingsIcon,
};

const AUDIO_SOURCE_COMMANDS: ReadonlyArray<{
  source: AudioSourceKind;
  label: string;
  keywords: string;
  icon: LucideIcon;
}> = [
  {
    source: "loopback",
    label: "音频来源：系统声音",
    keywords: "audio source loopback system speaker 系统声音 音频来源 音源",
    icon: MonitorSpeaker,
  },
  {
    source: "microphone",
    label: "音频来源：麦克风",
    keywords: "audio source microphone mic 麦克风 音频来源 音源",
    icon: Mic,
  },
];

const SETTINGS_SECTION_COMMANDS: ReadonlyArray<{
  id: string;
  label: string;
  section: string;
  keywords: string;
  icon: LucideIcon;
}> = [
  {
    id: "settings-audio",
    label: "打开音频设置",
    section: "audio",
    keywords: "audio device source 音频 声音 麦克风 设置",
    icon: AudioLines,
  },
  {
    id: "settings-asr",
    label: "打开语音识别设置",
    section: "asr",
    keywords: "asr whisper model openai 语音识别 识别 设置",
    icon: Sparkles,
  },
  {
    id: "settings-translation",
    label: "打开翻译服务设置",
    section: "translation",
    keywords: "provider translation language deepl llm google 翻译 语言 设置",
    icon: Languages,
  },
  {
    id: "settings-overlay",
    label: "打开悬浮窗设置",
    section: "overlay",
    keywords: "overlay opacity font 悬浮窗 外观 设置",
    icon: Palette,
  },
  {
    id: "settings-general",
    label: "打开通用设置",
    section: "general",
    keywords: "general theme shortcuts data dir 通用 主题 快捷键 数据目录 设置",
    icon: SlidersHorizontal,
  },
];

/** `Ctrl/Cmd+K` 命令面板：键盘优先切换页面、启停会话、音频来源、悬浮窗与主题。 */
export function CommandPalette({ open, onOpenChange, page, onNavigate }: CommandPaletteProps) {
  const queryClient = useQueryClient();
  const { state, start, stop } = usePipeline();
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: getSettings,
    staleTime: 10_000,
  });
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    setBusy(false);
  }, [open]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const loadSettings = async (): Promise<Settings> =>
      queryClient.getQueryData<Settings>(["settings"]) ?? settings ?? (await getSettings());

    const applyTheme = async (mode: ThemeMode, label: string) => {
      try {
        const cached = await loadSettings();
        const next: Settings = { ...cached, general: { ...cached.general, theme: mode } };
        const saved = await saveSettings(next);
        queryClient.setQueryData(["settings"], saved);
        toast.success(`外观已切换：${label}`);
      } catch (error) {
        toast.error(`切换主题失败：${toErrorMessage(error)}`);
      }
    };

    const toggleSession = async () => {
      try {
        if (state.running) {
          await stop();
          toast.message("会话已停止");
        } else {
          await start();
          toast.success("翻译会话已开始");
        }
      } catch (error) {
        toast.error(
          `${state.running ? "停止翻译失败" : "启动翻译失败"}：${toErrorMessage(error)}`,
        );
      }
    };

    const toggleOverlayVisible = async () => {
      try {
        await toggleOverlay();
      } catch (error) {
        toast.error(`切换悬浮窗失败：${toErrorMessage(error)}`);
      }
    };

    const setAudioSource = async (source: AudioSourceKind, label: string) => {
      if (state.running) {
        toast.error("会话进行中，请先停止再切换音频来源");
        return;
      }
      try {
        const current = await loadSettings();
        const saved = await saveSettings({
          ...current,
          audio: { ...current.audio, source, deviceId: null },
        });
        queryClient.setQueryData(["settings"], saved);
        toast.success(`音频来源已切换：${label}`);
      } catch (error) {
        toast.error(`切换音频来源失败：${toErrorMessage(error)}`);
      }
    };

    const toggleClickThrough = async () => {
      try {
        const current = await loadSettings();
        const saved = await setOverlayClickThrough(!current.overlay.clickThrough);
        queryClient.setQueryData(["settings"], saved);
        toast.success(saved.overlay.clickThrough ? "已开启点击穿透" : "已关闭点击穿透");
      } catch (error) {
        toast.error(`切换点击穿透失败：${toErrorMessage(error)}`);
      }
    };

    const toggleOverlayLocked = async () => {
      try {
        const current = await loadSettings();
        const locked = !current.overlay.locked;
        const saved = await saveSettings({
          ...current,
          overlay: { ...current.overlay, locked },
        });
        queryClient.setQueryData(["settings"], saved);
        toast.success(locked ? "已锁定悬浮窗位置" : "已解锁悬浮窗位置");
      } catch (error) {
        toast.error(`切换悬浮窗锁定失败：${toErrorMessage(error)}`);
      }
    };

    const resetPosition = async () => {
      try {
        const saved = await resetOverlayPosition();
        queryClient.setQueryData(["settings"], saved);
        toast.success("悬浮窗位置已重置");
      } catch (error) {
        toast.error(`重置悬浮窗位置失败：${toErrorMessage(error)}`);
      }
    };

    const nav: PaletteCommand[] = PAGES.map((item) => ({
      id: `nav-${item.key}`,
      section: "导航",
      label: `前往 ${item.label}`,
      hint: `Ctrl ${item.shortcut}`,
      keywords: `${item.label} ${item.key} page navigate`,
      icon: PAGE_COMMAND_ICONS[item.key],
      run: () => onNavigate(item.key),
    }));

    const session: PaletteCommand[] = [
      {
        id: "session-toggle",
        section: "会话",
        label: state.running ? "停止翻译会话" : "开始翻译会话",
        keywords: "start stop session live record 开始 停止 翻译 会话",
        icon: state.running ? Square : Play,
        run: toggleSession,
      },
      {
        id: "overlay-toggle",
        section: "会话",
        label: "显示 / 隐藏悬浮字幕窗",
        keywords: "overlay window caption 悬浮窗 字幕",
        icon: Eye,
        run: toggleOverlayVisible,
      },
    ];

    const audio: PaletteCommand[] = AUDIO_SOURCE_COMMANDS.map<PaletteCommand>((item) => ({
      id: `audio-source-${item.source}`,
      section: "音频",
      label: item.label,
      hint: settings?.audio.source === item.source ? "当前" : undefined,
      keywords: item.keywords,
      icon: item.icon,
      run: () => setAudioSource(item.source, item.label.replace("音频来源：", "")),
    }));

    const overlay: PaletteCommand[] = [
      {
        id: "overlay-click-through",
        section: "悬浮窗",
        label: "切换点击穿透",
        keywords: "overlay click through mouse 点击穿透 悬浮窗 鼠标",
        icon: MousePointerClick,
        run: toggleClickThrough,
      },
      {
        id: "overlay-lock",
        section: "悬浮窗",
        label: settings?.overlay.locked ? "解锁悬浮窗位置" : "锁定悬浮窗位置",
        keywords: "overlay lock unlock position 锁定 解锁 悬浮窗 位置",
        icon: settings?.overlay.locked ? Unlock : Lock,
        run: toggleOverlayLocked,
      },
      {
        id: "overlay-reset-position",
        section: "悬浮窗",
        label: "重置悬浮窗位置",
        keywords: "overlay reset position move 重置 悬浮窗 位置 复位",
        icon: Move,
        run: resetPosition,
      },
    ];

    const appearance: PaletteCommand[] = THEME_COMMANDS.map<PaletteCommand>((item) => ({
      id: `theme-${item.mode}`,
      section: "界面",
      label: item.label,
      hint: settings?.general.theme === item.mode ? "当前" : undefined,
      keywords: item.keywords,
      icon: item.icon,
      run: () => applyTheme(item.mode, item.label.replace("主题：", "")),
    }));

    const settingsJumps: PaletteCommand[] = SETTINGS_SECTION_COMMANDS.map<PaletteCommand>(
      (item) => ({
        id: item.id,
        section: "设置",
        label: item.label,
        keywords: item.keywords,
        icon: item.icon,
        run: () => onNavigate("settings", item.section),
      }),
    );

    return [...nav, ...session, ...audio, ...overlay, ...appearance, ...settingsJumps];
  }, [onNavigate, queryClient, settings, start, state.running, stop]);

  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? commands.filter((command) =>
        `${command.label} ${command.keywords}`.toLowerCase().includes(normalized),
      )
    : commands;

  useEffect(() => {
    if (activeIndex >= filtered.length) setActiveIndex(Math.max(0, filtered.length - 1));
  }, [activeIndex, filtered.length]);

  const execute = (command: PaletteCommand | undefined) => {
    if (!command || busy) return;
    setBusy(true);
    onOpenChange(false);
    void Promise.resolve()
      .then(() => command.run())
      .catch((error: unknown) => toast.error(toErrorMessage(error)))
      .finally(() => setBusy(false));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (filtered.length === 0 ? 0 : (index + 1) % filtered.length));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) =>
        filtered.length === 0 ? 0 : (index - 1 + filtered.length) % filtered.length,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      execute(filtered[activeIndex]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="top-[14%] max-w-[560px] translate-y-0 gap-0 overflow-hidden p-0 [&>button]:hidden"
        onKeyDown={handleKeyDown}
      >
        <DialogTitle className="sr-only">命令面板</DialogTitle>
        <DialogDescription className="sr-only">
          搜索并执行页面跳转、会话控制、音频来源、悬浮窗与主题切换命令
        </DialogDescription>

        <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
          <Search className="h-4 w-4 shrink-0 text-ink-faint" aria-hidden="true" />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="搜索命令或输入页面名称…"
            aria-label="搜索命令"
            className="h-6 min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-faint"
          />
          <Kbd>Esc</Kbd>
        </div>

        <div className="max-h-[340px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-ink-muted">没有匹配的命令</p>
          ) : (
            filtered.map((command, index) => {
              const Icon = command.icon;
              const active = index === activeIndex;
              const showSection =
                index === 0 || filtered[index - 1].section !== command.section;
              return (
                <div key={command.id}>
                  {showSection ? (
                    <p className="px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">
                      {command.section}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => execute(command)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left text-[13px] outline-none transition-colors",
                      active
                        ? "bg-accent-soft text-ink"
                        : "text-ink-muted hover:bg-[var(--surface-2)]",
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors",
                        active
                          ? "border-primary/30 bg-accent-soft-strong text-primary"
                          : "border-line bg-[var(--surface-2)] text-ink-muted",
                      )}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">{command.label}</span>
                    {command.hint === "当前" ? (
                      <span className="flex shrink-0 items-center gap-1 text-[11px] text-ink-faint">
                        <Check className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                        当前
                      </span>
                    ) : command.hint ? (
                      <Kbd>{command.hint}</Kbd>
                    ) : null}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[11px] text-ink-faint">
          <span className="flex items-center gap-2">
            <span className="flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              选择
            </span>
            <span className="flex items-center gap-1">
              <Kbd>↵</Kbd>
              执行
            </span>
          </span>
          <span className="flex items-center gap-1">
            当前页面：{PAGES.find((item) => item.key === page)?.label}
          </span>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
