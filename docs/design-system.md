# Shio 设计系统 — Tide Console

适用于 `src/` 下所有界面（主窗口与悬浮窗）。目标是让界面读起来像当代 Rust 桌面工具（Zed / Warp / Lapce 一类），而不是网页后台或旧版 WinUI 模板：深色优先的石墨工作面、清晰表面层级、克制的青色强调、较大的标题与数字、键盘优先交互。

## 1. 原则

1. **表面层级代替满屏描边**：页面内容放在抬升面板（`.panel`）里，面板内部用更深的嵌入表面（`.panel-inset`）承载表单与数据；只在同一面板内部使用细分隔线。
2. **单一强调色**：潮汐青只用于主操作、焦点、选中态、实时状态与关键数值；不铺渐变背景，不用蓝紫渐变。
3. **玻璃只服务可读性**：顶栏与悬浮窗使用半透明 + 模糊；正文面板保持不透明。
4. **数字是主角**：会话时长、延迟、段数采用 20px 左右的等宽粗体与 `tabular-nums`；页面标题 15px（位于 48px 顶栏左侧），正文 13px，说明 11.5–12.5px。
5. **动效轻、短、可关闭**：页面切换 180ms 淡入上移，字幕条目 220ms 入场，状态点呼吸环 1.9s，侧边栏展开/收起 200ms 宽度过渡；全部尊重 `prefers-reduced-motion`。
6. **键盘优先**：`Ctrl+1/2/3` 切页，`Ctrl+K` 打开命令面板，方向键 + 回车执行命令，`Esc` 关闭，`?` 打开快捷键帮助；系统级全局快捷键在主窗口隐藏或视频全屏时同样生效，可在设置页「快捷键」分区（外观与系统组）中自定义（默认 `Ctrl+Shift+Space` 启停翻译、`Ctrl+Shift+P` 暂停/继续翻译、`Ctrl+Shift+H` 显隐悬浮窗、`Ctrl+Shift+O` 显隐原文、`Ctrl+Shift+L` 点击穿透；空绑定即禁用）。

## 2. 令牌

令牌定义在 `src/index.css`，Tailwind 映射在 `tailwind.config.ts`。

### 2.1 颜色

| 语义 | 深色 | 浅色 | 用途 |
|---|---|---|---|
| `--canvas` | `#07090c` | `#f1f4f7` | 窗口底色，叠加两处低透明度径向光晕 |
| `--rail` | `#0a0d11` | `#fbfcfd` | 左侧可折叠导航栏（不透明） |
| `--rail-border` | `rgba(255,255,255,.06)` | `rgba(12,18,25,.1)` | 导航栏右边框 |
| `--surface-1` | `#0e1218` | `#ffffff` | `.panel` 内容面板 |
| `--surface-2` | `#141922` | `#f6f8fa` | 嵌入卡片、输入框、统计块 |
| `--surface-3` | `#1b222d` | `#eceff4` | 悬停、工具提示、开关轨道 |
| `--surface-glass` | `rgba(12,16,22,.74)` | `rgba(255,255,255,.78)` | 顶栏、悬浮表面背景 |
| `--glass-border` | `rgba(255,255,255,.06)` | `rgba(12,18,25,.1)` | 玻璃表面底边框（由使用方显式添加） |
| `--glass-shadow` | `none` | `0 10px 30px -24px rgba(12,18,25,.35)` | 玻璃表面柔和投影 |
| `--text-strong` / `--text-muted` / `--text-faint` | `#eef2f7` / `#8b95a6` / `#828d9e` | `#0b1219` / `#5a6575` / `#626c7c` | 主文字 / 次要 / 弱提示（`--text-faint` 对面板底色对比度 ≥ 4.5:1，满足 WCAG AA） |
| `--primary`（HSL） | `164 68% 59%` | `172 87% 33%` | 主操作、选中、实时状态 |
| `--success` / `--warning` / `--destructive` | `152 62% 52%` / `36 92% 60%` / `0 78% 66%` | `152 72% 30%` / `32 88% 40%` / `0 66% 48%` | 状态语义 |
| `--border-subtle` / `--border-strong` | `rgba(255,255,255,.06)` / `.13` | `rgba(12,18,25,.06)` / `.14` | 面板内线 / 控件边框 |

同时保留 HSL 变量（`--background`、`--foreground`、`--card`、`--popover`、`--primary`、`--muted`、`--accent`、`--destructive`、`--success`、`--warning`、`--border`、`--input`、`--ring` 等）供 Tailwind 颜色工具类与测试断言的类名（如悬浮窗状态点的 `bg-success`、`bg-muted-foreground/60`）使用。

### 2.2 形状与阴影

- 圆角：面板 16px（`rounded-2xl` / `.panel`），嵌入卡片 12px（`rounded-xl` / `.panel-inset`），控件与按钮 10px（`rounded-md`），胶囊按钮与徽标全圆。
- 阴影：`--panel-shadow` 组合柔和外阴影与 1px 内高光；主操作按钮带强调色投影 `--accent-glow`；玻璃表面使用 `--glass-shadow`（深色为 `none`）与 `--glass-border`。
- 滚动条 10px，轨道透明，滑块 3px 透明边框内缩。

### 2.3 字体与字号

- 无衬线：`"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", system-ui`。
- 等宽：`"Cascadia Code", "Cascadia Mono", ui-monospace, Consolas`，所有时间、延迟、段数、数值使用 `tabular-nums`。
- 规模：顶栏页面标题 15px/24px 半粗；区块标题 15px；面板标题 13px；正文 13px；表格/字幕译文 15px 中等；说明 11.5–12px；元信息 10.5–11px。

### 2.4 特殊样式类

- `.surface-glass`：半透明背景 + `--glass-shadow` + 20px 背景模糊，**不包含边框**；使用方自行追加底边框（如顶栏的 `border-b border-[var(--glass-border)]`）。
- `.overlay-contrast-high`：悬浮窗高对比模式。当 `overlay.contrast === "high"` 时附加到 `overlay-card`，使用不透明深色背板 `rgba(4, 6, 10, .94)` 并关闭背景模糊，避免明亮视频背景干扰字幕。
- `.overlay-text`：悬浮窗字幕文本（译文、原文、中间态行）的共享类；在 `.overlay-contrast-high` 下为文字追加描边与多层投影（`text-shadow`）。
- `.virtual-row`：历史长会话字幕行的渲染优化类（`content-visibility: auto`、`contain-intrinsic-size: auto 64px`），离屏行跳过渲染；`TranscriptItem` 根节点统一携带。

### 2.5 品牌与图标

