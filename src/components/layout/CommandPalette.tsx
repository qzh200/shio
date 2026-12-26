import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Eye,
  EyeOff,
  FileDown,
  FolderOpen,
  Keyboard,
  Lock,
  Monitor,
  Moon,
  MousePointerClick,
  Move,
  Pause,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Sun,
  Unlock,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { checkUpdate, exportDiagnostics, UPDATE_INFO_QUERY_KEY } from "@/lib/api/app";
import {
  resetOverlayPosition,
  setOverlayClickThrough,
  setOverlayPreset,
  toggleOverlay,
  toggleOverlayShowOriginal,
} from "@/lib/api/overlay";
import { getSettings } from "@/lib/api/settings";
import { openDataDir } from "@/lib/api/session";
import { PAGES, type PageKey, type SettingsSectionId } from "@/lib/navigation";
import { AUDIO_SOURCE_ICONS, PAGE_ICONS, SETTINGS_SECTION_ICONS } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { AudioSourceKind, OverlayPreset, Settings, ThemeMode } from "@/types";
import { usePipeline } from "@/features/live/usePipeline";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "@/features/settings/useSettings";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";

interface PaletteCommand {
  id: string;
  section: "最近使用" | "导航" | "会话" | "音频" | "悬浮窗" | "界面" | "设置";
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
  /** 重新打开使用引导：由 AppShell 持久化 `general.onboarded = false`。 */
  onOpenOnboarding: () => void | Promise<void>;
  /** 打开快捷键帮助对话框。 */
  onOpenShortcutHelp: () => void;
}

const MRU_STORAGE_KEY = "shio.palette.mru";
const MRU_LIMIT = 5;

/** 防御性读取最近使用命令 id；损坏或非数组时视为空列表。 */
function readMru(): string[] {
  try {
    const raw = window.localStorage.getItem(MRU_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string" || ids.includes(item)) continue;
      ids.push(item);
      if (ids.length >= MRU_LIMIT) break;
    }
    return ids;
  } catch {
    return [];
  }
}

