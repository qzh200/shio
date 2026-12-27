import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, EyeOff, FileDown, FolderOpen, Keyboard, Languages, Layers, Lock, Mic, MicOff, Monitor, Moon, MousePointerClick, Move, Pause, Play, RefreshCw, RotateCcw, Search, ShieldCheck, Sparkles, Square, Sun, Unlock, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { toErrorMessage } from "@/lib/api/errors";
import { checkUpdate, exportDiagnostics, resetRuntimeStats, runtimeStats, UPDATE_INFO_QUERY_KEY } from "@/lib/api/app";
import { cycleTargetLanguage, resetOverlayPosition, setOverlayClickThrough, toggleOverlay, toggleOverlayShowOriginal, toggleOverlayShowTranslation } from "@/lib/api/overlay";
import { getSettings } from "@/lib/api/settings";
import { syncNow } from "@/lib/api/sync";
import { applyScenePreset, openDataDir, toggleMicMute } from "@/lib/api/session";
import { PAGES, type PageKey, type SettingsSectionId } from "@/lib/navigation";
import { AUDIO_SOURCE_ICONS, PAGE_ICONS, SETTINGS_SECTION_ICONS } from "@/lib/icons";
import { useI18n, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { AudioSourceKind, RuntimeStatsSnapshot, Settings, ThemeMode } from "@/types";
import { activePresetId } from "@/features/live/presets";
import { usePipeline } from "@/features/live/usePipeline";
import { SETTINGS_QUERY_KEY, usePatchSettings } from "@/features/settings/useSettings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
type Section = "最近使用" | "导航" | "会话" | "音频" | "悬浮窗" | "界面" | "设置";
interface PaletteCommand { id: string; section: Section; label: string; hint?: string; keywords: string; icon: LucideIcon; disabled?: boolean; run: () => void | Promise<void> }
export interface CommandPaletteProps { open: boolean; onOpenChange: (open: boolean) => void; page: PageKey; onNavigate: (page: PageKey, section?: string) => void; onOpenOnboarding: () => void | Promise<void>; onOpenShortcutHelp: () => void }
const MRU_STORAGE_KEY = "shio.palette.mru";
const MRU_LIMIT = 5;
function readMru(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(MRU_STORAGE_KEY) ?? "null");
    return Array.isArray(parsed) ? [...new Set(parsed.filter((item): item is string => typeof item === "string"))].slice(0, MRU_LIMIT) : [];
  } catch { return []; }
}
function writeMru(ids: string[]): void { try { window.localStorage.setItem(MRU_STORAGE_KEY, JSON.stringify(ids)); } catch { /* 存储不可用时仅失去最近使用记忆 */ } }
async function attempt<T>(task: () => Promise<T>, failLabel: string, done: (value: T) => void, t: Translate): Promise<void> { try { done(await task()); } catch (error) { toast.error(t("{prefix}：{error}", { prefix: t(failLabel), error: toErrorMessage(error) })); } }
const THEME_COMMANDS: ReadonlyArray<{ mode: ThemeMode; label: string; keywords: string; icon: LucideIcon }> = [
  { mode: "system", label: "跟随系统", keywords: "theme system 主题 外观 跟随系统 auto", icon: Monitor },
  { mode: "light", label: "浅色", keywords: "theme light 主题 外观 浅色 亮色", icon: Sun },
  { mode: "dark", label: "深色", keywords: "theme dark 主题 外观 深色 暗色", icon: Moon },
];
const AUDIO_SOURCE_COMMANDS: ReadonlyArray<{ source: AudioSourceKind; label: string; keywords: string }> = [
  { source: "loopback", label: "系统声音", keywords: "audio source loopback system speaker 系统声音 音频来源 音源" },
  { source: "microphone", label: "麦克风", keywords: "audio source microphone mic 麦克风 音频来源 音源" },
];
const SETTINGS_SECTION_COMMANDS: ReadonlyArray<{ id: string; label: string; section: SettingsSectionId; keywords: string }> = [
  { id: "settings-audio", label: "打开音频设置", section: "audio", keywords: "audio device source 音频 声音 麦克风 设置" },
  { id: "settings-asr", label: "打开语音识别设置", section: "asr", keywords: "asr whisper model openai 语音识别 识别 设置" },
  { id: "settings-translation", label: "打开翻译服务设置", section: "translation", keywords: "provider translation language deepl llm google 翻译 语言 设置" },
  { id: "settings-network", label: "打开网络代理设置", section: "network", keywords: "proxy network http socks system 代理 网络 设置" },
  { id: "settings-overlay", label: "打开悬浮窗设置", section: "overlay", keywords: "overlay opacity font 悬浮窗 外观 设置" },
  { id: "settings-presets", label: "打开场景预设设置", section: "presets", keywords: "preset scene automation rules 场景预设 预设 自动切换 规则 设置" },
  { id: "settings-appearance", label: "打开外观与行为设置", section: "appearance", keywords: "appearance theme window close behavior startup 外观 行为 主题 窗口 设置" },
  { id: "settings-shortcuts", label: "打开快捷键设置", section: "shortcuts", keywords: "shortcuts keyboard hotkey 快捷键 按键 设置" },
  { id: "settings-privacy", label: "打开数据与隐私设置", section: "privacy", keywords: "privacy history data retention encrypt diagnostics 数据 隐私 历史 记录 数据目录 诊断 设置" },
  { id: "settings-sync", label: "打开备份与同步设置", section: "sync", keywords: "sync backup restore cloud folder device 备份 同步 恢复 网盘 多设备 设置" },
  { id: "settings-about", label: "打开关于设置", section: "about", keywords: "about update version logs onboarding 关于 版本 更新 引导 设置" },
];
/** `Ctrl/Cmd+K` 命令面板：键盘优先切换页面、启停会话、音频来源、悬浮窗与主题。 */
export function CommandPalette({ open, onOpenChange, page, onNavigate, onOpenOnboarding, onOpenShortcutHelp }: CommandPaletteProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const patchSettings = usePatchSettings();
  const { state, start, stop, pause, resume } = usePipeline();
  const settingsQuery = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: getSettings, staleTime: 10_000 });
  const settings = settingsQuery.data;
  const settingsReady = settingsQuery.isSuccess;
  const runtimeQuery = useQuery({ queryKey: ["runtime-stats"], queryFn: runtimeStats, enabled: open });
  const micMuted = runtimeQuery.data?.micMuted;
  const micReady = runtimeQuery.isSuccess;
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [mru, setMru] = useState<string[]>(() => readMru());
  useEffect(() => { if (!open) return; setQuery(""); setActiveIndex(0); setMru(readMru()); }, [open]);
  const commands = useMemo<PaletteCommand[]>(() => {
    const loadSettings = async (): Promise<Settings> => queryClient.getQueryData<Settings>(SETTINGS_QUERY_KEY) ?? settings ?? (await getSettings());
    const cache = (saved: Settings) => queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
    const nav: PaletteCommand[] = PAGES.map<PaletteCommand>((item) => ({ id: `nav-${item.key}`, section: "导航", label: t("前往 {page}", { page: t(item.label) }), hint: `Ctrl+${item.shortcut}`, keywords: `${item.label} ${item.key} ${item.description ?? ""} page navigate`, icon: PAGE_ICONS[item.key], run: () => onNavigate(item.key) }));
    const session: PaletteCommand[] = [
      { id: "session-toggle", section: "会话", label: state.running ? t("停止翻译会话") : t("开始翻译会话"), keywords: "start stop session live record 开始 停止 翻译 会话", icon: state.running ? Square : Play, run: () => attempt(state.running ? stop : start, state.running ? "停止翻译失败" : "启动翻译失败", () => { if (state.running) toast.message(t("会话已停止")); else toast.success(t("翻译会话已开始")); }, t) },
      { id: "overlay-toggle", section: "会话", label: t("显示 / 隐藏悬浮字幕窗"), keywords: "overlay window caption 悬浮窗 字幕", icon: Eye, run: () => attempt(toggleOverlay, "切换悬浮窗失败", () => {}, t) },
      { id: "session-mic-mute", section: "会话", label: micMuted === true ? t("取消静音") : t("静音麦克风"), keywords: "mic mute unmute microphone 麦克风 静音 取消静音 声音", icon: micMuted === true ? Mic : MicOff, disabled: !micReady, run: () => attempt(toggleMicMute, micMuted === true ? "取消静音失败" : "静音麦克风失败", (muted) => { queryClient.setQueryData<RuntimeStatsSnapshot>(["runtime-stats"], (previous) => previous ? { ...previous, micMuted: muted } : previous); toast.success(muted ? t("麦克风已静音") : t("麦克风已取消静音")); }, t) },
      { id: "session-cycle-target-language", section: "会话", label: t("切换目标语言"), keywords: "target language switch cycle translate 目标语言 切换 语言 翻译", icon: Languages, run: () => attempt(cycleTargetLanguage, "切换目标语言失败", (saved) => { cache(saved); toast.success(t("目标语言已切换：{language}", { language: saved.translation.targetLanguage })); }, t) },
    ];
    if (state.running) session.splice(1, 0, { id: "session-pause", section: "会话", label: state.phase === "paused" ? t("继续翻译") : t("暂停翻译"), keywords: "pause resume 暂停 继续 翻译 会话", icon: state.phase === "paused" ? Play : Pause, run: () => attempt(state.phase === "paused" ? resume : pause, state.phase === "paused" ? "继续翻译失败" : "暂停翻译失败", () => { toast.message(state.phase === "paused" ? t("已继续翻译") : t("已暂停翻译")); }, t) });
    const currentPreset = settings ? activePresetId(settings) : "";
    const presets: PaletteCommand[] = (settings?.general.presets ?? []).map((preset) => ({
      id: `scene-preset-${preset.id}`, section: "会话", label: t("应用预设：{name}", { name: preset.name }), hint: currentPreset === preset.id ? t("当前") : undefined,
      keywords: `preset scene 预设 场景 ${preset.name} ${preset.audioSource} ${preset.asrProvider} ${preset.translationProvider} ${preset.targetLanguage}`,
      icon: Layers, run: () => attempt(() => applyScenePreset(preset.id), "切换预设失败", (saved) => { cache(saved); toast.success(t("已切换预设：{name}", { name: preset.name })); }, t),
    }));
    const audio: PaletteCommand[] = AUDIO_SOURCE_COMMANDS.map((item) => ({ id: `audio-source-${item.source}`, section: "音频", label: t("音频来源：{source}", { source: t(item.label) }), hint: settings?.audio.source === item.source ? t("当前") : undefined, keywords: item.keywords, icon: AUDIO_SOURCE_ICONS[item.source], disabled: !settingsReady, run: async () => { if (state.running) { toast.error(t("会话进行中，请先停止再切换音频来源")); return; } const saved = await patchSettings({ audio: { source: item.source, deviceId: null } }); if (saved) toast.success(t("音频来源已切换：{source}", { source: t(item.label) })); } }));
    const overlay: PaletteCommand[] = [
      { id: "overlay-toggle-translation", section: "悬浮窗", label: settings?.overlay.showTranslation === false ? t("显示译文") : t("隐藏译文"), keywords: "show hide translation translated 译文 翻译 显示 隐藏 切换 悬浮窗 字幕", icon: Languages, disabled: !settingsReady, run: () => attempt(toggleOverlayShowTranslation, "切换译文显示失败", (saved) => { cache(saved); toast.success(saved.overlay.showTranslation ? t("已显示译文") : t("已隐藏译文")); }, t) },
      { id: "overlay-toggle-original", section: "悬浮窗", label: settings?.overlay.showOriginal === false ? t("显示原文") : t("隐藏原文"), keywords: "show hide original 原文 显示 隐藏 切换 显示/隐藏原文 原文显示 悬浮窗 字幕", icon: settings?.overlay.showOriginal === false ? Eye : EyeOff, disabled: !settingsReady, run: () => attempt(toggleOverlayShowOriginal, "切换原文显示失败", (saved) => { cache(saved); toast.success(saved.overlay.showOriginal ? t("已显示原文") : t("已隐藏原文")); }, t) },
      { id: "overlay-click-through", section: "悬浮窗", label: t("切换点击穿透"), keywords: "overlay click through mouse 点击穿透 悬浮窗 鼠标", icon: MousePointerClick, run: () => attempt(async () => setOverlayClickThrough(!(await loadSettings()).overlay.clickThrough), "切换点击穿透失败", (saved) => { cache(saved); toast.success(saved.overlay.clickThrough ? t("已开启点击穿透，使用全局快捷键或托盘菜单关闭") : t("已关闭点击穿透")); }, t) },
      { id: "overlay-lock", section: "悬浮窗", label: settings?.overlay.locked ? t("解锁悬浮窗位置") : t("锁定悬浮窗位置"), keywords: "overlay lock unlock position 锁定 解锁 悬浮窗 位置", icon: settings?.overlay.locked ? Unlock : Lock, disabled: !settingsReady, run: async () => { const locked = !(await loadSettings()).overlay.locked; const saved = await patchSettings({ overlay: { locked } }); if (saved) toast.success(locked ? t("已锁定悬浮窗位置") : t("已解锁悬浮窗位置")); } },
      { id: "overlay-reset-position", section: "悬浮窗", label: t("重置悬浮窗位置"), keywords: "overlay reset position move 重置 悬浮窗 位置 复位", icon: Move, run: () => attempt(resetOverlayPosition, "重置悬浮窗位置失败", (saved) => { cache(saved); toast.success(t("悬浮窗位置已重置")); }, t) },
    ];
    const appearance: PaletteCommand[] = THEME_COMMANDS.map<PaletteCommand>((item) => ({ id: `theme-${item.mode}`, section: "界面", label: t("主题：{theme}", { theme: t(item.label) }), hint: settings?.general.theme === item.mode ? t("当前") : undefined, keywords: item.keywords, icon: item.icon, disabled: !settingsReady, run: async () => { const saved = await patchSettings({ general: { theme: item.mode } }); if (saved) toast.success(t("外观已切换：{theme}", { theme: t(item.label) })); } }));
    const privacyMode = settings?.history.enabled === false;
    appearance.push({ id: "privacy-toggle", section: "界面", label: privacyMode ? t("关闭隐私模式") : t("开启隐私模式"), keywords: "privacy mode history save 隐私模式 历史 不保存 记录 开关 切换", icon: ShieldCheck, disabled: !settingsReady, run: async () => { const saved = await patchSettings({ history: { enabled: privacyMode } }); if (saved) toast.success(privacyMode ? t("已关闭隐私模式") : t("已开启隐私模式，不保存历史记录")); } });
    const settingsJumps: PaletteCommand[] = [
      ...SETTINGS_SECTION_COMMANDS.map<PaletteCommand>((item) => ({ id: item.id, section: "设置", label: t(item.label), keywords: item.keywords, icon: SETTINGS_SECTION_ICONS[item.section], run: () => onNavigate("settings", item.section) })),
      { id: "app-check-update", section: "设置", label: t("检查更新"), keywords: "check update version upgrade 检查 更新 版本 升级", icon: RefreshCw, run: () => attempt(checkUpdate, "检查更新失败", (info) => { queryClient.setQueryData(UPDATE_INFO_QUERY_KEY, info); toast.success(info ? t("发现新版本 v{version}", { version: info.version }) : t("已是最新版本")); }, t) },
      { id: "app-open-data-dir", section: "设置", label: t("打开数据目录"), keywords: "open data dir folder logs 打开 数据目录 文件夹 日志", icon: FolderOpen, run: () => attempt(openDataDir, "打开数据目录失败", () => {}, t) },
      { id: "app-sync-now", section: "设置", label: t("立即同步"), keywords: "sync now cloud folder device 同步 立即同步 网盘 多设备", icon: RefreshCw, run: () => attempt(syncNow, "立即同步失败", (result) => { toast.success(t("同步完成：导入 {imported} 个会话（跳过 {skipped}），导出 {exported} 个会话", { imported: result.importedSessions, skipped: result.skippedSessions, exported: result.exportedSessions })); for (const queryKey of [["sessions"], ["usage-report"], ["usage-stats"]]) void queryClient.invalidateQueries({ queryKey }); }, t) },
      { id: "app-reset-runtime", section: "设置", label: t("清零运行时统计"), keywords: "runtime stats reset counters 运行时 统计 清零 重置", icon: RotateCcw, run: () => attempt(resetRuntimeStats, "清零运行时统计失败", (snapshot) => { queryClient.setQueryData(["runtime-stats"], snapshot); toast.success(t("运行时统计已清零")); }, t) },
      { id: "app-export-diagnostics", section: "设置", label: t("导出诊断信息"), keywords: "export diagnostics log 导出 诊断 信息 日志", icon: FileDown, run: () => attempt(exportDiagnostics, "导出诊断信息失败", (path) => { if (path) toast.success(t("诊断信息已导出至 {path}", { path })); else toast.message(t("已取消导出诊断信息")); }, t) },
      { id: "onboarding-reopen", section: "设置", label: t("重新打开使用引导"), keywords: "onboarding welcome guide tutorial 引导 欢迎 重新打开 教程 使用引导", icon: Sparkles, run: () => onOpenOnboarding() },
      { id: "shortcuts-help", section: "设置", label: t("查看快捷键"), keywords: "shortcuts keyboard help ? 快捷键 帮助 查看", icon: Keyboard, run: () => onOpenShortcutHelp() },
    ];
    return [...nav, ...session, ...presets, ...audio, ...overlay, ...appearance, ...settingsJumps];
  }, [micMuted, micReady, onNavigate, onOpenOnboarding, onOpenShortcutHelp, pause, patchSettings, queryClient, resume, settings, settingsReady, start, state.phase, state.running, stop, t]);
  const ordered = useMemo(() => {
    const byId = new Map(commands.map((command) => [command.id, command]));
    const seen = new Set<string>();
    const recent: PaletteCommand[] = [];
    for (const id of mru) {
      const found = byId.get(id);
      if (!found || seen.has(id)) continue;
      seen.add(id);
      recent.push({ ...found, section: "最近使用" });
    }
    return { recent, rest: commands.filter((command) => !seen.has(command.id)) };
  }, [commands, mru]);
  const normalized = query.trim().toLowerCase();
  const filtered = useMemo(
    () => (normalized ? commands.filter((command) => `${command.label} ${command.keywords}`.toLowerCase().includes(normalized)) : [...ordered.recent, ...ordered.rest]),
    [normalized, commands, ordered],
  );
  useEffect(() => {
    if (filtered.length === 0) { if (activeIndex !== 0) setActiveIndex(0); return; }
    if (activeIndex >= filtered.length || filtered[activeIndex]?.disabled) {
      const next = filtered.findIndex((command) => !command.disabled);
      setActiveIndex(next === -1 ? 0 : next);
    }
  }, [activeIndex, filtered]);
  const activeOptionId = filtered[activeIndex] && !filtered[activeIndex].disabled ? `palette-option-${filtered[activeIndex].id}` : undefined;
  const execute = (command: PaletteCommand | undefined) => {
    if (!command || command.disabled) return;
    const next = [command.id, ...mru.filter((item) => item !== command.id)].slice(0, MRU_LIMIT);
    writeMru(next);
    setMru(next);
    onOpenChange(false);
    void Promise.resolve().then(() => command.run()).catch((error: unknown) => toast.error(toErrorMessage(error)));
  };
  const stepEnabled = (from: number, delta: number, wrap: boolean): number => {
    if (filtered.length === 0) return 0;
    let index = from;
    for (let step = 0; step < filtered.length; step += 1) {
      index += delta;
      if (wrap) index = (index + filtered.length) % filtered.length;
      else if (index < 0 || index >= filtered.length) return from;
      if (!filtered[index].disabled) return index;
    }
    return from;
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setActiveIndex((index) => stepEnabled(index, 1, true)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActiveIndex((index) => stepEnabled(index, -1, true)); }
    else if (event.key === "Home") { event.preventDefault(); setActiveIndex(stepEnabled(-1, 1, false)); }
    else if (event.key === "End") { event.preventDefault(); setActiveIndex(stepEnabled(filtered.length, -1, false)); }
    else if (event.key === "PageDown") { event.preventDefault(); setActiveIndex((index) => { let next = index; for (let step = 0; step < 5; step += 1) next = stepEnabled(next, 1, false); return next; }); }
    else if (event.key === "PageUp") { event.preventDefault(); setActiveIndex((index) => { let next = index; for (let step = 0; step < 5; step += 1) next = stepEnabled(next, -1, false); return next; }); }
    else if (event.key === "Enter") { event.preventDefault(); execute(filtered[activeIndex]); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[14%] max-w-[560px] translate-y-0 gap-0 overflow-hidden p-0" onKeyDown={handleKeyDown}>
        <DialogTitle className="sr-only">{t("命令面板")}</DialogTitle>
        <DialogDescription className="sr-only">{t("搜索并执行页面跳转、会话控制、音频来源、悬浮窗与主题切换命令")}</DialogDescription>
        <div className="flex items-center gap-3 border-b border-line py-3.5 pl-4 pr-12">
          <Search className="h-4 w-4 shrink-0 text-ink-faint" aria-hidden="true" />
          <input autoFocus role="combobox" aria-expanded="true" aria-controls="palette-listbox" aria-activedescendant={activeOptionId} aria-autocomplete="list" value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }} placeholder={t("搜索命令或输入页面名称…")} aria-label={t("搜索命令")} className="h-6 min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-faint" />
          <Kbd>Esc</Kbd>
        </div>
        {settingsQuery.isLoading ? <p role="status" className="border-b border-line px-4 py-1.5 text-[11px] text-ink-faint">{t("正在加载设置…")}</p> : settingsQuery.isError ? (
          <div role="alert" className="flex items-center justify-between gap-2 border-b border-line px-4 py-1.5 text-[11px] text-destructive-text">
            <span className="min-w-0 truncate">{t("{prefix}：{error}", { prefix: t("无法加载设置"), error: toErrorMessage(settingsQuery.error) })}</span>
            <Button variant="ghost" size="sm" className="h-6 shrink-0 px-2 text-[11px]" onClick={() => void settingsQuery.refetch()}>{t("重试")}</Button>
          </div>
        ) : null}
        <div id="palette-listbox" role="listbox" aria-label={t("命令列表")} className="max-h-[340px] overflow-y-auto p-2">
          {filtered.length === 0 ? <p className="px-3 py-8 text-center text-xs text-ink-muted">{t("没有匹配的命令")}</p> : filtered.map((command, index) => {
            const Icon = command.icon;
            const active = index === activeIndex;
            const showSection = index === 0 || filtered[index - 1].section !== command.section;
            return (
              <div key={command.id}>
                {showSection ? <p role="presentation" className="px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">{t(command.section)}</p> : null}
                <button type="button" id={`palette-option-${command.id}`} role="option" aria-selected={active} disabled={command.disabled} aria-disabled={command.disabled || undefined} onMouseEnter={() => { if (!command.disabled) setActiveIndex(index); }} onClick={() => execute(command)} className={cn("flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left text-[13px] outline-none transition-colors", command.disabled ? "cursor-not-allowed text-ink-faint opacity-60" : active ? "bg-accent-soft text-ink" : "text-ink-muted hover:bg-[var(--surface-2)]")}>
                  <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors", active ? "border-primary/30 bg-accent-soft-strong text-primary" : "border-line bg-[var(--surface-2)] text-ink-muted")}><Icon className="h-4 w-4" aria-hidden="true" /></span>
                  <span className="min-w-0 flex-1 truncate font-medium">{command.label}</span>
                  {command.hint === t("当前") ? <span className="flex shrink-0 items-center gap-1 text-[11px] text-ink-faint"><Check className="h-3.5 w-3.5 text-primary" aria-hidden="true" />{t("当前")}</span> : command.hint ? <Kbd>{command.hint}</Kbd> : null}
                </button>
              </div>
            );
          })}
        </div>
        <footer className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[11px] text-ink-faint">
          <span className="flex items-center gap-2"><span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd><Kbd>Home</Kbd><Kbd>End</Kbd>{t("选择")}</span><span className="flex items-center gap-1"><Kbd>↵</Kbd>{t("执行")}</span></span>
          <span className="flex items-center gap-1">{t("当前页面：{page}", { page: t(PAGES.find((item) => item.key === page)?.label ?? "") })}</span>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