- 品牌标记 `BrandMark`（`src/components/layout/BrandMark.tsx`）：内联 SVG，一道墨色单波浪使用 `var(--text-strong)`，下方青色字幕短条使用 `hsl(var(--primary))`，`aria-hidden`；随主题令牌着色，直接作为品牌符号使用，不套底板磁贴。
- 应用与站点图标：`src/assets/app-icon.svg` 为 1024 母版（瓷白→雾灰渐变 `#ffffff` → `#e9eff6` 圆角方形底 + 墨蓝 0.14 细描边 + 墨蓝 `#0f2942` 单波浪 + 青色 `#0f9e8a` 字幕短条），`public/favicon.svg` 镜像同一几何与配色，`src-tauri/icons/` 由母版重新生成（`32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.ico`、`icon.png` 等，未生成 android / ios 目录），NSIS 安装包与卸载程序图标经 `tauri.conf.json` 的 `bundle.windows.nsis.installerIcon` / `uninstallerIcon` 同样指向 `icons/icon.ico`；与 `BrandMark` 几何同构，`BrandMark` 采用主题令牌着色（`var(--text-strong)` 波浪 / `hsl(var(--primary))` 字幕条）。
- 共享图标映射 `src/lib/icons.ts`：`PAGE_ICONS`（`live` `Captions`、`history` `History`、`settings` `Settings`）、`SETTINGS_SECTION_ICONS: Record<SettingsSectionId, LucideIcon>`（`audio` `AudioLines`、`asr` `Mic`、`translation` `Languages`、`overlay` `Layers`、`appearance` `Palette`、`shortcuts` `Keyboard`、`about` `Info`；`SettingsSectionId` 由 `@/lib/navigation` 导出，不再包含 `general`）、`AUDIO_SOURCE_ICONS`（`loopback` `MonitorSpeaker`、`microphone` `Mic`）与 `AUDIO_SOURCE_OPTIONS`（音频来源值 + 显示名「系统声音 / 麦克风」+ 图标）、`PHASE_ICONS`（`idle` / `listening` `AudioLines`、`paused` `Pause`、`recognizing` `ScanText`、`translating` `Languages`、`error` `TriangleAlert`）。侧边栏、命令面板、设置页、实时页音频来源、首次引导与会话控制台相位环统一从这里取图标，不再各自维护映射。

## 3. 外壳

- `src/components/layout/AppShell.tsx`：`PipelineProvider` 之上组合可折叠侧边栏、顶栏、页面切换、命令面板、首次使用引导 `OnboardingDialog` 与快捷键帮助 `ShortcutHelpDialog`；全局监听 `Ctrl+K`、`Ctrl+1/2/3` 与 `?`（`?` 在输入框 / textarea / contentEditable 内或带修饰键时不触发）。订阅 `navigate` 事件（`onNavigate`），收到合法 `live | history | settings` 时切换页面并忽略非法负载；内部维护 `Route`，`navigate(page, section?)` 对设置分区做合法性判断并记住上次分区（默认 `DEFAULT_SETTINGS_SECTION`），`openSettings(section?)` 作为 `onOpenSettings` 与 `onOpenHistory` 传入 `LivePage`；顶栏标题来自 `routeTitle(route)`，`SettingsPage` 接收 `section: SettingsSectionId`（无 `focusSection` / nonce）。启动时静默 `checkUpdate()` 将结果写入 `UPDATE_INFO_QUERY_KEY`（`["update-info"]`）查询缓存，有可用更新时向 `SidebarRail` 传入 `update` / `updating` / `onInstallUpdate`，点击调用 `installUpdate()`，失败 toast「安装更新失败：…」。`["settings"]` 加载成功且 `general.onboarded === false` 时显示引导对话框，跳过或完成经补丁写入 `onboarded = true`；设置加载失败不显示。
- `SidebarRail`（可折叠，`aside#app-sidebar`，`data-collapsed="true|false"`，不透明 `--rail` 背景 + `--rail-border` 右边框，宽度过渡 200ms 且 `motion-reduce:transition-none`）：默认展开 208px，头部为 `BrandMark`（32px）+ `Shio` 字标 + 「收起侧边栏」切换按钮（`PanelLeftClose`，`aria-expanded="true"`；默认透明隐藏，悬停侧栏或键盘聚焦时淡入，避免常驻突兀），`Shio` 字标下方显示版本号（`v<version>`；有可用更新时改为「点击更新」按钮，更新中显示「更新中…」并禁用），左下角不再放版本号；导航为全宽行（图标来自 `PAGE_ICONS` + 可见文字标签，激活态青色底块，无左侧指示条），实时会话运行中在「实时翻译」行右侧显示呼吸小圆点（`rail-live-indicator`）；激活设置页时在「设置」行下方展开嵌套分区 `data-testid="sidebar-settings-sections"`，按 `SETTINGS_GROUPS` 三组（识别与翻译 / 外观与系统 / 数据与关于）列出 7 个分区按钮（图标来自 `SETTINGS_SECTION_ICONS` + 文字标签，当前分区 `aria-current="page"`），点击调用 `onNavigate("settings", section)`；命令面板入口只在顶栏。
- 折叠态 68px：头部为居中 `BrandMark`（40px 容器内 32px 图标；悬停或聚焦时淡出，同时显现覆盖其上的「展开侧边栏」切换按钮 `PanelLeftOpen`，`aria-expanded="false"`；版本号作为图标 `title`；有可用更新时图标右上角显示下载角标按钮，可访问名称与 `title` 为「发现新版本 v<version>，点击更新」，更新中显示旋转图标并禁用）；导航为 44px 图标按钮（标签以 `sr-only` 保留可访问名称，运行圆点位于按钮右上角）；折叠态隐藏设置分区子项。两种状态下导航均为 `nav[aria-label="主导航"]`、按钮可访问名称保持「实时翻译 / 历史记录 / 设置」，悬停 Tooltip（右侧）显示页面名 + `Ctrl <shortcut>` 键帽；折叠状态持久化在 `localStorage` 键 `shio.sidebar.collapsed`（`"1"` 折叠，缺省或其他值展开）。
- `TopBar`（48px，`.surface-glass` + `border-b border-[var(--glass-border)]`）：左侧以 `<h1>` 显示当前页面标题（`title` prop，来自 `routeTitle(route)`），不展示状态胶囊、引擎链路或面包屑；右侧保留「搜索命令」按钮（显示 `Ctrl K` 键帽）。页面内容区不再渲染页面标题与说明文字（`PageHeader` 已删除）。
- `CommandPalette`：Radix Dialog 承载的搜索框 + 分组列表（最近使用 / 导航 / 会话 / 音频 / 悬浮窗 / 界面 / 设置），支持方向键、回车、悬停选中、过滤与空结果提示；导航、音频来源与设置分区命令的图标来自 `src/lib/icons.ts` 的共享映射；命令覆盖页面跳转、启停会话、暂停/继续翻译（运行中）、切换音频来源、切换点击穿透（开启成功提示「已开启点击穿透，使用全局快捷键或托盘菜单关闭」，关闭提示「已关闭点击穿透」）、锁定/解锁与重置/预设悬浮窗位置（顶部居中 / 底部居中 / 右上角）、显示/隐藏原文、重新打开使用引导、查看快捷键、检查更新、打开数据目录、导出诊断信息、跳转 7 个设置分区（「打开音频设置 / 打开语音识别设置 / 打开翻译服务设置 / 打开悬浮窗设置 / 打开外观与行为设置 / 打开快捷键设置 / 打开数据与关于设置」，经 `onNavigate` → `AppShell.openSettings(section)`）与切换主题；所有设置写入改用 `usePatchSettings().patch`，不再调用 `saveSettings`。MRU 存于 `localStorage` 键 `shio.palette.mru`（最多 5 个命令 id，最近优先；损坏值按空处理），仅在搜索词为空时作为「最近使用」分组展示，执行命令时更新。
- `OnboardingDialog({ settings, onNavigate })`：三步首次引导（① 音频来源：来源分段 + 设备选择，修改经补丁即时保存；② 配置引擎：识别提供方（本地模型下载 / OpenAI 兼容密钥）与翻译服务商（含对应密钥字段，Google 默认）快捷配置，全部即时保存，展示 `engineReadiness` 状态与「重新检测」，并提供「前往设置」（`aria-label` 为「前往设置：语音识别」/「前往设置：翻译服务」）→ `onNavigate("settings", "asr" | "translation")`；③ 完成：展示当前全局快捷键提示 + 「开始使用」）；提供「上一步」「下一步」「跳过引导」，完成、跳过或关闭均经补丁写入 `general.onboarded = true`。
- `ShortcutHelpDialog`：`?` 打开，分「窗口内」（`Ctrl+K` 命令面板与 `Ctrl+1/2/3` 页面切换）与「全局（任意窗口生效）」两组列出当前全局快捷键（经 `formatAccelerator` 显示键帽，空绑定显示「未绑定」），并提供「在设置中修改」跳转到设置「快捷键」分区。