function writeMru(ids: string[]): void {
  try {
    window.localStorage.setItem(MRU_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // 存储不可用时仅失去最近使用记忆，不影响命令执行。
  }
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

const AUDIO_SOURCE_COMMANDS: ReadonlyArray<{
  source: AudioSourceKind;
  label: string;
  keywords: string;
}> = [
  {
    source: "loopback",
    label: "音频来源：系统声音",
    keywords: "audio source loopback system speaker 系统声音 音频来源 音源",
  },
  {
    source: "microphone",
    label: "音频来源：麦克风",
    keywords: "audio source microphone mic 麦克风 音频来源 音源",
  },
];

const SETTINGS_SECTION_COMMANDS: ReadonlyArray<{
  id: string;
  label: string;
  section: SettingsSectionId;
  keywords: string;
}> = [
  {
    id: "settings-audio",
    label: "打开音频设置",
    section: "audio",
    keywords: "audio device source 音频 声音 麦克风 设置",
  },
  {
    id: "settings-asr",
    label: "打开语音识别设置",
    section: "asr",
    keywords: "asr whisper model openai 语音识别 识别 设置",
  },
  {
    id: "settings-translation",
    label: "打开翻译服务设置",
    section: "translation",
    keywords: "provider translation language deepl llm google 翻译 语言 设置",
  },
  {
    id: "settings-overlay",
    label: "打开悬浮窗设置",
    section: "overlay",
    keywords: "overlay opacity font 悬浮窗 外观 设置",
  },
  {
    id: "settings-appearance",
    label: "打开外观与行为设置",
    section: "appearance",
    keywords: "appearance theme window close behavior startup 外观 行为 主题 窗口 设置",
  },
  {
    id: "settings-shortcuts",
    label: "打开快捷键设置",
    section: "shortcuts",
    keywords: "shortcuts keyboard hotkey 快捷键 按键 设置",
  },
  {
    id: "settings-about",
    label: "打开数据与关于设置",
    section: "about",
    keywords: "about data update diagnostics logs 关于 数据 版本 更新 诊断 目录 设置",
  },
];

const OVERLAY_PRESET_COMMANDS: ReadonlyArray<{
  preset: OverlayPreset;
  label: string;
  keywords: string;
}> = [
  {
    preset: "top-center",
    label: "顶部居中",
    keywords: "overlay preset position top center 悬浮窗 位置 预设 顶部 居中",
  },
  {
    preset: "bottom-center",
    label: "底部居中",
    keywords: "overlay preset position bottom center 悬浮窗 位置 预设 底部 居中",
  },
  {
    preset: "top-right",
    label: "右上角",
    keywords: "overlay preset position top right 悬浮窗 位置 预设 右上角",
  },
];

/** `Ctrl/Cmd+K` 命令面板：键盘优先切换页面、启停会话、音频来源、悬浮窗与主题。 */
export function CommandPalette({
  open,
  onOpenChange,
  page,
  onNavigate,
  onOpenOnboarding,
  onOpenShortcutHelp,
}: CommandPaletteProps) {
  const queryClient = useQueryClient();
  const patchSettings = usePatchSettings();
  const { state, start, stop, pause, resume } = usePipeline();
  const { data: settings } = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: getSettings,
    staleTime: 10_000,
  });
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [mru, setMru] = useState<string[]>(() => readMru());
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    setBusy(false);
    setMru(readMru());
  }, [open]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const loadSettings = async (): Promise<Settings> =>
      queryClient.getQueryData<Settings>(SETTINGS_QUERY_KEY) ??
      settings ??
      (await getSettings());

    const applyTheme = async (mode: ThemeMode, label: string) => {
      const saved = await patchSettings({ general: { theme: mode } });
      if (saved) toast.success(`外观已切换：${label}`);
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

    const togglePause = async () => {
      const paused = state.phase === "paused";
      try {
        if (paused) {
          await resume();
          toast.message("已继续翻译");
        } else {
          await pause();
          toast.message("已暂停翻译");
        }
      } catch (error) {
        toast.error(
          `${paused ? "继续翻译失败" : "暂停翻译失败"}：${toErrorMessage(error)}`,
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

    const toggleShowOriginal = async () => {
      try {
        const saved = await toggleOverlayShowOriginal();
        queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
        toast.success(saved.overlay.showOriginal ? "已显示原文" : "已隐藏原文");
      } catch (error) {
        toast.error(`切换原文显示失败：${toErrorMessage(error)}`);
      }
    };

    const applyOverlayPreset = async (preset: OverlayPreset, label: string) => {
      try {
        const saved = await setOverlayPreset(preset);
        queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
        toast.success(`悬浮窗位置已调整为${label}`);
      } catch (error) {
        toast.error(`设置悬浮窗位置失败：${toErrorMessage(error)}`);
      }
    };

    const setAudioSource = async (source: AudioSourceKind, label: string) => {
      if (state.running) {
        toast.error("会话进行中，请先停止再切换音频来源");
        return;
      }
      const saved = await patchSettings({ audio: { source, deviceId: null } });
      if (saved) toast.success(`音频来源已切换：${label}`);
    };

    const toggleClickThrough = async () => {
      try {
        const current = await loadSettings();
        const saved = await setOverlayClickThrough(!current.overlay.clickThrough);
        queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
        toast.success(
          saved.overlay.clickThrough
            ? "已开启点击穿透，使用全局快捷键或托盘菜单关闭"
            : "已关闭点击穿透",
        );
      } catch (error) {
        toast.error(`切换点击穿透失败：${toErrorMessage(error)}`);
      }
    };

    const toggleOverlayLocked = async () => {
      const current = await loadSettings();
      const locked = !current.overlay.locked;
      const saved = await patchSettings({ overlay: { locked } });
      if (saved) toast.success(locked ? "已锁定悬浮窗位置" : "已解锁悬浮窗位置");
    };

    const resetPosition = async () => {
      try {
        const saved = await resetOverlayPosition();
        queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
        toast.success("悬浮窗位置已重置");
      } catch (error) {
        toast.error(`重置悬浮窗位置失败：${toErrorMessage(error)}`);
      }
    };

    const checkForUpdate = async () => {
      try {
        const info = await checkUpdate();
        queryClient.setQueryData(UPDATE_INFO_QUERY_KEY, info);
        if (info) {
          toast.success(`发现新版本 v${info.version}`);
        } else {
          toast.success("已是最新版本");
        }
      } catch (error) {
        toast.error(`检查更新失败：${toErrorMessage(error)}`);
      }
    };

    const openDataDirectory = async () => {
      try {
        await openDataDir();
      } catch (error) {
        toast.error(`打开数据目录失败：${toErrorMessage(error)}`);
      }
    };

    const exportDiagnosticsInfo = async () => {
      try {
        const path = await exportDiagnostics();
        if (path) {
          toast.success(`诊断信息已导出至 ${path}`);
        } else {
          toast.message("已取消导出诊断信息");
        }
      } catch (error) {
        toast.error(`导出诊断信息失败：${toErrorMessage(error)}`);
      }
    };

    const nav: PaletteCommand[] = PAGES.map((item) => ({
      id: `nav-${item.key}`,
      section: "导航",
      label: `前往 ${item.label}`,
      hint: `Ctrl ${item.shortcut}`,
      keywords: `${item.label} ${item.key} page navigate`,
      icon: PAGE_ICONS[item.key],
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
    if (state.running) {
      session.splice(1, 0, {
        id: "session-pause",
        section: "会话",
        label: state.phase === "paused" ? "继续翻译" : "暂停翻译",
        keywords: "pause resume 暂停 继续 翻译 会话",
        icon: state.phase === "paused" ? Play : Pause,
        run: togglePause,
      });
    }

    const audio: PaletteCommand[] = AUDIO_SOURCE_COMMANDS.map<PaletteCommand>((item) => ({
      id: `audio-source-${item.source}`,
      section: "音频",
      label: item.label,
      hint: settings?.audio.source === item.source ? "当前" : undefined,
      keywords: item.keywords,
      icon: AUDIO_SOURCE_ICONS[item.source],
      run: () => setAudioSource(item.source, item.label.replace("音频来源：", "")),
    }));

    const overlay: PaletteCommand[] = [
      {
        id: "overlay-toggle-original",
        section: "悬浮窗",
        label: settings?.overlay.showOriginal === false ? "显示原文" : "隐藏原文",
        keywords:
          "show hide original 原文 显示 隐藏 切换 显示/隐藏原文 原文显示 悬浮窗 字幕",
        icon: settings?.overlay.showOriginal === false ? Eye : EyeOff,
        run: toggleShowOriginal,
      },
      ...OVERLAY_PRESET_COMMANDS.map<PaletteCommand>((item) => ({
        id: `overlay-preset-${item.preset}`,
        section: "悬浮窗",
        label: `悬浮窗位置：${item.label}`,
        keywords: item.keywords,
        icon: Move,
        run: () => applyOverlayPreset(item.preset, item.label),
      })),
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

    const settingsJumps: PaletteCommand[] = [
      ...SETTINGS_SECTION_COMMANDS.map<PaletteCommand>((item) => ({
        id: item.id,
        section: "设置",
        label: item.label,
        keywords: item.keywords,
        icon: SETTINGS_SECTION_ICONS[item.section],
        run: () => onNavigate("settings", item.section),
      })),
      {
        id: "app-check-update",
        section: "设置",
        label: "检查更新",
        keywords: "check update version upgrade 检查 更新 版本 升级",
        icon: RefreshCw,
        run: checkForUpdate,
      },
      {
        id: "app-open-data-dir",
        section: "设置",
        label: "打开数据目录",
        keywords: "open data dir folder logs 打开 数据目录 文件夹 日志",
        icon: FolderOpen,
        run: openDataDirectory,
      },
      {
        id: "app-export-diagnostics",
        section: "设置",
        label: "导出诊断信息",
        keywords: "export diagnostics log 导出 诊断 信息 日志",
        icon: FileDown,
        run: exportDiagnosticsInfo,
      },
      {
        id: "onboarding-reopen",
        section: "设置",
        label: "重新打开使用引导",
        keywords: "onboarding welcome guide tutorial 引导 欢迎 重新打开 教程 使用引导",
        icon: Sparkles,
        run: () => onOpenOnboarding(),
      },
      {
        id: "shortcuts-help",
        section: "设置",
        label: "查看快捷键",
        keywords: "shortcuts keyboard help ? 快捷键 帮助 查看",
        icon: Keyboard,
        run: () => onOpenShortcutHelp(),
      },
    ];

    return [...nav, ...session, ...audio, ...overlay, ...appearance, ...settingsJumps];
  }, [
    onNavigate,
    onOpenOnboarding,
    onOpenShortcutHelp,
    pause,
    patchSettings,
    queryClient,
    resume,
    settings,
    start,
    state.phase,
    state.running,
    stop,
  ]);

  const ordered = useMemo(() => {
    const byId = new Map(commands.map((command) => [command.id, command]));
    const seen = new Set<string>();
    const recent: PaletteCommand[] = [];
    for (const id of mru) {
      if (seen.has(id)) continue;
      const found = byId.get(id);
      if (!found) continue;
      seen.add(id);
      recent.push({ ...found, section: "最近使用" });
    }
    return {
      recent,
      rest: commands.filter((command) => !seen.has(command.id)),
    };
  }, [commands, mru]);

  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? commands.filter((command) =>
        `${command.label} ${command.keywords}`.toLowerCase().includes(normalized),
      )
    : [...ordered.recent, ...ordered.rest];

  useEffect(() => {
    if (activeIndex >= filtered.length) setActiveIndex(Math.max(0, filtered.length - 1));
  }, [activeIndex, filtered.length]);

  const rememberCommand = (id: string) => {
    const next = [id, ...mru.filter((item) => item !== id)].slice(0, MRU_LIMIT);
    writeMru(next);
    setMru(next);
  };

  const execute = (command: PaletteCommand | undefined) => {
    if (!command || busy) return;
    rememberCommand(command.id);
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