## 4. 页面结构

### 4.1 实时翻译 `features/live`

```
SessionDeck（.panel）
  ├─ 第一行：相位环（PHASE_ICONS）+ 阶段（唯一 role="status"）+ 引擎链路 | 开始 / 暂停 / 继续 / 停止胶囊按钮
  ├─ 第二行：音频输入 标签 + 来源分段 + 设备下拉（运行中可切换，经「切换音频来源」确认对话框结束并重启会话）
  └─ 第三行：SessionStats 三宫格 + LevelMeter 32 段波形 + VAD 阈值线
待机预检提示（data-testid="readiness-issues"，无 role；仅空闲且 engine_readiness.issues 非空时显示，带「去检查设置」跳到 asr 或 translation）
会话摘要卡（data-testid="session-summary"，停止且有字幕时出现，可关闭）
错误横幅（role="alert"，可关闭；音频阶段「重新开始」，识别/翻译/会话/存储阶段「检查设置」，均保留「关闭错误提示」）
SubtitleFeed（.panel，flex-1）
  ├─ 头部：实时字幕 + 条数徽标（不重复展示运行/阶段指示）；超过 200 段时显示截断提示「仅显示最近 200 条字幕，完整记录已保存到历史记录」+「查看历史记录」
  └─ role="log"：空状态（等待音频）、TranscriptItem 列表与末尾的中间态字幕（data-testid="interim-line-<interimId>"，原文 + 「翻译中…」；最终 subtitle 到达后替换）
```

- 属性：`LivePage({ onOpenSettings?: (section?: SettingsSectionId) => void, onOpenHistory?: () => void })`；未提供回调时不显示对应跳转按钮。
- `engineReadiness` 查询键为 `["engine-readiness"]`（无参，运行中不查询）；预检或错误横幅须把分区不匹配的项映射到 `onOpenSettings("asr" | "translation")`，预检卡不得引入新的 `role="status"`（整页仍只有 SessionDeck 阶段一个）。
- 错误横幅：`role="alert"` 保留「关闭错误提示」（`aria-label`）；`error.phase === "音频"` 时提供「重新开始」（执行开始流程并清除错误），其余阶段提供「检查设置」（识别 → `asr`，翻译 → `translation`，其余为默认分区）。
- 会话摘要与截断：会话由运行转为待机且本场有字幕时显示 `session-summary` 卡（「会话已结束」+ 段数 / 平均延迟 / 时长，若追踪则含失败段数），提供「查看历史记录」（`onOpenHistory`）与「关闭」，下次开始清空；字幕流只保留最近 200 条，`segmentCount > subtitles.length` 时在顶部显示截断提示与「查看历史记录」。
- 实时复制：每条字幕传 `onCopy`（`lib/clipboard.ts` 的 `formatSegmentForCopy` + `copyToClipboard`），按钮可访问名称「复制字幕」。
- `usePipeline` 同时订阅 `subtitle-interim` 事件并暴露 `interims`；按 `sessionId + original` 在最终字幕到达时移除对应中间态，停止/开始时清空；提供 `pause()`、`resume()` 与 `retrySegment(segmentId)`，并可在需要时暴露失败段数与截断标记。
- 暂停与继续：运行且未暂停时主操作区出现「暂停」，`phase === "paused"` 时显示「继续翻译」，待机不显示暂停按钮，停止始终可用；阶段文案由 `PHASE_META` 提供「已暂停」。
- 主操作视觉层级：只有待机的「开始翻译」是实心主色胶囊；运行中「暂停 / 继续翻译」与「停止翻译」改为描边胶囊，停止按钮悬停转为破坏色。相位环节内图标来自 `PHASE_ICONS[state.phase]`（待机 / 监听 `AudioLines`、暂停 `Pause`、识别 `ScanText`、翻译 `Languages`、错误 `TriangleAlert`）。
- 运行中切换音频来源：选择不同来源或设备时弹出确认对话框「切换音频来源」（说明会结束当前会话并开始新会话，按钮「取消」/「确认切换」）；确认后 `stop()` → `patchSettings({ audio: ... })` → `start()`。不再显示「停止后可切换」提示。
- 状态去重：SubtitleFeed 头部只保留「实时字幕」与条数徽标，不再重复运行/阶段指示；SessionDeck 保留唯一的 `role="status"`。

- `SessionStats`：三块等宽数字卡片（字幕段数 / 平均延迟 / 会话时长），testid 分别为 `stat-segments`、`stat-latency`、`stat-duration`；延迟文本必须包含 `NNN ms`（数字与单位间保留空格）；会话时长前不再显示运行状态点（运行态由相位环与顶栏表达）。
- `LevelMeter`：32 段波形（`BAR_COUNT = 32`），`role="meter" aria-label="音频电平"`，`aria-valuenow` 为四舍五入后的百分比；高度随 `Math.sqrt(rms)` 变化，运行时右侧高电平条转琥珀色，停止后归零。顶部右侧显示虚线阈值标签 `语音检测阈值 NN%`（`title` 保留两位小数）与等宽文本 `当前 NN%`。`threshold` 属性（RMS，0.001–0.2）决定在 `min(100, Math.sqrt(threshold) * 100)%` 高度绘制水平 VAD 阈值线（`data-testid="vad-threshold-line"`，可访问名称「语音检测阈值」），由 SessionDeck 传入 `audio.threshold`。
- `SubtitleFeed`：`role="log" aria-label="字幕流"` 为滚动容器；默认跟随最新字幕，用户向上滚动离开底部（距底 >= 24px）时暂停自动滚动，并在右下角浮出「回到最新」按钮（`aria-label="回到最新"`），点击恢复跟随；相邻字幕 `detectedLang` 未变化时向 `TranscriptItem` 传 `showLang={false}` 去重语言标签（仅首行与语言变化行显示）。
- `TranscriptItem`：根节点带 `.virtual-row` 与 `group`；`[54–62px | 1fr]` 网格；左列时间戳 `HH:mm:ss` + 延迟小胶囊；右列语言标签（大写，受 `showLang` 控制，默认 `true`）、译文（15px 中等）与原文（12.5px 弱化）；翻译失败时显示「翻译失败」徽标与「翻译未完成，已保留识别原文。」并保留原文；支持可选 `onRetry` / `retrying`，失败条目在提供 `onRetry` 时显示「重试翻译」（重试中 `aria-busy`），成功后原位替换译文。传入 `onCopy` 时右上角显示「复制字幕」图标按钮：`md+` 默认透明，悬停条目、条目内聚焦或按钮自身聚焦时显现，窄屏常显。

### 4.2 历史记录 `features/history`

- 顶部不渲染页面标题与说明文字（标题由 `TopBar` 显示），不放操作按钮。
- 加载：左侧面板与右侧详情骨架屏；错误：面板内 `role="alert"` + 「重试」；空态：`history-empty-icon` + 「还没有历史记录」。
- 主体两栏（`md:grid-cols-[286px_minmax(0,1fr)]`）：左侧会话面板：标题栏「会话列表」+ 条数徽标，有会话时右侧显示「清空历史」（中性幽灵按钮、悬停破坏色，会话运行中或删除 / 清空进行中禁用并带 tooltip；确认对话框仍为「清空历史记录 / 确认清空 / 取消」），下方为全文搜索框、收藏筛选分段（`role="group" aria-label="会话筛选"`：「全部」/「收藏」）与会话卡片列表（今天/昨天/更早分组、标题或时间、段数、摘要、收藏星标、进行中徽标、悬停显示删除按钮；搜索时显示「N 处匹配」徽标与命中片段）；右侧会话详情（标题 + 行内重命名、收藏按钮、日期、语言对、条数、「复制全部」「导出」、失败筛选分段「全部 / 仅看失败 (n)」）与 `TranscriptItem` 时间线（按相邻 `detectedLang` 去重语言标签）。
- 收藏：会话卡片与详情头部各有一个星标按钮（`aria-label` 为「收藏会话」或「取消收藏会话」、`aria-pressed`，卡片按钮阻止事件冒泡避免选中会话），调用 `setSessionFavorite(id, next)` 后刷新列表 / 搜索 / 详情并保留错误 toast；筛选「收藏」只显示 `favorite` 会话（搜索同样生效），空态区分「还没有收藏的会话」与「没有匹配的收藏会话」，不干扰失败筛选。
- 自动标题：新会话第一段写入时由后端自动生成（取译文首行或原文、合并空白、最多 32 字 + `…`）；已有标题或用户清空标题后不再改写。
- 搜索：输入防抖 250ms，走 `searchHistory(query)`（匹配标题、原文、译文、日期、语言码）；命中段高亮并滚动到第一处命中；清空搜索回到 `listSessions`。
- 导出：「导出」打开格式对话框（Markdown `.md` / SRT `.srt` / WebVTT `.vtt`），确认后调用 `exportSession(id, format)`；导出完成后 toast 保存路径。
- 复制：每条字幕提供「复制字幕」图标按钮（原文 + 译文，`md+` 下悬停或聚焦条目时显现），头部「复制全部」复制整场字幕；统一使用 `lib/clipboard.ts` 的 `formatSegmentForCopy` / `formatSegmentsForCopy` / `copyToClipboard`；复制失败以 toast 提示。
- 删除单条字幕：详情每条字幕悬停 / 聚焦时显现「删除字幕」图标按钮（可访问名称「删除字幕」），打开确认对话框「删除字幕」（「确认删除」/「取消」），调用 `deleteSegment(id)`；成功后从列表移除、刷新会话列表与搜索、更新失败计数（无字幕时显示空态）并 toast「已删除字幕」；失败保留对话框并 toast 错误；会话运行中或删除进行中禁用。
- 分页：首次加载 `sessionSegments(id, 200, 0)`；返回恰好 200 条时详情面板底部显示「加载更多」，点击按下一 offset 追加并按 segment id 去重，返回少于 200 条时隐藏。运行中轮询刷新已加载范围（`limit` 为已加载条数、`offset 0`）并整体替换。详情字幕行均带 `.virtual-row`；不引入虚拟滚动。
- 失败重试：翻译失败段（`translated === null`）经 `TranscriptItem` 的 `onRetry` 调用 `retranslateSegment(id)`；每行独立 pending，成功替换详情与搜索命中中的该条并 toast 成功、刷新历史查询，失败 toast 错误。
- 运行中的会话：`useHistory({ live })` 在会话运行时每 1.5s 轮询会话列表、搜索结果与当前已加载范围。
- 删除会话、删除单条字幕与清空均走确认对话框；会话运行中禁止删除当前会话、删除字幕与清空，且确认前再次校验状态。

### 4.3 设置 `features/settings`

自动保存的独立分区页：没有「保存设置」按钮、没有未保存徽标、没有草稿对象与滚动高亮；每次修改立即或防抖经 `usePatchSettings().patch` 调用 `patch_settings` 字段级落盘，界面以 `["settings"]` 查询缓存为准。

- 标题「设置」由 `TopBar` 显示，内容区不再渲染页面标题与说明文字。
- 布局：单栏内容页，`SettingsPage` 接收 `section: SettingsSectionId`（无 `focusSection` / nonce，无页内「设置分区」导航），只渲染当前分区，宽度不超过 960px 且左对齐。7 个分区作为独立页面/路由由侧边栏「设置」激活时展开的嵌套子项切换（三组：识别与翻译 `audio` 音频 / `asr` 语音识别 / `translation` 翻译服务；外观与系统 `overlay` 悬浮窗 / `appearance` 外观与行为 / `shortcuts` 快捷键；数据与关于 `about` 关于与数据，定义于 `SETTINGS_GROUPS`）；折叠态隐藏子项，`AppShell` 记住上次设置分区。
- 顶部不显示「引擎就绪」状态条与「重新检测」（就绪状态保留在实时页 `readiness-issues` 预检与首次引导 `OnboardingDialog` 中）；会话运行中显示提示：「会话进行中：悬浮窗外观、主题与窗口尺寸立即生效，其余设置下次开始会话时生效」。加载 / 失败显示 `role="alert"` 与「重试」。
- 分区结构：每个分区是一个 `.panel`（`SettingsSection`），头部 `SectionHeading`（图标磁贴 + `<h2>` + 说明 + 右侧操作），正文为表单。除 `about` 外的 6 个分区头部右侧有「恢复本节默认」幽灵按钮，点击打开确认对话框「恢复本节默认」（「确认恢复」/「取消」），确认后调用 `resetSettingsSection(section)`（`audio` / `asr` / `translation` 重置并清除对应密钥；`appearance` 仅重置主题、关闭行为、开机启动与主窗口宽高，保留快捷键、引导与托盘提示标记；`shortcuts` 重置并重新注册）。`about` 不提供分区重置，承载全局「恢复默认设置」。
- 共享原语（`src/components/settings/`）：`SettingTextInput`（450ms 防抖提交、失焦立即提交、非编辑时同步外部值）与 `SettingTextarea`；`SecretField`（密码框 + 「显示 / 隐藏 <label>」眼睛切换；来自 `secret_status` 的「已保存 / 未配置」指示；「清除」按钮调用 `clear_api_key` 并 toast；新密钥在失焦 / Enter / 防抖后提交，永不回显已存密钥）；`NumberSliderField`（标签 + 滑块 + 紧凑数值输入框共享一次防抖提交，失焦夹取到 `[min, max]`）；`SegmentedField`、`SwitchRow`、`SectionHeading`、`SettingsSection` 及服务商字段组件。滑块标签与数值输入框的可访问名称保持稳定。
- 各分区：
  - **音频 `audio`**：来源分段（系统声音 / 麦克风）与设备下拉（缺失设备时显示「原设备不可用，请重新选择」并允许修复），改动经 `patch({ audio })` 立即保存；四个 VAD 滑块（静音结束时长、最短语音时长、最长分段时长、语音检测阈值）防抖提交。
  - **语音识别 `asr`**：提供方分段（本地 Whisper / OpenAI 兼容）；本地模式：只读模型路径、下载源分段（`asr.local.downloadSource`）与 `ModelManager`（`ul[aria-label="Whisper 模型列表"]`、行 `li[aria-label=<label>]`；「设为当前」经 `patch({ asr: { local: { modelPath } } })`；删除需确认；下载进度读写 `MODEL_DOWNLOADS_QUERY_KEY` 全局缓存（`App` 全局订阅 `model-download`），下载中的模型显示「该模型正在下载中」并禁用重复下载；调用 `downloadWhisperModel(name, 当前下载源)`；完成后刷新模型与就绪）；OpenAI 模式：Base URL、`SecretField` API Key、模型。「测试识别」以当前设置缓存为底并合入本分区未提交输入调用 `testAsr(settings)`，留空密钥由后端沿用已保存密钥，结果 / 失败原地展示。
  - **翻译服务 `translation`**：提供方下拉（切换后清除测试结果）、源 / 目标语言（`LanguageSelect`）经 `patch({ translation })` 保存；按服务商显示字段（DeepL：`SecretField` + Pro 开关；Microsoft：`SecretField` + 区域；LLM：Base URL / `SecretField` / 模型；LibreTranslate：Base URL / `SecretField`）；术语表 textarea（占位 `原文 = 译文`）防抖保存；DeepL 目标语言不在支持集合时显示行内软提示（仅提示、不阻断）；「测试翻译」用当前设置调用 `testTranslation` 并展示结果 / 失败。
  - **悬浮窗 `overlay`**：不透明度 / 字号 / 最大行数 / 宽度（320–2400，步进 20）/ 高度（120–1200，步进 10）使用 `NumberSliderField`，防抖提交 `patch({ overlay })` 并由后端即时应用到悬浮窗预览；对比度分段（标准 / 高对比）；显示原文 / 点击穿透 / 锁定位置开关；位置预设「顶部居中」「底部居中」「右上角」始终可用（`setOverlayPreset` 后更新 `["settings"]` 缓存）；「显示/隐藏悬浮窗」按钮。
  - **外观与行为 `appearance`**：主题分段（`role="group" aria-label="外观主题"`：跟随系统 / 浅色 / 深色）经 `patch({ general: { theme } })` 立即生效；主窗口尺寸 `主窗口宽度`（720–2400，步进 20）与 `主窗口高度`（480–1600，步进 10）防抖提交 `general.mainWindowWidth/Height`，说明「调整后立即调整主窗口尺寸；直接拖动窗口边缘调整的尺寸也会被记住。」；关闭行为分段（最小化到托盘 / 退出程序）与「开机自动启动」开关。
  - **快捷键 `shortcuts`**：按 `GLOBAL_SHORTCUT_ACTIONS` 列出 5 个全局动作，`<Kbd>` 键帽显示当前绑定（空绑定显示「未绑定」），支持录制（`acceleratorFromEvent`，`Esc` 取消、`Backspace` / `Delete` 解绑）与「清除」；`validateShortcuts` 失败时内联 `role="alert"` 且不提交；提交 `patch({ general: { shortcuts } })`；`shortcutStatus()` 中未生效项汇总到 `role="alert"`「部分全局快捷键未生效」并逐条列出 `<accelerator> — <error>（可能被其他程序占用）`；下方列出 `WINDOW_SHORTCUTS` 窗口内快捷键。修改后立即重新注册。
  - **关于与数据 `about`**：应用信息（版本、数据目录与「打开数据目录」「打开日志目录」）；更新（「检查更新」→ `checkUpdate()`：`null` toast「已是最新版本」，有更新时写入 `["update-info"]` 查询缓存并展示新版本、日期与说明并提供「立即更新」，经 `onUpdateProgress` 显示「更新下载进度」，提示「更新完成后应用会自动重启」；命令面板与关于页检查更新同步该缓存）；诊断与引导（「导出诊断信息」toast 保存路径或取消；「重新打开使用引导」→ `patch({ general: { onboarded: false } })` + toast）；数据（`data_stats`：数据库大小、模型大小、已下载模型数、会话数、字幕数；「清空历史记录」打开确认对话框「清空历史记录」（「确认清空」/「取消」），会话运行中禁用，成功后刷新历史查询）；危险区「恢复默认设置」打开确认对话框「恢复默认设置」（说明重置 API 密钥、模型路径、悬浮窗位置与大小、主窗口尺寸与快捷键），确认后 `resetSettings()` 并 toast。
- 主窗口尺寸同步（后端）：`patch_settings` 仅对发生变化的字段应用副作用——`overlay` → `apply_overlay_settings`、主窗口宽高 → `apply_main_window_size`、`launchAtLogin` → 同步自启动、快捷键 → 重新注册，随后刷新托盘并广播脱敏的 `settings-changed`；`reset_settings` 与 `reset_settings_section` 同样应用相关副作用。最大化 / 最小化期间把按当前显示器工作区夹取后的目标暂存到 `AppState.pending_main_size`，窗口恢复后首次缩放事件应用该目标并忽略系统恢复尺寸。启动时不按设置调整窗口，由 `adopt_main_window_size` 把 window-state 插件恢复后的实际逻辑尺寸同步进 `general.mainWindowWidth/Height`（跳过最大化/最小化、夹取到主窗口边界、只写内存与设置文件、不广播）；手动缩放由 `WindowEvent::Resized` 进入 `handle_main_resized`：与当前值或按工作区夹取后的偏好（`is_clamped_preference`）相等则忽略，否则 300ms 防抖落盘后广播 `settings-changed`（`main_resize_generation` 代数保护）。
- 外部同步：`useSettings` 订阅 `settings-changed`，收到仅主窗口宽高变化时把新值合入显示状态，除非用户正在本地编辑窗口尺寸或存在待提交补丁；本地编辑提交后以补丁返回值为准。其他外部变更直接替换缓存。
- 键盘与错误：每个控件提交失败以 toast 提示并保留界面可重试；删除 / 重置 / 清空等破坏性操作统一走确认对话框，确认前校验会话运行状态。

### 4.4 悬浮窗 `features/overlay`

- `OverlayCard` 由 `overlay-frame`、`overlay-card`（`.overlay-surface`，内联 `fontSize` 与 `opacity`）、`overlay-content`（内联 `fontSize`）三层组成。`settings.overlay.contrast === "high"` 时 `overlay-card` 附加 `overlay-contrast-high`；字幕文本元素（译文、原文、中间态行）统一附加 `overlay-text`。顶栏以绝对定位 HUD 叠在卡片顶部，不预留 40px 流式高度，字幕列表贴底、空状态在整张卡居中。
- 顶栏 `overlay-top-bar`：`absolute inset-x-0 top-0 z-20` 的 40px 覆盖层；未锁定时带 `data-tauri-drag-region`；锁定时显示锁图标且不可拖动；包含拖动手柄、状态点（`overlay-status-dot`）、阶段文字（来自 `PHASE_META`，含「已暂停」）、运行时迷你波形与右侧按钮组：原文胶囊、开始/停止、主窗口、隐藏。原文开关为胶囊按钮（`aria-pressed={settings.showOriginal}`，Eye / EyeOff 图标，可访问名称仍为「隐藏原文」或「显示原文」，调用 `toggleOverlayShowOriginal()`，状态经 `settings-changed` 回流）；隐藏按钮图标为 `PanelTopClose`。顶栏按钮高度为 24px（图标按钮为圆形，原文为胶囊），通过 `::after` 的 `-inset-1` 扩展为 32px 点击热区。顶栏默认隐藏，悬停悬浮窗或键盘聚焦时显示（按钮始终可聚焦可点击）。
- 点击穿透：`settings.clickThrough` 为真时，卡片右上角**持续**显示 `overlay-click-through-badge`（`role="img"`，`aria-label` / `title` 为 `CLICK_THROUGH_HINT = "点击穿透已开启，可在主窗口或托盘关闭"`，`pointer-events-none`，内含 `PointerOff` 图标与「点击穿透」文字；高对比模式附加 `overlay-contrast-high`），不依赖悬停或运行状态；因为系统级点击穿透会忽略光标事件、悬停不可达，顶栏不再承载点击穿透提示。
- 字幕区按 `maxLines` 显示最近若干条，译文 1em 半粗、原文 0.78em 弱化；当前句加粗保持不透明，较早句子弱化（`opacity-60`）；识别完成等待译文期间显示中间态行（`overlay-interim`：原文 + 「翻译中…」）；空状态显示「等待音频…」与说明，未运行时在空状态内提供主色胶囊「开始监听」（`aria-label="开始监听"`，顶栏「开始」按钮保留）；字体、对比度与主题实时响应 `settings-changed`（设置页自动保存补丁后即时预览）。
- 位置预设：`set_overlay_preset("top-center" | "bottom-center" | "top-right")` 将悬浮窗在当前显示器的可用工作区内定位（距边缘 24px），持久化并应用，随后广播 `settings-changed`。
- 运行中 15 秒没有新的字幕活动时，`overlay-frame` 标记 `data-idle="true"` 并淡化（`opacity-60 hover:opacity-100`），有新活动或停止后恢复；`overlay-card` 的内联 `fontSize` / `opacity` 契约不变。
- 悬浮窗窗口尺寸来自 `settings.overlay.width` / `height`（默认 760×260，范围 320–2400 / 120–1200），每次经 `patch_settings` / 重置改变后立即由 `apply_overlay_settings` 应用；后端在 `WindowEvent::Moved` 时记忆悬浮窗位置（300ms 防抖写入，不广播 `settings-changed`），持久化设置时只合并窗口实时位置、不覆盖设置中的宽高（`merge_live_overlay_window`），并按显示器可用区域夹取位置。

## 5. 组件约定

- 基础原语位于 `src/components/ui`：`button`（primary / secondary / outline / ghost / destructive；尺寸 sm / md / lg / icon / icon-sm）、`badge`（胶囊）、`dialog`、`input`、`label`、`select`、`slider`、`switch`、`progress`、`tooltip`、`kbd`、`skeleton`。
- 未使用的旧原语（card、tabs、textarea、scroll-area、separator）已删除，不保留兼容导出。
- 表单字段统一模式：`Label htmlFor` + 控件 `id`；分段控件使用 `.segmented` / `.segmented-item` 与 `aria-pressed`；开关同时提供 `id` 与 `aria-label`。设置页共享原语位于 `src/components/settings/`（`SettingTextInput`、`SettingTextarea`、`SecretField`、`NumberSliderField`、`SegmentedField`、`SwitchRow`、`SectionHeading`、`SettingsSection` 与服务商字段组件）：文本输入 450ms 防抖、失焦立即提交；`SecretField` 只承载新输入密钥，已存密钥永不回显（状态来自 `secret_status`，「清除」调用 `clear_api_key`）；`NumberSliderField` 的滑块与数值输入框共享一次防抖提交并在失焦时夹取到范围。
- 共享逻辑：`lib/format.ts`（时间与字节格式）、`lib/providers.ts`（服务商显示名）、`lib/navigation.ts`（`PAGES` 页面元数据与快捷键、`Route` / `SettingsSectionId` / `SETTINGS_SECTION_LABELS` / `SETTINGS_GROUPS` / `DEFAULT_SETTINGS_SECTION` / `routeTitle`）、`lib/icons.ts`（跨页面图标映射 `PAGE_ICONS` / `SETTINGS_SECTION_ICONS` / `AUDIO_SOURCE_ICONS` / `AUDIO_SOURCE_OPTIONS` / `PHASE_ICONS`）、`lib/pipeline-status.ts`（相位文案与状态点类名，含 `paused`）、`lib/shortcuts.ts`（全局快捷键动作清单 `GLOBAL_SHORTCUT_ACTIONS`、窗口内快捷键 `WINDOW_SHORTCUTS`、键帽格式化 `formatAccelerator`、校验 `validateShortcuts` 与按键录制 `acceleratorFromEvent`）、`lib/clipboard.ts`（`formatSegmentForCopy` / `formatSegmentsForCopy` / `copyToClipboard`，实时流与历史共用）、`features/settings/useSettings.ts`（`SETTINGS_QUERY_KEY`、`SECRET_STATUS_QUERY_KEY`、`MODEL_DOWNLOADS_QUERY_KEY`、`usePatchSettings`、`useResetSettingsSection`、`useResetSettings`、`useClearApiKey`、`useSecretStatus`）。
- 确认与引导对话框统一用 `Dialog` 承载：恢复本节默认、恢复默认设置、删除会话、删除字幕、清空历史（历史页与设置页）、切换音频来源、首次使用引导、快捷键帮助。
- 错误反馈使用 sonner toast + 页面内 `role="alert"`；按钮执行中使用 `aria-busy` 与旋转图标，禁用态不靠颜色单独表达。

## 6. 测试与视觉契约

- 智能组件测试不得依赖内部类名（除下方明确列出的契约）；页面可访问名称与文案是稳定契约。
- `SidebarRail` / `AppShell`：侧边栏初始展开（`aside#app-sidebar` 的 `data-collapsed="false"`，导航行内「设置」可见，切换按钮「收起侧边栏」`aria-expanded="true"`）；点击后 `data-collapsed="true"`、切换按钮变为「展开侧边栏」（`aria-expanded="false"`）、`localStorage["shio.sidebar.collapsed"] === "1"`，导航按钮可访问名称仍为「实时翻译 / 历史记录 / 设置」（标签 `sr-only`）；卸载并重新挂载后保持折叠。设置页激活时「设置」下方展开 `sidebar-settings-sections`，按三组列出 7 个分区按钮（当前分区 `aria-current="page"`），点击切换分区，折叠态隐藏子项；版本号位于品牌区（展开态在 `Shio` 字标下方，折叠态为品牌图标 `title`），左下角无版本号；`update` 非空时展开态品牌区显示「点击更新」按钮（折叠态为图标右上角下载角标，`aria-label` 含新版本号），点击调用 `installUpdate()`；`TopBar` 左侧 `<h1>` 显示当前页面标题（来自 `routeTitle(route)`）；`AppShell` 在设置页记住上次分区，页面内容区不渲染页面标题与说明。
- `LivePage`：整页仅一个 `role="status"`（SubtitleFeed 头部不重复阶段/运行指示）；按钮名「开始翻译 / 停止翻译」，运行中显示「暂停」、暂停中显示「继续翻译」，待机无暂停按钮；仅待机「开始翻译」为实心主色，运行中「暂停 / 继续翻译 / 停止翻译」为描边按钮；运行中切换来源或设备弹出「切换音频来源」确认对话框（「取消」/「确认切换」），确认后结束当前会话、经 `patchSettings({ audio })` 更新音频设置并开始新会话，DOM 不再出现「停止后可切换」；错误横幅 `role="alert"` 含「关闭错误提示」，音频阶段显示「重新开始」、识别/翻译/会话/存储阶段显示「检查设置」（分别跳转 `asr` / `translation`）；待机预检 `readiness-issues` 不带 `role="status"` / `role="alert"`，仅在待机且有问题时出现，可「去检查设置」跳到 `asr` 或 `translation`；停止且有字幕时出现 `session-summary` 卡（「会话已结束」与「查看历史记录」「关闭」），下次开始清除；`segmentCount > 200` 时字幕流顶部出现截断提示「仅显示最近 200 条字幕，完整记录已保存到历史记录」与「查看历史记录」；每条字幕可复制（可访问名称「复制字幕」）；`stat-segments` / `stat-latency` / `stat-duration` 存在且数值格式正确；`LevelMeter` 顶部显示 `语音检测阈值 NN%` 与 `当前 NN%`，`vad-threshold-line` 带可访问名称「语音检测阈值」；字幕流为 `role="log" aria-label="字幕流"`，条目含 `HH:mm:ss`、`NNN ms`、翻译失败徽标与「重试翻译」按钮，检测语言码（如 `EN`）仅在首行与语言变化行显示；用户滚动离开底部时自动滚动暂停并出现「回到最新」按钮，点击后恢复跟随并隐藏按钮；中间态字幕 `interim-line-<interimId>` 位于字幕流内并在最终字幕到达后移除。
- `HistoryPage`：顶部不渲染页面标题与说明文字（标题由顶栏显示），空状态 `history-empty-icon` 内含 svg，无「导出」，且不渲染「清空历史」；有会话时「清空历史」位于左侧「会话列表」标题栏内，仍打开「清空历史记录」确认对话框；会话按钮以标题或时间为可访问名称（未命名时日期，默认压缩）；删除按钮 `删除会话 <日期>`；收藏按钮 `收藏会话` / `取消收藏会话`（详情头部同名），筛选组「会话筛选」含「全部」「收藏」，收藏为空时显示「还没有收藏的会话」/「没有匹配的收藏会话」；语言对文本精确为 `English → 简体中文` 这类扁平字符串；确认对话框保留「删除会话」「删除字幕」（`确认删除` / `取消`）、「清空历史记录」（`确认清空` / `取消`）；导出对话框「导出会话」/ 格式选项 /「导出」，重命名「重命名会话」/「会话标题」，复制「复制全部」「复制字幕」，失败筛选「全部」「仅看失败 (n)」；分页「加载更多」仅在满页时出现并追加下一页；失败行提供「重试翻译」并原位替换译文；详情字幕行带 `virtual-row` 类并只在不同语言的行显示语言码；单条删除按钮可访问名称「删除字幕」，确认后调用 `deleteSegment` 并移除该行，会话运行中禁用。
- `SettingsPage`：按传入的 `section: SettingsSectionId` 只渲染当前分区（无页内设置分区导航），分区说明无「保存后」字样；**不存在**「保存设置」按钮、「未保存的更改」徽标、滚动高亮、`PageHeader`、`general` 分区、`readiness-card`「引擎就绪」状态条与「重新检测」按钮（页面标题与说明同样不在内容区渲染）；运行中提示原文「会话进行中：悬浮窗外观、主题与窗口尺寸立即生效，其余设置下次开始会话时生效」；按钮与可访问名称「测试识别」「测试翻译」「重试」「设为当前 <label>」「删除 <label>」「下载 <label>」「打开数据目录」「打开日志目录」「重新打开使用引导」「检查更新」「立即更新」「导出诊断信息」「恢复本节默认」「恢复默认设置」「确认恢复」「确认清空」「清除」「显示 / 隐藏 <API Key 标签>」（如「显示 OpenAI API Key」）「修改」；模型行 `ul[aria-label="Whisper 模型列表"]` 内 `li[aria-label=<label>]`，下载中显示「该模型正在下载中」且禁用重复下载，进度从 `MODEL_DOWNLOADS_QUERY_KEY` 缓存读取；主题组「外观主题」；悬浮窗对比度分段（标准 / 高对比）与位置预设（「顶部居中」「底部居中」「右上角」）；术语表 textarea 与模型下载源分段（官方 HuggingFace / 国内镜像 hf-mirror）；自动保存断言：修改提供方 / 目标语言 / 下载源 / 关闭行为 / 开机启动等立即或防抖调用 `patchSettings` 且载荷为字段级补丁（如 `{ translation: { provider } }`）；`SecretField` 提交新密钥、显示「已保存 / 未配置」并仅经「清除」调用 `clearApiKey`；缺失设备显示「原设备不可用，请重新选择」；快捷键编辑显示「未绑定」/ 键帽，录入非法或重复快捷键时内联 `role="alert"` 且不提交，注册失败时 `role="alert"` 含「部分全局快捷键未生效」与逐条 `<accelerator> — <error>`；每个分区（`about` 除外）的「恢复本节默认」先打开「恢复本节默认」确认对话框，取消不调用 `resetSettingsSection`、确认后传入对应分区 id（`audio | asr | translation | overlay | appearance | shortcuts`）；「关于与数据」的「恢复默认设置」先打开「恢复默认设置」确认对话框，取消不调用 `resetSettings`，确认后调用并 toast；「清空历史记录」打开「清空历史记录」确认对话框，取消不调用、确认调用 `clearHistory`，运行中禁用；「重新打开使用引导」调用 `patchSettings({ general: { onboarded: false } })`；「测试识别」「测试翻译」传递当前设置（含未提交输入，空 API Key 由后端沿用已保存密钥）。
- `Overlay`：testid `overlay-frame`、`overlay-card`、`overlay-content`、`overlay-top-bar`、`overlay-status-dot`、`overlay-line-<id>`、`overlay-interim`；状态点类名包含 `bg-muted-foreground/60`、`bg-success` 与运行时的 `motion-safe:animate-pulse`；按钮可访问名称「开始 / 停止 / 主窗口 / 隐藏 / 隐藏原文（或显示原文）」，原文开关为胶囊按钮并带 `aria-pressed`；高对比设置下 `overlay-card` 带 `overlay-contrast-high`，字幕文本元素带 `overlay-text`；当前句保持不透明、较早句 `opacity-60`；顶栏默认 `opacity-0`，悬浮窗悬停/聚焦后显示；空闲 15 秒后 `overlay-frame` 带 `data-idle="true"`；暂停阶段显示来自 `PHASE_META` 的「已暂停」；`clickThrough` 为真时 `overlay-click-through-badge` 始终存在（无需悬停，可访问名称为 `CLICK_THROUGH_HINT`），为假时不存在；空状态且未运行时显示「开始监听」按钮，运行中不显示。
- 引导、快捷键帮助与命令面板：`["settings"]` 已加载且 `general.onboarded === false` 时显示 `OnboardingDialog`（步骤按钮「上一步」「下一步」，第 2 步为可操作的引擎配置——识别提供方 / 模型或密钥、翻译服务商与对应密钥字段即时保存，提供「跳过引导」「开始使用」「重新检测」「前往设置」且可访问名称为「前往设置：语音识别 / 翻译服务」）；`?` 打开 `ShortcutHelpDialog`（「窗口内」列出 `Ctrl+K` 与 `Ctrl+1/2/3`，「全局（任意窗口生效）」列出当前全局快捷键，空绑定显示「未绑定」，含「在设置中修改」跳转快捷键分区）；命令面板含「暂停翻译 / 继续翻译」「显示原文 / 隐藏原文」「悬浮窗位置：顶部居中 / 底部居中 / 右上角」「重新打开使用引导」「查看快捷键」「检查更新」「打开数据目录」「导出诊断信息」与 7 个设置分区跳转命令（「打开音频设置 / 打开语音识别设置 / 打开翻译服务设置 / 打开悬浮窗设置 / 打开外观与行为设置 / 打开快捷键设置 / 打开数据与关于设置」），设置写入经 `patchSettings`；`shio.palette.mru` 保存最多 5 条最近命令并在空搜索时显示「最近使用」；切换点击穿透成功提示「已开启点击穿透，使用全局快捷键或托盘菜单关闭」/「已关闭点击穿透」；`AppShell` 监听 `navigate` 事件并忽略非法页面。

- `SettingsPage`（窗口尺寸与外部同步）：悬浮窗「宽度」「高度」（默认 760 / 260）与主窗口「主窗口宽度」「主窗口高度」（默认 980 / 680）使用滑块 + 数值输入框，防抖后以字段级补丁提交 `overlay.width` / `overlay.height` 与 `general.mainWindowWidth` / `general.mainWindowHeight`（数值输入框失焦时夹取范围）；主窗口尺寸说明为「调整后立即调整主窗口尺寸；直接拖动窗口边缘调整的尺寸也会被记住。」；外部 `settings-changed` 仅改变主窗口宽高时，若未在本地编辑窗口尺寸且没有待提交补丁则同步显示新值，本地编辑中保留本地值，提交后以补丁返回值为准。
- 后端契约（Rust 单元测试）：`patch_settings` 深合并对象、替换数组 / 标量，校验失败不修改状态也不落盘；空 / 空白 API Key 保留已保存密钥，非空值更新凭据库，`clear_api_key` 移除凭据与内存密钥；`get_settings`、各命令返回与 `settings-changed` 事件均脱敏（`apiKey` 为空）而内存保持已填充；`reset_settings_section` 对 6 个分区逐一验证（`asr` 清 OpenAI 密钥、`translation` 清四个翻译密钥、`appearance` 保留快捷键 / 引导 / 托盘提示标记、`shortcuts` 重新注册），非法分区报校验错误；`test_asr` / `test_translation` / `engine_readiness` 接受草稿设置并按「空密钥沿用已存密钥」解析；`download_whisper_model(name, source?)` 显式下载源优先；历史收藏列迁移、`list_sessions` / 搜索返回 `favorite`、`set_session_favorite`、`delete_segment` 删除行并同步 FTS、`add_segment` 自动标题（首段、32 字 + `…`、译文为空回退原文、不覆盖已有或已清空标题）；`data_stats` 汇总数据库（含 WAL/SHM）与模型占用；`GeneralSettings` 默认 `mainWindowWidth` / `mainWindowHeight` 为 980 / 680（camelCase 键），校验拒绝 720–2400 / 480–1600 之外的值；`clamp_main_window_size` 遵守最小/最大边界与当前显示器工作区；`is_clamped_preference` 识别被工作区钳制的已保存尺寸、不覆盖偏好（`clamped_preference_guard_detects_monitor_capped_sizes`）；`merge_live_overlay_position` 只合并实时位置、保留设置中的宽高；主窗口缩放经 300ms 防抖落盘并广播 `settings-changed`，受 `main_resize_generation` 代数保护（成功返回快照，显式变更同时递增 `main_resize_generation` 与 `overlay_move_generation`，过期任务返回 `None` 被丢弃）；启动通过 `adopt_main_window_size` 同步恢复后的窗口尺寸而不主动调整窗口，`--minimized` 启动时不显示主窗口，最大化/最小化期间暂存目标到 `pending_main_size`；托盘菜单模型对复选项与 `暂停翻译` 禁用态 / `开始翻译` / `停止翻译` 标签有单元测试覆盖。

## 7. 验证流程

1. `pnpm -s check:versions && pnpm -s typecheck && pnpm -s test:unit`。
2. 启动 `pnpm dev:renderer` 作为受管服务，然后运行 `node scripts/visual-check.mjs --no-server --out scripts/.shots`（1440×900，浅/深色，失败即非零退出）；结束后停止服务。
3. 用 Playwright 在本机 Chrome / Edge 下以 980×680（Tauri 真实窗口默认尺寸，最小 720×480，主窗口尺寸可在设置中调整）检查浅/深色的实时页（待机与运行）、历史页、设置页、命令面板与悬浮窗；读取截图确认没有溢出、裁切与对比度不足；同时检查顶栏左侧标题、侧边栏品牌区版本号（有可用更新时为「点击更新」/折叠态下载角标）、设置页激活时的嵌套分区子项，以及设置内容区无页面标题/说明与「引擎就绪」状态条。
4. 最终 `pnpm -s build`。
5. 后端：`cargo test`、`cargo clippy --all-targets -- -D warnings`、`cargo fmt --check`（在 `src-tauri` 下）。
6. `scripts/.shots/` 是临时截图目录，不提交。
